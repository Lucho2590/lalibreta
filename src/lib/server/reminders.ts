import "server-only";

import { adminDb } from "./firebase-admin";
import { notify } from "./notifications";
import { isYMD, todayYMD } from "./time";
import {
  MAX_REMINDERS_PER_USER,
  REMINDER_TEXT_MAX,
  instantAt,
  isTime,
  nextOccurrence,
  scheduleText,
  sortDays,
  type Reminder,
  type ReminderView,
  type Weekday,
} from "@/lib/domain/reminders";

/**
 * Recordatorios del usuario (los crea el agente o la app). Viven en la
 * colección `reminders` con `uid` y `nextAt`: el tick de cada minuto
 * (`/api/cron/tick`) busca los que ya tienen que sonar con una sola consulta.
 * Solo los toca el server (no hace falta regla de Firestore).
 */

export class ReminderError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "ReminderError";
  }
}

const col = () => adminDb().collection("reminders");

const toReminder = (id: string, d: FirebaseFirestore.DocumentData): Reminder => ({
  id,
  uid: d.uid,
  text: d.text ?? "",
  time: d.time ?? "09:00",
  days: sortDays(d.days ?? []),
  date: d.date ?? null,
  active: d.active !== false,
  nextAt: typeof d.nextAt === "number" ? d.nextAt : null,
  lastSentAt: typeof d.lastSentAt === "number" ? d.lastSentAt : null,
  createdAt: typeof d.createdAt === "number" ? d.createdAt : 0,
});

export const toView = (r: Reminder): ReminderView => ({
  id: r.id,
  text: r.text,
  time: r.time,
  days: r.days,
  date: r.date,
  active: r.active,
  nextAt: r.nextAt,
  lastSentAt: r.lastSentAt,
});

/** Los recordatorios del usuario: primero los activos, por hora. */
export const listReminders = async (uid: string): Promise<Reminder[]> => {
  const snap = await col().where("uid", "==", uid).get();
  return snap.docs
    .map((d) => toReminder(d.id, d.data()))
    .sort((a, b) => Number(b.active) - Number(a.active) || a.time.localeCompare(b.time) || a.createdAt - b.createdAt);
};

export interface ReminderInput {
  text: string;
  time: string;
  /** Vacío = una sola vez, el día `date`. */
  days: Weekday[];
  date?: string | null;
}

const validate = (input: ReminderInput, now: number): Omit<Reminder, "id" | "uid" | "lastSentAt" | "createdAt"> => {
  const text = input.text.trim().replace(/\s+/g, " ").slice(0, REMINDER_TEXT_MAX);
  if (!text) throw new ReminderError("Falta qué querés que te recuerde.");
  if (!isTime(input.time)) throw new ReminderError("La hora tiene que ser HH:MM (ej. 08:30).");
  const days = sortDays(input.days);
  let date: string | null = null;
  if (days.length === 0) {
    // Una sola vez: sin fecha, hoy si todavía no pasó la hora; si no, mañana.
    date = input.date ?? null;
    if (date && !isYMD(date)) throw new ReminderError("La fecha tiene que ser YYYY-MM-DD.");
    if (!date) {
      const today = todayYMD(new Date(now));
      date = instantAt(today, input.time) > now ? today : todayYMD(new Date(now + 86_400_000));
    }
    if (instantAt(date, input.time) <= now) throw new ReminderError("Esa fecha y hora ya pasaron.");
  }
  const base = { text, time: input.time, days, date };
  return { ...base, active: true, nextAt: nextOccurrence(base, now) };
};

export const createReminder = async (uid: string, input: ReminderInput, now = Date.now()): Promise<Reminder> => {
  const data = validate(input, now);
  const mine = (await col().where("uid", "==", uid).get()).docs.map((d) => toReminder(d.id, d.data()));
  // Si ya hay uno igual y activo (el agente a veces lo pide dos veces), devolver ese.
  const same = mine.find(
    (r) =>
      r.active &&
      r.text.toLowerCase() === data.text.toLowerCase() &&
      r.time === data.time &&
      r.date === data.date &&
      r.days.join() === data.days.join(),
  );
  if (same) return same;
  const count = mine.length;
  if (count >= MAX_REMINDERS_PER_USER) {
    throw new ReminderError(`Ya tenés ${count} recordatorios: borrá alguno para sumar otro.`);
  }
  const doc = { uid, ...data, lastSentAt: null, createdAt: now };
  const ref = await col().add(doc);
  return { id: ref.id, ...doc };
};

