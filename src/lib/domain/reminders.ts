/**
 * Recordatorios: "avisame todos los días a las 8 que tome la pastilla".
 * Llegan como notificación de la app a la hora que se pidió (hora de
 * Argentina, UTC-3 fijo, sin horario de verano).
 *
 * Se guardan en la colección `reminders` (una sola para todos, con `uid`),
 * así el tick de cada minuto los encuentra con una consulta por `nextAt`.
 */

/** 0 = domingo … 6 = sábado (como Date.getDay()). */
export type Weekday = 0 | 1 | 2 | 3 | 4 | 5 | 6;

export const WEEKDAY_KEYS = ["dom", "lun", "mar", "mie", "jue", "vie", "sab"] as const;
export type WeekdayKey = (typeof WEEKDAY_KEYS)[number];

const WEEKDAY_SHORT = ["Dom", "Lun", "Mar", "Mié", "Jue", "Vie", "Sáb"];
const WEEKDAY_LONG = ["domingos", "lunes", "martes", "miércoles", "jueves", "viernes", "sábados"];

export const ALL_DAYS: Weekday[] = [0, 1, 2, 3, 4, 5, 6];
export const WORK_DAYS: Weekday[] = [1, 2, 3, 4, 5];
export const WEEKEND_DAYS: Weekday[] = [0, 6];

export interface Reminder {
  id: string;
  uid: string;
  text: string;
  /** "HH:MM", hora de Argentina. */
  time: string;
  /** Días de la semana en que se repite (ordenados). Vacío = una sola vez (`date`). */
  days: Weekday[];
  /** Solo para los de una vez: "YYYY-MM-DD". */
  date: string | null;
  active: boolean;
  /** Próximo aviso (ms). null = pausado o ya pasó (los de una vez). */
  nextAt: number | null;
  lastSentAt: number | null;
  createdAt: number;
}

/** Lo que se muestra de un recordatorio (sin uid ni marcas internas). */
export type ReminderView = Pick<Reminder, "id" | "text" | "time" | "days" | "date" | "active" | "nextAt" | "lastSentAt">;

export const isTime = (s: string) => /^([01]\d|2[0-3]):[0-5]\d$/.test(s);

/** "8", "8:5", "08.30", "20hs" → "HH:MM" (o null). */
export const normalizeTime = (raw: string): string | null => {
  const m = raw.trim().toLowerCase().replace(/\s*(hs?|horas?)$/, "").match(/^(\d{1,2})(?:[:.](\d{1,2}))?$/);
  if (!m) return null;
  const h = Number(m[1]);
  const min = Number(m[2] ?? 0);
  if (h > 23 || min > 59) return null;
  return `${String(h).padStart(2, "0")}:${String(min).padStart(2, "0")}`;
};

export const sortDays = (days: Iterable<number>): Weekday[] =>
  [...new Set(days)].filter((d): d is Weekday => Number.isInteger(d) && d >= 0 && d <= 6).sort((a, b) => a - b);

const sameDays = (a: Weekday[], b: Weekday[]) => a.length === b.length && a.every((d, i) => d === b[i]);

// Argentina es UTC-3 todo el año.
const AR_OFFSET_MS = 3 * 60 * 60 * 1000;
const DAY_MS = 86_400_000;

/** Instante (ms) de "YYYY-MM-DD" a las "HH:MM" de Argentina. */
export const instantAt = (ymd: string, time: string): number => new Date(`${ymd}T${time}:00-03:00`).getTime();

/** "YYYY-MM-DD" y día de la semana en Argentina para un instante. */
const arDay = (ms: number) => {
  const d = new Date(ms - AR_OFFSET_MS);
  return { ymd: d.toISOString().slice(0, 10), weekday: d.getUTCDay() as Weekday };
};

/**
 * Próxima vez que tiene que sonar, estrictamente después de `after` (ms).
 * null si es de una vez y ya pasó.
 */
export const nextOccurrence = (r: Pick<Reminder, "time" | "days" | "date">, after: number): number | null => {
  if (r.days.length === 0) {
    if (!r.date) return null;
    const at = instantAt(r.date, r.time);
    return at > after ? at : null;
  }
  for (let i = 0; i <= 7; i++) {
    const { ymd, weekday } = arDay(after + i * DAY_MS);
    if (!r.days.includes(weekday)) continue;
    const at = instantAt(ymd, r.time);
    if (at > after) return at;
  }
  return null;
};

/** "Todos los días", "De lunes a viernes", "Lun, Mié y Vie", "El 20/12". */
export const repeatText = (r: Pick<Reminder, "days" | "date">): string => {
  const days = sortDays(r.days);
  if (days.length === 0) {
    if (!r.date) return "Una vez";
    const [y, m, d] = r.date.split("-");
    return `El ${d}/${m}${y !== String(new Date().getFullYear()) ? `/${y}` : ""}`;
  }
  if (days.length === 7) return "Todos los días";
  if (sameDays(days, WORK_DAYS)) return "De lunes a viernes";
  if (sameDays(days, WEEKEND_DAYS)) return "Sábados y domingos";
  if (days.length === 1) return `Los ${WEEKDAY_LONG[days[0]]}`;
  // La semana arranca el lunes.
  const ordered = [...days.filter((d) => d !== 0), ...days.filter((d) => d === 0)].map((d) => WEEKDAY_SHORT[d]);
  return `${ordered.slice(0, -1).join(", ")} y ${ordered[ordered.length - 1]}`;
};

/** "Todos los días a las 08:00". */
export const scheduleText = (r: Pick<Reminder, "days" | "date" | "time">): string =>
  `${repeatText(r)} a las ${r.time}`;

export const weekdayShort = (d: Weekday) => WEEKDAY_SHORT[d];

export const REMINDER_TEXT_MAX = 140;
/** Para que nadie llene la base de recordatorios. */
export const MAX_REMINDERS_PER_USER = 50;
