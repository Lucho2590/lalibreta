import { NextResponse } from "next/server";
import { z } from "zod";
import { UnauthorizedError, getAuthedUser, unauthorizedResponse } from "@/lib/server/auth";
import {
  ReminderError,
  createReminder,
  deleteReminder,
  listReminders,
  toView,
  updateReminder,
} from "@/lib/server/reminders";
import type { Weekday } from "@/lib/domain/reminders";

export const runtime = "nodejs";

/** Recordatorios del usuario (la colección es solo del server). */

const day = z.number().int().min(0).max(6).transform((d) => d as Weekday);
const ymd = z.string().regex(/^\d{4}-\d{2}-\d{2}$/);

const bodySchema = z.discriminatedUnion("action", [
  z.object({
    action: z.literal("create"),
    text: z.string().min(1).max(200),
    time: z.string(),
    days: z.array(day).max(7),
    date: ymd.nullable().optional(),
  }),
  z.object({
    action: z.literal("update"),
    id: z.string().min(1),
    text: z.string().min(1).max(200).optional(),
    time: z.string().optional(),
    days: z.array(day).max(7).optional(),
    date: ymd.nullable().optional(),
    active: z.boolean().optional(),
  }),
  z.object({ action: z.literal("delete"), id: z.string().min(1) }),
]);

const authed = async (req: Request) => {
  try {
    return await getAuthedUser(req);
  } catch (err) {
    if (err instanceof UnauthorizedError) return null;
    throw err;
  }
};

export async function GET(req: Request) {
  const user = await authed(req);
  if (!user) return unauthorizedResponse();
  const reminders = await listReminders(user.uid);
  return NextResponse.json({ reminders: reminders.map(toView) });
}

export async function POST(req: Request) {
  const user = await authed(req);
  if (!user) return unauthorizedResponse();
  const parsed = bodySchema.safeParse(await req.json().catch(() => null));
  if (!parsed.success) return NextResponse.json({ error: "Datos inválidos" }, { status: 400 });
  const body = parsed.data;
  try {
    if (body.action === "create") {
      const r = await createReminder(user.uid, body);
      return NextResponse.json({ ok: true, reminder: toView(r) });
    }
    if (body.action === "update") {
      const { id, text, time, days, date, active } = body;
      const r = await updateReminder(user.uid, id, { text, time, days, date, active });
      return NextResponse.json({ ok: true, reminder: toView(r) });
    }
    await deleteReminder(user.uid, body.id);
    return NextResponse.json({ ok: true });
  } catch (err) {
    if (err instanceof ReminderError) return NextResponse.json({ error: err.message }, { status: 400 });
    console.error("[reminders]", err);
    return NextResponse.json({ error: "No se pudo completar" }, { status: 500 });
  }
}
