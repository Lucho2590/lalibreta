"use client";

import Link from "next/link";
import { useCallback, useEffect, useState } from "react";
import { AlarmClock, BellOff, Loader2, MessageCircle, Plus, Trash2 } from "lucide-react";
import { toast } from "sonner";
import { BackChevron } from "@/components/layout/back-button";
import { Button } from "@/components/ui/button";
import { Card, CardContent } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { Skeleton } from "@/components/ui/skeleton";
import { Switch } from "@/components/ui/switch";
import { useAuth } from "@/hooks/use-auth";
import { apiJson, apiPost, errorText } from "@/lib/api";
import { getCurrentSubscription, pushSupported } from "@/lib/pwa/push-client";
import { cn } from "@/lib/utils";
import {
  ALL_DAYS,
  WORK_DAYS,
  scheduleText,
  sortDays,
  weekdayShort,
  type ReminderView,
  type Weekday,
} from "@/lib/domain/reminders";

type Repeat = "daily" | "workdays" | "days" | "once";

const REPEATS: { id: Repeat; label: string }[] = [
  { id: "daily", label: "Todos los días" },
  { id: "workdays", label: "Lun a vie" },
  { id: "days", label: "Elegir días" },
  { id: "once", label: "Una vez" },
];

// La semana arranca el lunes.
const WEEK: Weekday[] = [1, 2, 3, 4, 5, 6, 0];

const TZ = "America/Argentina/Buenos_Aires";
const ymd = (d: Date) =>
  new Intl.DateTimeFormat("en-CA", { timeZone: TZ, year: "numeric", month: "2-digit", day: "2-digit" }).format(d);

/** "hoy a las 08:00", "mañana a las 08:00", "el lunes a las 08:00". */
const whenText = (ms: number) => {
  const d = new Date(ms);
  const time = new Intl.DateTimeFormat("es-AR", { timeZone: TZ, hour: "2-digit", minute: "2-digit", hour12: false }).format(d);
  const day = ymd(d);
  const now = new Date();
  if (day === ymd(now)) return `hoy a las ${time}`;
  if (day === ymd(new Date(now.getTime() + 86_400_000))) return `mañana a las ${time}`;
  return `el ${new Intl.DateTimeFormat("es-AR", { timeZone: TZ, weekday: "long" }).format(d)}`;
};

export default function RecordatoriosPage() {
  const { user } = useAuth();
  const [items, setItems] = useState<ReminderView[] | null>(null);

  const load = useCallback(async () => {
    try {
      const r = await apiJson<{ reminders: ReminderView[] }>("/api/reminders");
      setItems(r.reminders);
    } catch (err) {
      console.error(err);
      toast.error("No se pudieron cargar los recordatorios");
      setItems([]);
    }
  }, []);

  useEffect(() => {
    // eslint-disable-next-line react-hooks/set-state-in-effect -- se cargan del server al entrar
    if (user) void load();
  }, [user, load]);

  const upsert = (r: ReminderView) =>
    setItems((prev) => {
      const list = prev ?? [];
      return list.some((x) => x.id === r.id) ? list.map((x) => (x.id === r.id ? r : x)) : [...list, r];
    });

  return (
    <div className="space-y-5">
      <div>
        <h1 className="text-2xl font-bold tracking-tight">
          <BackChevron />
          Recordatorios
        </h1>
        <p className="text-sm text-muted-foreground">
          Te llega una notificación a la hora que elijas: todos los días, algunos días o una sola vez.
        </p>
      </div>

      <PushHint />

      <div className="grid grid-cols-1 gap-4 lg:grid-cols-2">
        <NewReminder onCreated={upsert} />

        <div className="min-w-0 space-y-3">
          {items === null ? (
            <>
              <Skeleton className="h-20 rounded-3xl" />
              <Skeleton className="h-20 rounded-3xl" />
            </>
          ) : items.length === 0 ? (
            <Card className="rounded-3xl">
              <CardContent className="space-y-2 py-6 text-center text-sm text-muted-foreground">
                <AlarmClock className="mx-auto size-8 opacity-50" />
                <p>Todavía no tenés recordatorios.</p>
              </CardContent>
            </Card>
          ) : (
            items.map((r) => (
              <ReminderRow
                key={r.id}
                reminder={r}
                onChange={upsert}
                onDeleted={() => setItems((prev) => (prev ?? []).filter((x) => x.id !== r.id))}
              />
            ))
          )}

          <Card className="rounded-3xl bg-muted/40 ring-0">
            <CardContent className="flex gap-3 py-3 text-sm">
              <MessageCircle className="mt-0.5 size-4 shrink-0 text-muted-foreground" />
              <p className="text-muted-foreground">
                También se los podés pedir al agente por WhatsApp:{" "}
                <span className="text-foreground">«avisame todos los días a las 8 que tome la pastilla»</span>,{" "}
                <span className="text-foreground">«recordame mañana a las 10 que llame al banco»</span>.
              </p>
            </CardContent>
          </Card>
        </div>
      </div>
    </div>
  );
}