const loadOwn = async (uid: string, id: string) => {
  const snap = await col().doc(id).get();
  if (!snap.exists || snap.data()?.uid !== uid) throw new ReminderError("No encontré ese recordatorio.");
  return toReminder(snap.id, snap.data()!);
};

export interface ReminderPatch {
  text?: string;
  time?: string;
  days?: Weekday[];
  date?: string | null;
  active?: boolean;
}

export const updateReminder = async (uid: string, id: string, patch: ReminderPatch, now = Date.now()): Promise<Reminder> => {
  const current = await loadOwn(uid, id);
  const merged: ReminderInput = {
    text: patch.text ?? current.text,
    time: patch.time ?? current.time,
    days: patch.days ?? current.days,
    // Si pasa a repetirse, la fecha no va más; si pasa a ser de una vez sin fecha, la calcula validate.
    date: patch.date !== undefined ? patch.date : patch.days && patch.days.length > 0 ? null : current.date,
  };
  const active = patch.active ?? current.active;
  let data: ReturnType<typeof validate>;
  if (!active) {
    // Pausado: se guarda igual pero no suena.
    const days = sortDays(merged.days);
    data = { text: merged.text.trim() || current.text, time: merged.time, days, date: days.length ? null : (merged.date ?? null), active: false, nextAt: null };
    if (!isTime(data.time)) throw new ReminderError("La hora tiene que ser HH:MM (ej. 08:30).");
  } else {
    data = validate(merged, now);
  }
  await col().doc(id).update({ ...data });
  return { ...current, ...data };
};

export const deleteReminder = async (uid: string, id: string): Promise<Reminder> => {
  const current = await loadOwn(uid, id);
  await col().doc(id).delete();
  return current;
};

// === Tick ===

/** Si el tick estuvo caído, no mandar recordatorios de hace más de 6 h. */
const MAX_LATE_MS = 6 * 60 * 60 * 1000;

export interface DueRemindersResult {
  due: number;
  sent: number;
  skippedLate: number;
}

/**
 * Manda los recordatorios cuya hora ya llegó y los corre a la próxima vez.
 * Es seguro correrlo varias veces o en paralelo: cada aviso se reclama en una
 * transacción (mueve `nextAt`) y además lleva una clave fija.
 */
export const runDueReminders = async (now = Date.now()): Promise<DueRemindersResult> => {
  const snap = await col().where("nextAt", "<=", now).orderBy("nextAt").limit(300).get();
  const result: DueRemindersResult = { due: snap.size, sent: 0, skippedLate: 0 };

  for (const doc of snap.docs) {
    try {
      const claimed = await adminDb().runTransaction(async (tx) => {
        const fresh = await tx.get(doc.ref);
        if (!fresh.exists) return null;
        const r = toReminder(fresh.id, fresh.data()!);
        if (!r.active || r.nextAt === null || r.nextAt > now) return null;
        const next = nextOccurrence(r, now);
        tx.update(doc.ref, {
          nextAt: next,
          lastSentAt: now,
          // Los de una vez, una vez que sonaron, quedan apagados.
          ...(r.days.length === 0 ? { active: false } : {}),
        });
        return { r, at: r.nextAt };
      });
      if (!claimed) continue;
      const { r, at } = claimed;
      if (now - at > MAX_LATE_MS) {
        result.skippedLate += 1;
        continue;
      }
      const res = await notify(r.uid, {
        kind: "reminder",
        title: `⏰ ${r.text}`,
        body: r.days.length === 0 ? `Recordatorio de las ${r.time}` : `${scheduleText(r)}`,
        url: "/recordatorios",
        whatsappText: `⏰ *Recordatorio:* ${r.text}`,
        dedupeKey: `reminder-${r.id}-${at}`,
      });
      if (res.stored) result.sent += 1;
    } catch (err) {
      console.error("[reminders] no se pudo mandar", doc.id, err);
    }
  }
  return result;
};
