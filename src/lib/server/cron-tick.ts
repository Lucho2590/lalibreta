import "server-only";

import { adminDb } from "./firebase-admin";
import { runDailyReminders, type DailyRunResult } from "./daily-reminders";
import { runDueReminders, type DueRemindersResult } from "./reminders";
import { runWeatherAlerts } from "./weather-alerts";
import { todayYMD } from "./time";

/**
 * Lo que corre por horario. `/api/cron/tick` se llama cada minuto desde un
 * cron externo (cron-job.org): el de Vercel en Hobby corre una vez por día y
 * cuando quiere dentro de la hora, y el de GitHub Actions se atrasa horas.
 *
 * - Recordatorios: los que ya tienen que sonar (antes de responder).
 * - Avisos del día: una vez por día, desde las DAILY_TIME (hora de Argentina).
 * - Alertas del clima: cada 30 min.
 *
 * Cada tarea se reclama en `cronState/{tarea}` con una transacción, así dos
 * ticks a la vez (o el tick y el cron de Vercel) no la corren dos veces.
 */

/** A qué hora salen los avisos del día (vencimientos, fijos, agenda, clima). */
export const DAILY_TIME = "07:00";

const WEATHER_EVERY_MS = 30 * 60 * 1000;

const arTime = (now: Date) =>
  new Intl.DateTimeFormat("en-GB", {
    timeZone: "America/Argentina/Buenos_Aires",
    hour: "2-digit",
    minute: "2-digit",
    hour12: false,
  }).format(now);

/** Reclama la tarea para `key` (ej. el día). false si ya la corrió alguien. */
const claim = async (task: string, key: string): Promise<boolean> => {
  const ref = adminDb().collection("cronState").doc(task);
  return adminDb().runTransaction(async (tx) => {
    const snap = await tx.get(ref);
    if (snap.exists && snap.data()?.key === key) return false;
    tx.set(ref, { key, at: Date.now() });
    return true;
  });
};

/** Corre los avisos del día si ya son las 7 y hoy no se corrieron. */
export const runDailyOnce = async (now = new Date(), opts: { force?: boolean } = {}): Promise<DailyRunResult | null> => {
  if (!opts.force && arTime(now) < DAILY_TIME) return null;
  if (!(await claim("daily", todayYMD(now))) && !opts.force) return null;
  return runDailyReminders(now);
};

const safe = async <T>(label: string, fn: () => Promise<T>): Promise<T | { error: string }> => {
  try {
    return await fn();
  } catch (err) {
    console.error(`[tick] ${label}`, err);
    return { error: err instanceof Error ? err.message : String(err) };
  }
};

/**
 * Deja en `cronState/tick` cuándo corrió el último tick (y qué mandó), para
 * saber si cron-job.org lo está llamando: si `at` tiene más de un par de
 * minutos, los recordatorios no están saliendo.
 */
export const markTick = (now: Date, reminders: unknown) =>
  safe("marca", () => adminDb().collection("cronState").doc("tick").set({ at: now.getTime(), reminders }));

/** Recordatorios: rápido, va en la respuesta del tick. */
export const tickReminders = (now = new Date()) => safe("recordatorios", () => runDueReminders(now.getTime()));

/**
 * Lo que puede tardar (avisos del día, alertas del clima): el tick lo corre
 * después de responder, porque cron-job.org corta a los 30 s.
 */
export const tickScheduledJobs = async (now = new Date()) => {
  const daily = await safe("avisos del día", () => runDailyOnce(now));
  const weather = await safe("clima", async () => {
    if (!(await claim("weather", String(Math.floor(now.getTime() / WEATHER_EVERY_MS))))) return null;
    const r = await runWeatherAlerts(now);
    return { sent: r.sent };
  });
  if (daily || weather) console.log("[tick] tareas", { daily, weather });
  return { daily, weather };
};

export type { DueRemindersResult };
