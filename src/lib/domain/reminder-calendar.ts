import type { CalendarEvent } from "./ical";
import { nextOccurrence, type Reminder } from "./reminders";

/** Cuánto ocupa un recordatorio en el calendario (no tiene fin, es un aviso). */
const REMINDER_DURATION_MIN = 15;

/** "YYYY-MM-DD" en Argentina (UTC−3 fijo) de un instante. */
const arYMD = (ms: number) => new Date(ms - 3 * 60 * 60 * 1000).toISOString().slice(0, 10);

/**
 * Un recordatorio → evento del calendario, con aviso a la hora. Los que se
 * repiten van como un solo evento con RRULE desde la primera vez que tocaban
 * después de crearlos. null si no hay qué mostrar (pausado, o de una vez sin fecha).
 */
export const reminderToEvent = (r: Reminder, appUrl: string): CalendarEvent | null => {
  if (r.days.length === 0) {
    if (!r.date) return null;
    // Los de una vez quedan aunque ya hayan sonado (como lo que pasó en la agenda), salvo que se pausen antes.
    if (!r.active && r.lastSentAt === null) return null;
  } else if (!r.active) {
    return null;
  }
  let date = r.date;
  if (r.days.length > 0) {
    // La primera vez tiene que ser uno de los días del RRULE (si no, los calendarios la suman de más).
    const first = nextOccurrence(r, r.createdAt - 1);
    if (first === null) return null;
    date = arYMD(first);
  }
  return {
    id: `reminder-${r.id}`,
    title: `⏰ ${r.text}`,
    date: date!,
    time: r.time,
    durationMin: REMINDER_DURATION_MIN,
    repeatDays: r.days,
    alarm: true,
    description: "Recordatorio de La Libreta",
    url: `${appUrl}/recordatorios`,
  };
};