/** Si este dispositivo no tiene las notificaciones prendidas, avisa. */
function PushHint() {
  const [off, setOff] = useState(false);
  useEffect(() => {
    void (async () => {
      if (!pushSupported() || Notification.permission !== "granted") return setOff(true);
      setOff(!(await getCurrentSubscription()));
    })();
  }, []);
  if (!off) return null;
  return (
    <Link href="/notificaciones" className="block">
      <div className="flex items-center gap-3 rounded-3xl bg-amber-500/10 p-4 text-sm text-amber-900 ring-1 ring-amber-500/30 dark:text-amber-200">
        <BellOff className="size-4 shrink-0" />
        <p>
          Este dispositivo no tiene las notificaciones activadas.{" "}
          <span className="font-medium underline underline-offset-2">Activalas en Notificaciones</span> para que te
          lleguen los recordatorios.
        </p>
      </div>
    </Link>
  );
}

function NewReminder({ onCreated }: { onCreated: (r: ReminderView) => void }) {
  const [text, setText] = useState("");
  const [time, setTime] = useState("08:00");
  const [repeat, setRepeat] = useState<Repeat>("daily");
  const [days, setDays] = useState<Weekday[]>(WORK_DAYS);
  const [date, setDate] = useState(() => ymd(new Date()));
  const [busy, setBusy] = useState(false);

  const chosenDays: Weekday[] =
    repeat === "daily" ? ALL_DAYS : repeat === "workdays" ? WORK_DAYS : repeat === "days" ? days : [];

  const submit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!text.trim()) return toast.error("Escribí qué querés que te recuerde");
    if (repeat === "days" && days.length === 0) return toast.error("Elegí al menos un día");
    setBusy(true);
    try {
      const r = await apiPost<{ reminder: ReminderView }>("/api/reminders", {
        action: "create",
        text,
        time,
        days: chosenDays,
        date: repeat === "once" ? date : null,
      });
      onCreated(r.reminder);
      setText("");
      toast.success(`Listo: ${scheduleText(r.reminder).toLowerCase()}`);
    } catch (err) {
      toast.error(errorText(err));
    } finally {
      setBusy(false);
    }
  };

  return (
    <Card className="h-fit rounded-3xl">
      <CardContent className="py-4">
        <form onSubmit={submit} className="space-y-4">
          <div className="space-y-1.5">
            <label htmlFor="rem-text" className="text-sm font-medium">
              Qué te recuerdo
            </label>
            <Input
              id="rem-text"
              value={text}
              onChange={(e) => setText(e.target.value)}
              placeholder="Tomar la pastilla"
              maxLength={140}
              className="h-10"
            />
          </div>

          <div className="space-y-1.5">
            <span className="text-sm font-medium">Cuándo</span>
            <div className="flex flex-wrap gap-1.5">
              {REPEATS.map((r) => (
                <Chip key={r.id} on={repeat === r.id} onClick={() => setRepeat(r.id)}>
                  {r.label}
                </Chip>
              ))}
            </div>
            {repeat === "days" && (
              <div className="flex gap-1 pt-1">
                {WEEK.map((d) => (
                  <button
                    key={d}
                    type="button"
                    onClick={() =>
                      setDays((prev) => sortDays(prev.includes(d) ? prev.filter((x) => x !== d) : [...prev, d]))
                    }
                    className={cn(
                      "flex size-9 items-center justify-center rounded-full text-xs font-medium ring-1 transition",
                      days.includes(d)
                        ? "bg-primary text-primary-foreground ring-primary"
                        : "bg-background text-muted-foreground ring-border",
                    )}
                  >
                    {weekdayShort(d).slice(0, 2)}
                  </button>
                ))}
              </div>
            )}
          </div>

          <div className="flex gap-3">
            {repeat === "once" && (
              <div className="flex-1 space-y-1.5">
                <label htmlFor="rem-date" className="text-sm font-medium">
                  Día
                </label>
                <Input
                  id="rem-date"
                  type="date"
                  value={date}
                  min={ymd(new Date())}
                  onChange={(e) => setDate(e.target.value)}
                  className="h-10"
                />
              </div>
            )}
            <div className="flex-1 space-y-1.5">
              <label htmlFor="rem-time" className="text-sm font-medium">
                Hora
              </label>
              <Input
                id="rem-time"
                type="time"
                value={time}
                onChange={(e) => setTime(e.target.value)}
                required
                className="h-10"
              />
            </div>
          </div>

          <Button type="submit" className="w-full" size="lg" disabled={busy}>
            {busy ? <Loader2 className="animate-spin" /> : <Plus />} Crear recordatorio
          </Button>
        </form>
      </CardContent>
    </Card>
  );
}

