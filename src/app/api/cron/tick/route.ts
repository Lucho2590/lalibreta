import { NextResponse, after } from "next/server";
import { cronAuthorized } from "@/lib/server/cron-auth";
import { tickReminders, tickScheduledJobs } from "@/lib/server/cron-tick";

export const runtime = "nodejs";
export const maxDuration = 300;

/**
 * Lo llama cron-job.org cada minuto con `Authorization: Bearer $CRON_SECRET`.
 * Manda los recordatorios que ya tienen que sonar y, después de responder,
 * los avisos del día (a las 7) y las alertas del clima (cada 30 min).
 */
export async function GET(req: Request) {
  if (!cronAuthorized(req)) return NextResponse.json({ error: "No autorizado" }, { status: 401 });
  const now = new Date();
  const reminders = await tickReminders(now);
  if ("sent" in reminders && reminders.due > 0) console.log("[tick] recordatorios", reminders);
  after(() => tickScheduledJobs(now));
  return NextResponse.json({ ok: true, reminders });
}
