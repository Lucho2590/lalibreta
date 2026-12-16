import { NextResponse } from "next/server";
import { cronAuthorized } from "@/lib/server/cron-auth";
import { runDailyOnce } from "@/lib/server/cron-tick";

export const runtime = "nodejs";
export const maxDuration = 300;

/**
 * Respaldo de los avisos del día: lo llama Vercel Cron (ver vercel.json, a
 * las 10 UTC = 7 de Argentina; en Hobby puede caer en cualquier minuto de esa
 * hora). Normalmente ya los mandó `/api/cron/tick` a las 7:00 y esto no hace
 * nada. `?force=1` los corre igual (las claves fijas evitan repetir avisos).
 */
export async function GET(req: Request) {
  if (!cronAuthorized(req)) return NextResponse.json({ error: "No autorizado" }, { status: 401 });
  const force = new URL(req.url).searchParams.get("force") === "1";
  const result = await runDailyOnce(new Date(), { force });
  console.log("[cron] avisos del día", result ?? "ya corrieron hoy");
  return NextResponse.json({ ok: true, ran: !!result, ...(result ?? {}) });
}
