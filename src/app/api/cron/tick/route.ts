import { NextResponse, after } from "next/server";
import { cronAuthorized } from "@/lib/server/cron-auth";
import { markTick, tickReminders, tickScheduledJobs } from "@/lib/server/cron-tick";

export const runtime = "nodejs";
export const maxDuration = 300;

/**
 * Lo llama cron-job.org cada minuto con `Authorization: Bearer $CRON_SECRET`.
 * Ojo: a `https://www.lalibreta.com.ar/...` — el dominio sin www redirige (307)
 * y en la redirección se pierde el header, así que da 401.
 * Manda los recordatorios que ya tienen que sonar y, después de responder,
 * los avisos del día (a las 7) y las alertas del clima (cada 30 min).
 */
export async function GET(req: Request) {
  if (!cronAuthorized(req)) return NextResponse.json({ error: "No autorizado" }, { status: 401 });
  const now = new Date();
  const reminders = await tickReminders(now);
  if ("sent" in reminders && reminders.due > 0) console.log("[tick] recordatorios", reminders);
  after(async () => {
    await markTick(now, reminders);
    await tickScheduledJobs(now);
  });
  return NextResponse.json({ ok: true, reminders });
}