function Chip({ on, onClick, children }: { on: boolean; onClick: () => void; children: React.ReactNode }) {
  return (
    <button
      type="button"
      onClick={onClick}
      className={cn(
        "rounded-full px-3 py-1.5 text-xs font-medium ring-1 transition",
        on ? "bg-primary text-primary-foreground ring-primary" : "bg-background text-muted-foreground ring-border",
      )}
    >
      {children}
    </button>
  );
}

function ReminderRow({
  reminder: r,
  onChange,
  onDeleted,
}: {
  reminder: ReminderView;
  onChange: (r: ReminderView) => void;
  onDeleted: () => void;
}) {
  const [busy, setBusy] = useState(false);
  const once = r.days.length === 0;
  const done = once && !r.active && r.lastSentAt !== null;

  const toggle = async (active: boolean) => {
    setBusy(true);
    try {
      const res = await apiPost<{ reminder: ReminderView }>("/api/reminders", { action: "update", id: r.id, active });
      onChange(res.reminder);
    } catch (err) {
      toast.error(errorText(err));
    } finally {
      setBusy(false);
    }
  };

  const remove = async () => {
    setBusy(true);
    try {
      await apiPost("/api/reminders", { action: "delete", id: r.id });
      onDeleted();
      toast.success("Recordatorio borrado");
    } catch (err) {
      toast.error(errorText(err));
      setBusy(false);
    }
  };

  return (
    <Card className={cn("rounded-3xl transition", !r.active && "opacity-60")}>
      <CardContent className="flex items-center gap-3 py-3">
        <div className="flex size-12 shrink-0 flex-col items-center justify-center rounded-2xl bg-muted">
          <span className="text-sm font-semibold tabular-nums">{r.time}</span>
        </div>
        <div className="min-w-0 flex-1">
          <p className="truncate text-sm font-medium">{r.text}</p>
          <p className="text-xs text-muted-foreground">
            {scheduleText(r)}
            {done
              ? " · Ya sonó"
              : !r.active
                ? " · Pausado"
                : r.nextAt && !once
                  ? ` · Próximo: ${whenText(r.nextAt)}`
                  : ""}
          </p>
        </div>
        {!done && (
          <Switch
            checked={r.active}
            disabled={busy}
            onCheckedChange={(v) => void toggle(v)}
            aria-label={r.active ? "Pausar" : "Activar"}
          />
        )}
        <Button variant="ghost" size="icon" onClick={() => void remove()} disabled={busy} aria-label="Borrar">
          <Trash2 className="text-muted-foreground" />
        </Button>
      </CardContent>
    </Card>
  );
}
