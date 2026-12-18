/**
 * Novedades de La Libreta. Al abrir la app, cada usuario ve las que salieron
 * después de la última que vio (`users/{uid}.novedadesSeen`, una fecha
 * YYYY-MM-DD) o, si nunca vio ninguna, después de que se registró: a quien
 * recién llega no le contamos como "nuevo" lo que ya estaba.
 *
 * Para sumar una novedad: agregala ARRIBA de todo con la fecha de hoy.
 */

export type NovedadIcon =
  | "vaquitas"
  | "listas"
  | "contactos"
  | "inicio"
  | "monedas"
  | "agenda"
  | "clima"
  | "reloj"
  | "editar"
  | "gente"
  | "resumen"
  | "fijos"
  | "recordatorios";

export interface Novedad {
  id: string;
  /** Día en que salió (YYYY-MM-DD). */
  date: string;
  icon: NovedadIcon;
  title: string;
  body: string;
  /** Algo para escribirle al agente por WhatsApp. */
  whatsapp?: string;
  /** Dónde verlo en la app. */
  href?: string;
  cta?: string;
}

/** De la más nueva a la más vieja. */
export const NOVEDADES: Novedad[] = [
  {
    id: "recordatorios-en-el-calendario",
    date: "2026-12-18",
    icon: "recordatorios",
    title: "Tus recordatorios, en tu calendario",
    body: "Si ya sumaste la agenda a Google Calendar o al calendario del celular, ahora también aparecen tus recordatorios, a su hora y con los días en que se repiten. Puede tardar unas horas en verse la primera vez.",
    href: "/recordatorios",
    cta: "Ver mis recordatorios",
  },
  {
    id: "cobachas-de-ahorro",
    date: "2026-12-18",
    icon: "inicio",
    title: "Cobachas de ahorro, aparte",
    body: "Marcá una cobacha como ahorro (un fondo de emergencia, por ejemplo) y se sigue viendo en tus cuentas, pero ya no suma en «Disponible»: abajo te mostramos cuánto tenés ahorrado aparte.",
    whatsapp: "Creame una cobacha de ahorro «Fondo de emergencia» en Mercado Pago",
    href: "/cuentas",
    cta: "Ver mis cuentas",
  },
  {
    id: "cuentas-con-gente-por-mes",
    date: "2026-12-17",
    icon: "gente",
    title: "Con cada persona, mes a mes",
    body: "En la ficha de cada persona ahora ves la diferencia de cada mes: movete con las flechas de arriba para ver la de otro mes. Abajo, «Deuda total» te dice cuánto queda contando todo. Y en el historial, lo que se paga más adelante aparece en gris con «se paga en enero».",
    href: "/compartidas",
    cta: "Ver cuentas con gente",
  },
  {
    id: "recordatorios",
    date: "2026-12-16",
    icon: "recordatorios",
    title: "Recordatorios a la hora que quieras",
    body: "Pedile al agente que te avise algo todos los días, algunos días de la semana o una sola vez, y te llega la notificación a esa hora. Los ves, pausás o borrás en Recordatorios. Y los avisos de la mañana (vencimientos, fijos, agenda y clima) ahora llegan a las 7.",
    whatsapp: "avisame todos los días a las 8 que tome la pastilla",
    href: "/recordatorios",
    cta: "Ver recordatorios",
  },
  {
    id: "tomar-gastos-compartidos",
    // Un día después de la anterior: quien ya la vio también ve esta.
    date: "2026-12-10",
    icon: "gente",
    title: "Tomá los gastos de una tarjeta que te comparten",
    body: "Si alguien te deja ver todos los gastos de su tarjeta, en Cuentas abrí esa tarjeta y tocá un gasto: «Es mío», «A medias» u otro %. Va a tus gastos y queda como plata que le debés, cuota por cuota como la paga la tarjeta. A la otra persona le avisamos, y si te equivocaste, tocalo de nuevo y elegí «Ya no es mío».",
    whatsapp: "lo de Zara de la Visa de Luciano es mío",
    href: "/cuentas",
    cta: "Ver cuentas",
  },
  {
    id: "resumen-falta-algo",
    date: "2026-12-09",
    icon: "resumen",
    title: "Te aviso si algo no está en el resumen",
    body: "Cuando cargás el resumen de la tarjeta (en la app o por WhatsApp), te muestro lo que tenés cargado en esa tarjeta para ese vencimiento y el resumen no trae: un gasto cargado con la tarjeta equivocada, mal cargado o que todavía no entró. Así el total te da igual que el del banco.",
    href: "/resumenes",
    cta: "Cargar un resumen",
  },
  {
    id: "agenda-compartir",
    date: "2026-11-27",
    icon: "agenda",
    title: "Compartí una actividad cuando quieras",
    body: "En la agenda, tocá ⋮ en una actividad tuya y elegí «Compartir»: sumá a alguien de tus contactos o por email (o sacalo de la lista). Le llega la invitación y, si acepta, la ve en su agenda. Por WhatsApp también: tu agente ya puede sumar gente a algo que agendaste antes.",
    whatsapp: "compartí la cena del sábado con Orne",
    href: "/agenda",
    cta: "Ver la agenda",
  },
  {
    id: "fijos-del-resumen",
    // Un día después de la anterior: quien ya la vio también ve esta.
    date: "2026-11-25",
    icon: "fijos",
    title: "Lo que pagás todos los meses, reconocido solo",
    body: "Cuando mandás el resumen de la tarjeta, tu agente te pregunta por lo que podría repetirse todos los meses (la prepaga, una mutual, un seguro, el colegio) y lo deja como fijo. En la app, editá cualquier gasto y prendé «Se repite todos los meses». Desde ahí, en los próximos resúmenes lo reconozco solo, aunque figure con un nombre raro, y no se duplica.",
    whatsapp: "la mutual del resumen es la prepaga, la pago todos los meses",
    href: "/movimientos",
    cta: "Ver movimientos",
  },
  {
    id: "vaquitas-pasar-gasto",
    // Un día después de la de resúmenes: quien ya la vio también ve esta.
    date: "2026-11-24",
    icon: "vaquitas",
    title: "Pasá un gasto a una vaquita",
    body: "¿Lo cargaste como gasto común y era de la vaquita? En Movimientos tocá «Pasar a una vaquita»: queda en la misma tarjeta o cuenta, sin duplicarse, y en tus gastos cuenta solo tu parte. Además, cargar un gasto en la vaquita es más corto: primero quién pagó, después el monto, y listo. Y si alguien de la vaquita se sumó después a La Libreta, vinculalo (la app te lo sugiere): ve la vaquita y su parte va a sus gastos. Tu agente ya conoce a todos los de tus vaquitas, aunque no estén en tus contactos, y por WhatsApp también suma gente, corrige o borra gastos de la vaquita.",
    whatsapp: "en la vaquita, Ale pagó 32 mil del súper",
    href: "/movimientos",
    cta: "Ver movimientos",
  },
  {
    id: "resumen-celu",
    // Un día después de las de hoy: quien ya las vio también ve esta.
    date: "2026-11-23",
    icon: "resumen",
    title: "Importar resúmenes desde el celu",
    body: "Subí el PDF o una foto del resumen de la tarjeta desde el celular: la app lee los consumos, les ponés categoría y no duplica lo que ya tenías. Si se lo mandás a tu agente por WhatsApp, reconoce la tarjeta por los últimos 4 números y aprende las categorías igual que la app.",
    href: "/resumenes",
    cta: "Importar un resumen",
  },
  {
    id: "agregar-contacto",
    date: "2026-11-22",
    icon: "gente",
    title: "Sumá a tu gente a La Libreta",
    body: "En Contactos escribí el WhatsApp o el email de alguien, o buscá en tu agenda, y te decimos al toque quién ya usa La Libreta: a esos les mandás la solicitud con un toque; al resto lo invitás por WhatsApp o le llega un mail tuyo. También podés compartirle contactos a tu agente por WhatsApp (📎 → Contacto).",
    whatsapp: "agregá a 11 5555-1234",
    href: "/contactos",
    cta: "Agregar un contacto",
  },
  {
    id: "vaquitas",
    date: "2026-11-22",
    icon: "vaquitas",
    title: "Vaquitas",
    body: "Gastos en grupo para un viaje, un asado o una salida: quién puso qué y quién le paga a quién, con la menor cantidad de pagos. Podés sumar familias (cuentan como una parte) y gente sin la app.",
    whatsapp: "anotá en la vaquita del viaje: nafta 40 mil",
    href: "/vaquitas",
    cta: "Armar una vaquita",
  },
  {
    id: "listas",
    date: "2026-11-22",
    icon: "listas",
    title: "Listas",
    body: "Súper, regalos, invitados: listas con precio estimado y tope de gasto, agrupadas como quieras y compartidas con quien quieras. Cuando comprás algo, cargás el gasto desde la lista y se suma al tope.",
    whatsapp: "agregá yerba y café a la lista del súper",
    href: "/listas",
    cta: "Ver mis listas",
  },
  {
    id: "contactos",
    date: "2026-11-22",
    icon: "contactos",
    title: "Contactos con apodos y alias",
    body: "Cada contacto tiene su ficha con apodos («mi señora», «el Colo») y su alias o CBU para transferirle. El agente los reconoce por el apodo y te pasa el alias listo para copiar.",
    whatsapp: "pasame el alias de Juan",
    href: "/contactos",
    cta: "Ver contactos",
  },
  {
    id: "inicio",
    date: "2026-11-21",
    icon: "inicio",
    title: "Inicio y menú a tu gusto",
    body: "El inicio muestra primero tu balance, y los fijos, la agenda o el clima quedan como íconos arriba. Además podés ordenar el menú: en el celular, en «Más», mantené apretado un ícono y movelo; en la compu, arrastrá la fila. Y la app abre al instante con lo último que viste.",
  },
  {
    id: "monedas",
    date: "2026-11-21",
    icon: "monedas",
    title: "Euros, reales y más monedas",
    body: "Además de pesos y dólares, ahora podés tener cuentas en euros, libras, reales, pesos uruguayos y chilenos. Los totales en pesos usan la cotización oficial del BCRA.",
    whatsapp: "¿a cuánto está el euro?",
    href: "/cuentas",
    cta: "Ir a Cuentas",
  },
  {
    id: "agenda",
    date: "2026-11-21",
    icon: "agenda",
    title: "Agenda con calendario",
    body: "Vista de calendario y filtro por mes. Podés verla en Google Calendar o en el calendario del celular, e invitar a otros a tus actividades: si cambiás algo, les llega el aviso.",
    whatsapp: "el sábado a las 21 cena con Orne",
    href: "/agenda",
    cta: "Ver la agenda",
  },
  {
    id: "clima",
    date: "2026-11-21",
    icon: "clima",
    title: "Clima y alertas del SMN",
    body: "El pronóstico de donde estás y las alertas oficiales del SMN (tormentas, viento, calor) en tu zona, que te llegan como aviso.",
    whatsapp: "¿llueve mañana?",
    href: "/clima",
    cta: "Ver el clima",
  },
  {
    id: "reloj",
    date: "2026-11-21",
    icon: "reloj",
    title: "Avisos en el reloj",
    body: "Los avisos ahora se pueden borrar, y en Notificaciones › Configuración tenés los pasos para verlos en tu reloj inteligente. Si tu reloj no los muestra, prendé la copia por WhatsApp.",
    whatsapp: "¿cómo hago para que me lleguen los avisos al reloj?",
    href: "/notificaciones",
    cta: "Configurar avisos",
  },
  {
    id: "editar",
    date: "2026-11-17",
    icon: "editar",
    title: "Editar lo que ya cargaste",
    body: "Con el lápiz ✏️ cambiás monto, cuenta, categoría, fecha o cuotas de un gasto o ingreso, y también tus fijos. Si estaba dividido con alguien, se recalcula y le avisa.",
    href: "/movimientos",
    cta: "Ir a Movimientos",
  },
  {
    id: "gente",
    date: "2026-11-16",
    icon: "gente",
    title: "Cuentas con gente",
    body: "Dividí gastos con otras personas (en partes o en cuotas), anotá lo que le pasaste o te prestaron, y mirá quién te debe y a quién le debés. Con «dividir siempre», los gastos de un comercio se dividen solos.",
    whatsapp: "la mitad es de Orne",
    href: "/compartidas",
    cta: "Ver cuentas con gente",
  },
];

export const LATEST_NOVEDAD = NOVEDADES[0]?.date ?? "";

/** Fecha YYYY-MM-DD en Argentina. */
export const arDate = (d: Date) => d.toLocaleDateString("en-CA", { timeZone: "America/Argentina/Buenos_Aires" });

/**
 * Las que le tocan ver: posteriores a la última que vio o, si nunca vio
 * ninguna, a la fecha en que se registró.
 */
export const pendingNovedades = (seen: string | null | undefined, signedUpAt: string | null): Novedad[] => {
  const since = seen ?? signedUpAt;
  return since ? NOVEDADES.filter((n) => n.date > since) : NOVEDADES;
};
