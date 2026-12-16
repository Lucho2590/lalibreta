import "server-only";

import { z } from "zod";
import type { ChatCompletionFunctionTool } from "openai/resources/chat/completions";
import { countPushDevices } from "../notifications";
import {
  ReminderError,
  createReminder,
  deleteReminder,
  listReminders,
  updateReminder,
  type ReminderPatch,
} from "../reminders";
import {
  WEEKDAY_KEYS,
  normalizeTime,
  scheduleText,
  type Reminder,
  type Weekday,
} from "@/lib/domain/reminders";

/** Recordatorios a una hora: "avisame todos los días a las 8 que tome la pastilla". */
export const REMINDER_TOOLS: ChatCompletionFunctionTool[] = [
  {
    type: "function",
    function: {
      name: "reminders",
      description:
        "Recordatorios que le llegan como notificación de la app a una hora (hora de Argentina). list: los que tiene. create: uno nuevo (text + time + days o date). update: cambiar texto, hora, días o pausarlo/activarlo (id de list). delete: borrarlo (id de list).",
      parameters: {
        type: "object",
        properties: {
          action: { type: "string", enum: ["list", "create", "update", "delete"] },
          id: { type: "string", description: "update/delete: id del recordatorio (de list)." },
          text: {
            type: "string",
            description: "Qué recordarle, corto y en infinitivo o como lo dijo (\"Tomar la pastilla\", \"Llamar al banco\").",
          },
          time: { type: "string", description: "Hora HH:MM en 24 h (\"las 8\" → 08:00, \"8 de la noche\" → 20:00)." },
          days: {
            type: "array",
            items: { type: "string", enum: [...WEEKDAY_KEYS] },
            description:
              "Días en que se repite. Todos los días = los 7. De lunes a viernes = lun..vie. Omitir (o vacío) para uno de una sola vez.",
          },
          date: {
            type: "string",
            description: "Solo para uno de una sola vez: YYYY-MM-DD. Sin date ni days: hoy si la hora no pasó, si no mañana.",
          },
          active: { type: "boolean", description: "update: false para pausarlo, true para reactivarlo." },
        },
        required: ["action"],
        additionalProperties: false,
      },
    },
  },
];

export const REMINDER_TOOL_NAMES = new Set(REMINDER_TOOLS.map((t) => t.function.name));

const schema = z.object({
  action: z.enum(["list", "create", "update", "delete"]),
  id: z.string().optional(),
  text: z.string().max(200).optional(),
  time: z.string().optional(),
  days: z.array(z.enum(WEEKDAY_KEYS)).optional(),
  date: z.string().optional(),
  active: z.boolean().optional(),
});

const toDays = (keys: readonly string[]): Weekday[] =>
  keys.map((k) => WEEKDAY_KEYS.indexOf(k as (typeof WEEKDAY_KEYS)[number]) as Weekday).filter((d) => d >= 0);

const nextText = (ms: number) =>
  new Intl.DateTimeFormat("es-AR", {
    timeZone: "America/Argentina/Buenos_Aires",
    weekday: "long",
    day: "numeric",
    month: "long",
    hour: "2-digit",
    minute: "2-digit",
    hour12: false,
  }).format(new Date(ms));

const describe = (r: Reminder) => ({
  id: r.id,
  texto: r.text,
  cuando: scheduleText(r),
  estado: r.active ? "activo" : r.days.length === 0 && r.lastSentAt ? "ya sonó" : "pausado",
  ...(r.active && r.nextAt ? { proximo: nextText(r.nextAt) } : {}),
});

export const runRemindersTool = async (uid: string, _name: string, args: unknown): Promise<Record<string, unknown>> => {
  const parsed = schema.safeParse(args ?? {});
  if (!parsed.success) return { error: parsed.error.issues.map((i) => i.message).join("; ") };
  const a = parsed.data;

  let time: string | undefined;
  if (a.time !== undefined) {
    const t = normalizeTime(a.time);
    if (!t) return { error: "La hora tiene que ser HH:MM (ej. 08:30)." };
    time = t;
  }

  try {
    if (a.action === "list") {
      const list = await listReminders(uid);
      return { recordatorios: list.map(describe), ...(list.length === 0 ? { nota: "No tiene recordatorios." } : {}) };
    }

    if (a.action === "create") {
      if (!a.text?.trim()) return { error: "Falta qué recordarle." };
      if (!time) return { error: "Falta la hora. Preguntale a qué hora." };
      const r = await createReminder(uid, {
        text: a.text,
        time,
        days: toDays(a.days ?? []),
        date: a.days?.length ? null : (a.date ?? null),
      });
      const devices = await countPushDevices(uid);
      return {
        ok: true,
        recordatorio: describe(r),
        dondeVerlo: "En la app, Notificaciones › Recordatorios (ahí también los puede pausar o borrar).",
        ...(devices === 0
          ? {
              aviso:
                "No tiene las notificaciones de la app activadas en ningún dispositivo: le va a llegar por WhatsApp solo si te escribió en las últimas 24 h. Sugerile activarlas en la app (Notificaciones › Configuración).",
            }
          : {}),
      };
    }

    if (!a.id) return { error: "Falta el id. Llamá primero con action list." };

    if (a.action === "delete") {
      const r = await deleteReminder(uid, a.id);
      return { ok: true, borrado: describe(r) };
    }

    const patch: ReminderPatch = {};
    if (a.text !== undefined) patch.text = a.text;
    if (time) patch.time = time;
    if (a.days !== undefined) patch.days = toDays(a.days);
    if (a.date !== undefined) patch.date = a.date;
    if (a.active !== undefined) patch.active = a.active;
    const r = await updateReminder(uid, a.id, patch);
    return { ok: true, recordatorio: describe(r) };
  } catch (err) {
    if (err instanceof ReminderError) return { error: err.message };
    throw err;
  }
};
