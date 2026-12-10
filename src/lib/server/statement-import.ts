import "server-only";

import { randomUUID } from "node:crypto";
import { FieldValue, type Timestamp } from "firebase-admin/firestore";
import { adminDb } from "./firebase-admin";
import { DOCUMENT_MODEL, openai } from "./agent/openai";
import { extractPdfText } from "./agent/pdf-text";
import { recordAiUsage, usageFromChat } from "./ai-usage";
import { createAccountAdmin } from "./accounts-admin";
import { createTransactionAdmin } from "./transactions-admin";
import { saveStatementAdmin } from "./statements-admin";
import { loadAccounts, loadCategories, toServerAccount } from "./queries-admin";
import { dateFromYMD, isYMD } from "./time";
import { fijoForLine, normalizeMerchant, type FijoMatchInfo } from "@/lib/domain/merchants";
import { activeSplitIdsForTx } from "./splits";
import { applySplitRules, relinkProjectedSplits, type RemovedProjected } from "./split-rules";
import {
  isCreditLine,
  isDollarPerceptionRefund,
  isPaymentLine,
  type AnalyzedLine,
  type ImportLine,
  type ImportPayload,
  type ImportResult,
  type NotInStatement,
  type StatementAnalysis,
} from "@/lib/domain/statement-import";
import type { Currency, StatementLineType } from "@/lib/domain/types";
import type { StatementDraft } from "./whatsapp/types";

/**
 * Importar un resumen de tarjeta desde la web:
 * - analyzeStatement: lee el PDF/imagen con IA, elige la tarjeta, sugiere
 *   categorías (primero las reglas aprendidas del usuario) y marca lo que ya
 *   estaba cargado. No guarda nada.
 * - importStatement: guarda el resumen y fechas, carga los consumos elegidos
 *   como gastos (las cuotas, con la compra completa) y aprende las categorías
 *   (users/{uid}/categoryRules/{comercio}).
 */

const round2 = (n: number) => Math.round(n * 100) / 100;
const LINE_TYPES: StatementLineType[] = [
  "purchase", "installment", "subscription", "tax", "fee", "interest", "payment", "credit", "other",
];

// === Reglas aprendidas ===

export interface CategoryRule {
  key: string;
  categoryId: string;
  sample: string;
  count: number;
}

export const loadCategoryRules = async (uid: string): Promise<CategoryRule[]> => {
  const snap = await adminDb().collection(`users/${uid}/categoryRules`).get();
  return snap.docs.map((d) => ({
    key: d.id,
    categoryId: String(d.data().categoryId ?? ""),
    sample: String(d.data().sample ?? d.id),
    count: Number(d.data().count ?? 1),
  }));
};

// === Análisis ===

const SCHEMA = {
  type: "object",
  additionalProperties: false,
  required: [
    "cardLast4", "cardBrand", "cardBank", "suggestedCardName", "matchedAccountId",
    "closingDate", "dueDate", "nextClosingDate", "nextDueDate", "totalARS", "totalUSD",
    "minimumPayment", "lines",
  ],
  properties: {
    cardLast4: { type: ["string", "null"], description: "Últimos 4 dígitos de la tarjeta" },
    cardBrand: { type: ["string", "null"], description: "Visa, Mastercard, Amex…" },
    cardBank: { type: ["string", "null"], description: "Banco o emisor" },
    suggestedCardName: { type: "string", description: 'Nombre corto para la tarjeta, ej. "Visa Galicia"' },
    matchedAccountId: {
      type: ["string", "null"],
      description: "id de la tarjeta del usuario a la que corresponde el resumen, o null si no está",
    },
    closingDate: { type: "string", description: "Cierre de este resumen, YYYY-MM-DD" },
    dueDate: { type: "string", description: "Vencimiento de este resumen, YYYY-MM-DD" },
    nextClosingDate: { type: ["string", "null"] },
    nextDueDate: { type: ["string", "null"] },
    totalARS: { type: "number" },
    totalUSD: { type: "number" },
    minimumPayment: { type: ["number", "null"] },
    lines: {
      type: "array",
      items: {
        type: "object",
        additionalProperties: false,
        required: [
          "date", "rawDescription", "description", "amount", "currency", "installmentNumber",
          "installmentsTotal", "type", "categoryId",
        ],
        properties: {
          date: { type: ["string", "null"], description: "YYYY-MM-DD" },
          rawDescription: { type: "string", description: "La descripción TAL CUAL figura en el resumen" },
          description: { type: "string", description: "Descripción limpia y legible" },
          amount: { type: "number" },
          currency: { type: "string", enum: ["ARS", "USD"] },
          installmentNumber: { type: ["integer", "null"] },
          installmentsTotal: { type: ["integer", "null"] },
          type: { type: "string", enum: LINE_TYPES },
          categoryId: {
            type: ["string", "null"],
            description:
              "id de una categoría de GASTO. Para montos negativos (reintegros/devoluciones), la categoría del gasto que devuelven (ej. devolución de un impuesto → Impuestos)",
          },
        },
      },
    },
  },
} as const;

interface RawAnalysis {
  cardLast4: string | null;
  cardBrand: string | null;
  cardBank: string | null;
  suggestedCardName: string;
  matchedAccountId: string | null;
  closingDate: string;
  dueDate: string;
  nextClosingDate: string | null;
  nextDueDate: string | null;
  totalARS: number;
  totalUSD: number;
  minimumPayment: number | null;
  lines: Array<{
    date: string | null;
    rawDescription: string;
    description: string;
    amount: number;
    currency: Currency;
    installmentNumber: number | null;
    installmentsTotal: number | null;
    type: StatementLineType;
    categoryId: string | null;
  }>;
}

const monthKeyOf = (y: number, m: number) => `${y}-${String(m).padStart(2, "0")}`;
/** "2026-11" + n meses (n puede ser negativo). */
export const addMonthsKey = (period: string, n: number): string => {
  const [y, m] = period.split("-").map(Number);
  const total = y * 12 + (m - 1) + n;
  return monthKeyOf(Math.floor(total / 12), (total % 12) + 1);
};

export const analyzeStatement = async (
  uid: string,
  file: { data: Buffer; mimeType: string; filename: string },
): Promise<StatementAnalysis> => {
  const [accounts, categories, rules] = await Promise.all([
    loadAccounts(uid),
    loadCategories(uid),
    loadCategoryRules(uid),
  ]);
  const cards = accounts.filter((a) => a.type === "credit" && a.active);
  const catName = new Map(categories.map((c) => [c.id, c.name]));

  const system = `Leés resúmenes de tarjeta de crédito argentinos y devolvés sus datos en el JSON pedido.
- Fechas en YYYY-MM-DD (los resúmenes suelen traer DD-MM-YY o "23 Oct 25").
- Incluí TODAS las líneas del detalle, sin inventar ninguna. Montos positivos para consumos y cargos; negativos para pagos, bonificaciones y devoluciones.
- Fijate en qué columna está cada monto (pesos o dólares).
- Tipos: purchase (compra en 1 pago), installment (cuota de una compra en cuotas: completá installmentNumber e installmentsTotal, ej. "03/06" → 3 y 6), subscription (lo que se debita TODOS LOS MESES: suscripciones como Spotify, Netflix, Google, Apple, Adobe; servicios como telefonía/celular (Claro, Personal, Movistar), internet, cable, luz, gas, agua; seguros de compañías (Federación Patronal, La Caja, Sancor…); prepagas, gimnasios), tax (IVA, sellos, percepciones, IIBB, DB.RG…), fee (comisiones, mantenimiento, seguros del banco), interest (intereses), payment ("SU PAGO"), credit (devoluciones de compras), other. Una bonificación de un impuesto/comisión lleva el mismo tipo que lo que bonifica, con monto negativo.
- rawDescription: el texto exacto de la línea. description: una versión limpia para leer ("COTO CICSA SUC 112" → "Coto", "MERPAGO*RAPPI" → "Rappi"), sin perder el comercio.
- categoryId: SIEMPRE una categoría de GASTO de la lista. Para reintegros, devoluciones y bonificaciones (montos negativos), la del gasto que devuelven: devolución o bonificación de un impuesto/comisión → la de impuestos; devolución de una compra → la categoría de esa compra. Para pagos, null. Respetá las preferencias del usuario de abajo.
- matchedAccountId: si el resumen es de una de las tarjetas del usuario (por últimos 4 dígitos, marca y banco), su id; si no, null.

Tarjetas del usuario:
${cards.map((a) => `- id=${a.id} | "${a.name}"${a.last4 ? ` | termina en ${a.last4}` : ""}`).join("\n") || "(ninguna)"}

Categorías de gasto:
${categories.filter((c) => c.kind === "expense").map((c) => `- id=${c.id} | ${c.name}`).join("\n")}

Categorías de ingreso:
${categories.filter((c) => c.kind === "income").map((c) => `- id=${c.id} | ${c.name}`).join("\n")}

Preferencias del usuario (comercio → categoría que eligió antes):
${rules
  .sort((a, b) => b.count - a.count)
  .slice(0, 150)
  .map((r) => `- ${r.sample} → ${catName.get(r.categoryId) ?? "?"}`)
  .join("\n") || "(todavía ninguna)"}`;

  const base64 = file.data.toString("base64");
  const isPdf = file.mimeType === "application/pdf";
  // PDF con texto: mandamos el texto (sin las imágenes de cada página, mucho más barato).
  const pdfText = isPdf ? await extractPdfText(file.data) : null;
  const completion = await openai().chat.completions.create({
    model: DOCUMENT_MODEL,
    messages: [
      { role: "system", content: system },
      {
        role: "user",
        content: [
          { type: "text", text: pdfText ? "Este es el resumen (texto extraído del PDF, respetando las columnas)." : "Este es el resumen." },
          pdfText
            ? { type: "text", text: pdfText }
            : isPdf
            ? { type: "file", file: { filename: file.filename || "resumen.pdf", file_data: `data:application/pdf;base64,${base64}` } }
            : { type: "image_url", image_url: { url: `data:${file.mimeType};base64,${base64}`, detail: "high" } },
        ],
      },
    ],
    response_format: {
      type: "json_schema",
      json_schema: { name: "card_statement", strict: true, schema: SCHEMA as unknown as Record<string, unknown> },
    },
  });
  void recordAiUsage(uid, "statement", completion.model || DOCUMENT_MODEL, usageFromChat(completion.usage));
  const content = completion.choices[0]?.message?.content;
  if (!content) throw new Error("La IA no devolvió el análisis");
  const raw = JSON.parse(content) as RawAnalysis;
  if (!isYMD(raw.closingDate) || !isYMD(raw.dueDate)) {
    throw new Error("No pude leer las fechas de cierre y vencimiento del resumen");
  }

  // Tarjeta: últimos 4 dígitos > lo que propuso la IA > nueva.
  const last4 = raw.cardLast4?.replace(/\D/g, "").slice(-4) || null;
  const byLast4 = last4 ? cards.find((a) => a.last4 === last4) : undefined;
  const byAi = cards.find((a) => a.id === raw.matchedAccountId);
  const matched = byLast4 ?? byAi ?? null;

  const ruleByKey = new Map(rules.map((r) => [r.key, r]));
  const catKind = new Map(categories.map((c) => [c.id, c.kind]));
  const lines: AnalyzedLine[] = raw.lines.map((l, index) => {
    // La clave sale del texto original (la versión "limpia" de la IA puede
    // cambiar entre resúmenes: "MERPAGO*RAPPI" → "Mercado Pago Rappi").
    const merchantKey = normalizeMerchant(l.rawDescription || l.description);
    // Siempre categorías de gasto: un reintegro de tarjeta descuenta del gasto
    // que devuelve (ej. devolución de impuesto → Impuestos), no es un ingreso.
    const wantKind = "expense";
    const rule = ruleByKey.get(merchantKey);
    let suggestedCategoryId: string | null = null;
    let categorySource: AnalyzedLine["categorySource"] = null;
    if (l.type !== "payment") {
      if (rule && catKind.get(rule.categoryId) === wantKind) {
        suggestedCategoryId = rule.categoryId;
        categorySource = "rule";
      } else if (l.categoryId && catKind.get(l.categoryId) === wantKind) {
        suggestedCategoryId = l.categoryId;
        categorySource = "ai";
      }
    }
    const hasInstallments = (l.installmentsTotal ?? 0) > 1 && (l.installmentNumber ?? 0) >= 1;
    return {
      index,
      date: l.date && isYMD(l.date) ? l.date : null,
      description: l.description.trim(),
      amount: round2(l.amount),
      currency: l.currency,
      installmentNumber: hasInstallments ? l.installmentNumber : null,
      installmentsTotal: hasInstallments ? l.installmentsTotal : null,
      type: hasInstallments && l.type === "purchase" ? "installment" : l.type,
      merchantKey,
      suggestedCategoryId,
      categorySource,
      duplicateOf: null,
    };
  });

  const period = raw.closingDate.slice(0, 7);
  if (matched) {
    // Lo que ya es un fijo de la tarjeta se reconoce solo (ej. la prepaga).
    const fijoSnap = await adminDb().collection(`users/${uid}/recurring`).where("accountId", "==", matched.id).get();
    const fijos = fijoSnap.docs.map((d) => fijoInfo(d.id, d.data()));
    raw.lines.forEach((l, i) => {
      const line = lines[i];
      if (line.amount <= 0 || line.installmentNumber || !["purchase", "subscription", "other", "fee"].includes(line.type)) return;
      const f =
        fijoForLine(fijos, matched.id, l.rawDescription || l.description) ?? fijoForLine(fijos, matched.id, line.description);
      if (!f) return;
      line.type = "subscription";
      line.recurringId = f.id;
      line.recurringName = f.name;
    });
    await markDuplicates(uid, matched.id, period, lines);
  }
  const notInStatement = matched ? await findNotInStatement(uid, matched.id, period, lines) : [];

  return {
    card: {
      last4,
      brand: raw.cardBrand,
      bank: raw.cardBank,
      suggestedName: raw.suggestedCardName || [raw.cardBrand, raw.cardBank].filter(Boolean).join(" ") || "Tarjeta",
    },
    matchedAccountId: matched?.id ?? null,
    closingDate: raw.closingDate,
    dueDate: raw.dueDate,
    nextClosingDate: raw.nextClosingDate && isYMD(raw.nextClosingDate) ? raw.nextClosingDate : null,
    nextDueDate: raw.nextDueDate && isYMD(raw.nextDueDate) ? raw.nextDueDate : null,
    totalARS: round2(raw.totalARS ?? 0),
    totalUSD: round2(raw.totalUSD ?? 0),
    minimumPayment: raw.minimumPayment != null ? round2(raw.minimumPayment) : null,
    lines,
    notInStatement,
  };
};

/**
 * Marca las líneas que ya estaban cargadas en esa tarjeta:
 * - cuota k/N: una cuota con el mismo número, monto (±1%) y moneda en ese resumen
 * - compra en 1 pago: mismo monto (±1%) y moneda, en este resumen o el anterior,
 *   comprada ±5 días de la fecha de la línea (si la hay)
 */
export const markDuplicates = async (
  uid: string,
  accountId: string,
  period: string,
  lines: AnalyzedLine[],
): Promise<void> => {
  const db = adminDb();
  const [insSnap, txSnap] = await Promise.all([
    db.collection(`users/${uid}/installments`).where("accountId", "==", accountId).get(),
    db.collection(`users/${uid}/transactions`).where("accountId", "==", accountId).get(),
  ]);
  const purchaseDay = new Map(
    txSnap.docs.map((d) => [d.id, (d.data().purchaseDate as Timestamp | undefined)?.toMillis() ?? null]),
  );
  const candidates = insSnap.docs.map((d) => ({ id: d.id, ...(d.data() as Record<string, unknown>) })) as Array<{
    id: string;
    transactionId: string;
    amount: number;
    currency?: Currency;
    kind: string;
    billingMonth: string;
    installmentNumber: number;
    totalInstallments: number;
    projected?: boolean;
  }>;
  const used = new Set<string>();
  const prev = addMonthsKey(period, -1);
  const near = (a: number, b: number) => Math.abs(Math.abs(a) - Math.abs(b)) <= Math.max(1, Math.abs(b) * 0.01);

  for (const line of lines) {
    if (isPaymentLine(line)) continue;
    const kind = line.amount < 0 ? "income" : "expense";
    const match = candidates.find((c) => {
      // Los estimados (suscripciones proyectadas) no cuentan: se reemplazan al importar.
      if (c.projected) return false;
      if (used.has(c.id) || c.kind !== kind || (c.currency ?? "ARS") !== line.currency) return false;
      if (!near(c.amount, line.amount)) return false;
      if (line.installmentNumber) {
        return c.billingMonth === period && c.installmentNumber === line.installmentNumber;
      }
      if (c.totalInstallments > 1) return false;
      if (c.billingMonth !== period && c.billingMonth !== prev) return false;
      if (!line.date) return true;
      const bought = purchaseDay.get(c.transactionId);
      if (bought == null) return true;
      return Math.abs(bought - dateFromYMD(line.date).getTime()) <= 5 * 24 * 3600 * 1000;
    });
    if (match) {
      used.add(match.id);
      line.duplicateOf = match.transactionId;
    }
  }
};

/**
 * Lo que está cargado en la tarjeta para este resumen y el resumen no trae
 * (un gasto cargado a mano con otra tarjeta, mal cargado, o que entra en el
 * resumen siguiente). Se llama con las líneas ya marcadas por markDuplicates.
 * No cuentan: los pagos y transferencias, los estimados (se reemplazan), los
 * fijos que reemplaza un renglón, los impuestos que el resumen guardó como un
 * solo gasto, ni la devolución de la percepción del dólar (viene en el
 * resumen siguiente).
 */
export const findNotInStatement = async (
  uid: string,
  accountId: string,
  period: string,
  lines: AnalyzedLine[],
): Promise<NotInStatement[]> => {
  const db = adminDb();
  const [insSnap, statement] = await Promise.all([
    db
      .collection(`users/${uid}/installments`)
      .where("accountId", "==", accountId)
      .where("billingMonth", "==", period)
      .get(),
    db.doc(`users/${uid}/cardStatements/${accountId}_${period}`).get(),
  ]);
  const matched = new Set(lines.map((l) => l.duplicateOf).filter((id): id is string => !!id));
  const replacedFijos = new Set(lines.map((l) => l.recurringId).filter((id): id is string => !!id));
  const chargesIds = new Set(
    [statement.data()?.chargesTransactionId, statement.data()?.chargesTransactionIdUSD].filter(
      (id): id is string => typeof id === "string" && !!id,
    ),
  );
  const missing = insSnap.docs
    .map((d) => d.data())
    .filter(
      (i) =>
        (i.kind === "expense" || i.kind === "income") &&
        !i.projected &&
        !matched.has(String(i.transactionId)) &&
        !chargesIds.has(String(i.transactionId)) &&
        !(i.recurringId && replacedFijos.has(String(i.recurringId))) &&
        // La devolución de la percepción del dólar la trae el resumen siguiente.
        !(i.kind === "income" && isDollarPerceptionRefund({ type: "tax", amount: -1, description: String(i.description ?? "") })),
    );
  if (missing.length === 0) return [];
  const txs = await db.getAll(...[...new Set(missing.map((i) => String(i.transactionId)))].map((id) => db.doc(`users/${uid}/transactions/${id}`)));
  const txById = new Map(txs.filter((t) => t.exists).map((t) => [t.id, t.data()!]));
  return missing
    .filter((i) => txById.has(String(i.transactionId)))
    .map((i) => {
      const tx = txById.get(String(i.transactionId))!;
      const bought = (tx.purchaseDate as Timestamp | undefined)?.toDate();
      const total = Number(i.totalInstallments) || 1;
      return {
        transactionId: String(i.transactionId),
        description: String(i.description || tx.description || "Sin descripción"),
        amount: round2(Number(i.amount) || 0),
        currency: ((i.currency as Currency | undefined) ?? "ARS") as Currency,
        kind: i.kind as "expense" | "income",
        date: bought ? bought.toISOString().slice(0, 10) : null,
        installment: total > 1 ? `${i.installmentNumber}/${total}` : null,
        vaquitaId: typeof tx.vaquitaId === "string" ? tx.vaquitaId : null,
      };
    })
    .sort((a, b) => (a.date ?? "").localeCompare(b.date ?? ""));
};

// === Importación ===

export const importStatement = async (uid: string, payload: ImportPayload): Promise<ImportResult> => {
  const period = payload.closingDate.slice(0, 7);

  // 1. Tarjeta existente o nueva.
  let accountId: string;
  let createdAccount = false;
  let accounts = await loadAccounts(uid);
  if ("existingId" in payload.account) {
    const acc = accounts.find((a) => a.id === (payload.account as { existingId: string }).existingId);
    if (!acc || acc.type !== "credit") throw new Error("La tarjeta elegida no existe");
    accountId = acc.id;
  } else {
    const parentId = payload.account.parentId;
    const parent = parentId ? accounts.find((a) => a.id === parentId) : null;
    accountId = await createAccountAdmin(uid, {
      name: payload.account.newName.trim(),
      type: "credit",
      closingDay: Number(payload.closingDate.slice(8, 10)),
      dueDay: Number(payload.dueDate.slice(8, 10)),
      parentId: parent && parent.type !== "credit" && parent.type !== "reserve" ? parent.id : null,
      last4: payload.last4,
    });
    createdAccount = true;
    accounts = await loadAccounts(uid);
  }
  const accountName = accounts.find((a) => a.id === accountId)!.name;

  // 2. Resumen, ciclos reales, fechas pendientes y últimos 4 (sin crear gastos).
  const chargeSum = (c: Currency) =>
    round2(
      payload.lines
        .filter((l) => l.currency === c && ["tax", "fee", "interest"].includes(l.type))
        .reduce((acc, l) => acc + l.amount, 0),
    );
  const draft: StatementDraft = {
    type: "statement",
    id: randomUUID().slice(0, 8),
    accountId,
    accountName,
    newCard: null,
    period,
    closingDate: payload.closingDate,
    dueDate: payload.dueDate,
    nextClosingDate: payload.nextClosingDate,
    nextDueDate: payload.nextDueDate,
    last4: payload.last4,
    totalARS: payload.totalARS,
    totalUSD: payload.totalUSD,
    minimumPayment: payload.minimumPayment,
    lines: payload.lines.map((l) => ({
      date: l.date,
      description: l.description,
      amount: l.amount,
      currency: l.currency,
      installment: l.installmentNumber ? `${l.installmentNumber}/${l.installmentsTotal}` : null,
      type: l.type,
    })),
    chargesARS: Math.max(0, chargeSum("ARS")),
    chargesUSD: Math.max(0, chargeSum("USD")),
    chargesCategoryId: null,
    chargesCategoryName: null,
    subscriptions: [],
    createdAt: Date.now(),
  };
  await saveStatementAdmin(uid, draft, "summary");

  // 3. Los estimados de este resumen se reemplazan por lo real (y los del
  //    siguiente se vuelven a proyectar desde este).
  const nextPeriod = addMonthsKey(period, 1);
  const removedProjected = await deleteProjected(uid, accountId, [period, nextPeriod]);

  // 4. Consumos elegidos (con la tarjeta ya actualizada).
  accounts = await loadAccounts(uid);
  const account = toServerAccount(accounts.find((a) => a.id === accountId)!);
  const categories = await loadCategories(uid);
  const catKind = new Map(categories.map((c) => [c.id, c.kind]));
  const fallback = (kind: "expense" | "income") =>
    categories.find((c) => c.kind === kind && /^otro/i.test(c.name))?.id ??
    categories.find((c) => c.kind === kind)?.id;

  // Fijos reconocidos: solo valen los de esta tarjeta (si se eligió otra, no
  // se enganchan). Lo que se aplicó a mano de esos fijos para este resumen
  // era una estimación: lo reemplaza el renglón real.
  const fijoIds = new Set(
    (await adminDb().collection(`users/${uid}/recurring`).where("accountId", "==", accountId).get()).docs.map((d) => d.id),
  );
  const fijoOf = (l: ImportLine) => (l.recurringId && fijoIds.has(l.recurringId) ? l.recurringId : null);
  removedProjected.push(
    ...(await deleteAppliedFijos(
      uid,
      accountId,
      period,
      payload.lines
        .filter((l) => l.include && !isPaymentLine(l) && fijoOf(l))
        .map((l) => ({ recurringId: fijoOf(l)!, description: l.description })),
    )),
  );

  let skipped = 0;
  const learned = new Map<string, { categoryId: string; sample: string }>();
  const subscriptions: ProjectedSubscription[] = [];
  const toLoad: LoadableLine[] = [];
  for (const line of payload.lines) {
    if (isPaymentLine(line) || !line.include) {
      if (line.duplicateOf) skipped += 1;
      continue;
    }
    toLoad.push({ ...line, recurringId: fijoOf(line) });
    if (line.categoryId && line.merchantKey) {
      learned.set(line.merchantKey, { categoryId: line.categoryId, sample: line.description });
    }
  }
  const loaded = await loadStatementLines(uid, account, period, payload.closingDate, toLoad, categories);
  const created = loaded.created;

  // 5. Suscripciones: se estiman en el resumen siguiente. Van las que se
  //    cargaron y las que ya estaban cargadas (no las que se desmarcaron).
  for (const line of payload.lines) {
    if (line.type !== "subscription" || line.amount <= 0 || line.installmentNumber) continue;
    if (!line.include && !line.duplicateOf) continue;
    // Los fijos no se estiman: el mes que viene lo pone el fijo.
    if (fijoOf(line)) continue;
    const categoryId =
      line.categoryId && catKind.get(line.categoryId) === "expense" ? line.categoryId : fallback("expense");
    if (!categoryId) continue;
    subscriptions.push({
      description: line.description,
      amount: line.amount,
      currency: line.currency,
      categoryId,
      date: line.date ?? payload.closingDate,
    });
  }
  const projectedIds = await projectSubscriptions(uid, account, accountId, nextPeriod, subscriptions);
  const projected = projectedIds.length;

  // Gastos divididos: los repartos de los estimados pasan al gasto real (o al
  // estimado nuevo), y lo que se divide siempre se divide solo.
  const newIds = [...loaded.ids, ...projectedIds];
  const relinked = await relinkProjectedSplits(uid, removedProjected, newIds);
  await applySplitRules(uid, newIds.filter((id) => !relinked.has(id)));

  // 6. Aprender: comercio → categoría.
  await saveCategoryRules(uid, learned);

  return { accountId, accountName, createdAccount, created, skipped, rulesSaved: learned.size, projected };
};

/**
 * Guarda lo aprendido de un resumen: comercio (merchantKey) → categoría. Lo
 * usan el próximo resumen (en la app o por WhatsApp) y el agente.
 */
const saveCategoryRules = async (
  uid: string,
  learned: Map<string, { categoryId: string; sample: string }>,
) => {
  const db = adminDb();
  const rulesCol = db.collection(`users/${uid}/categoryRules`);
  const entries = [...learned.entries()];
  for (let i = 0; i < entries.length; i += 400) {
    const batch = db.batch();
    for (const [key, v] of entries.slice(i, i + 400)) {
      batch.set(
        rulesCol.doc(key.replace(/\//g, " ").slice(0, 120) || "sin-nombre"),
        { categoryId: v.categoryId, sample: v.sample, count: FieldValue.increment(1), updatedAt: FieldValue.serverTimestamp() },
        { merge: true },
      );
    }
    await batch.commit();
  }
};

// === Carga de renglones de un resumen ===

export interface LoadableLine {
  date: string | null;
  description: string;
  /** Positivo = gasto; negativo = reintegro/devolución. */
  amount: number;
  currency: Currency;
  installmentNumber: number | null;
  installmentsTotal: number | null;
  type: StatementLineType;
  /** Categoría de GASTO (también para reintegros: descuentan del gasto que devuelven). */
  categoryId: string | null;
  /** Fijo al que corresponde (suscripciones), para que no se ofrezca de nuevo ese mes. */
  recurringId?: string | null;
}

/**
 * Carga los renglones de un resumen como movimientos de la tarjeta:
 * - cuota k/N: la compra completa en N cuotas, con la cuota k en este resumen
 * - el resto (compras, suscripciones, impuestos, reintegros): en este resumen
 * Los pagos no se cargan. Devuelve cuántos movimientos creó.
 */
export const loadStatementLines = async (
  uid: string,
  account: ReturnType<typeof toServerAccount>,
  period: string,
  closingDate: string,
  lines: LoadableLine[],
  categories: Array<{ id: string; name: string; kind: string }>,
): Promise<{ created: number; ids: string[] }> => {
  const catKind = new Map(categories.map((c) => [c.id, c.kind]));
  const fallback =
    categories.find((c) => c.kind === "expense" && /^otro/i.test(c.name))?.id ??
    categories.find((c) => c.kind === "expense")?.id;
  const taxCat = categories.find((c) => c.kind === "expense" && /impuest|comisi/i.test(c.name))?.id;

  let created = 0;
  const ids: string[] = [];
  for (const line of lines) {
    if (isPaymentLine(line) || line.amount === 0) continue;
    const kind = isCreditLine(line) ? "income" : "expense";
    // Reintegros: con la categoría del gasto que devuelven (de gasto), así en
    // "Por categoría" descuentan de ese gasto. Si no hay, impuestos u "Otros".
    const categoryId =
      line.categoryId && catKind.get(line.categoryId) === "expense"
        ? line.categoryId
        : ["tax", "fee", "interest"].includes(line.type)
          ? (taxCat ?? fallback)
          : fallback;
    if (!categoryId) continue;
    const amount = Math.abs(line.amount);
    const purchaseDate = dateFromYMD(line.date ?? closingDate);
    const k = line.installmentNumber;
    const n = line.installmentsTotal;
    const base = {
      ownerUid: uid,
      account,
      accountId: account.id,
      categoryId,
      description: line.description,
      purchaseDate,
      currency: line.currency,
      ...(line.recurringId ? { recurringId: line.recurringId } : {}),
    };

    if (kind === "expense" && k && n && n > 1) {
      // Compra completa en N cuotas: la cuota k cae en este resumen.
      ids.push(
        await createTransactionAdmin({
          ...base,
          totalAmount: round2(amount * n),
          kind: "expense",
          installments: n,
          forceFirstBillingMonth: addMonthsKey(period, -(k - 1)),
        }),
      );
    } else {
      // Gastos y reintegros quedan en el resumen que se está importando,
      // salvo la devolución de la percepción del dólar: es del anterior.
      const month = isDollarPerceptionRefund(line) ? addMonthsKey(period, -1) : period;
      ids.push(
        await createTransactionAdmin({ ...base, totalAmount: amount, kind, installments: 1, forceFirstBillingMonth: month }),
      );
    }
    created += 1;
  }
  return { created, ids };
};

// === Suscripciones estimadas ===

export interface ProjectedSubscription {
  description: string;
  amount: number;
  currency: Currency;
  categoryId: string;
  /** YYYY-MM-DD del débito en el resumen importado. */
  date: string;
}

/**
 * Borra los gastos estimados de una tarjeta en esos resúmenes (por mes de
 * cierre). Devuelve los borrados con sus repartos (para pasarlos al gasto real).
 */
export const deleteProjected = async (uid: string, accountId: string, periods: string[]): Promise<RemovedProjected[]> => {
  const db = adminDb();
  const removed: RemovedProjected[] = [];
  const txs = await db
    .collection(`users/${uid}/transactions`)
    .where("accountId", "==", accountId)
    .where("projected", "==", true)
    .get();
  for (const tx of txs.docs) {
    if (!periods.includes(String(tx.data().firstBillingMonth))) continue;
    const t = tx.data();
    removed.push({
      txId: tx.id,
      description: String(t.description ?? ""),
      currency: String(t.currency ?? "ARS"),
      firstBillingMonth: String(t.firstBillingMonth ?? ""),
      amount: Number(t.totalAmount ?? 0),
      splitIds: await activeSplitIdsForTx(uid, tx.id),
    });
    const ins = await db.collection(`users/${uid}/installments`).where("transactionId", "==", tx.id).get();
    const batch = db.batch();
    ins.docs.forEach((d) => batch.delete(d.ref));
    batch.delete(tx.ref);
    await batch.commit();
  }
  return removed;
};

/** Crea las suscripciones como gastos estimados en el resumen `period`. Devuelve los ids. */
export const projectSubscriptions = async (
  uid: string,
  account: ReturnType<typeof toServerAccount>,
  accountId: string,
  period: string,
  subs: ProjectedSubscription[],
): Promise<string[]> => {
  const ids: string[] = [];
  for (const sub of subs) {
    // Mismo día, un mes después (si el mes es más corto, el último día).
    const [y, m, d] = sub.date.split("-").map(Number);
    const ny = m === 12 ? y + 1 : y;
    const nm = m === 12 ? 1 : m + 1;
    const lastDay = new Date(Date.UTC(ny, nm, 0)).getUTCDate();
    const next = `${ny}-${String(nm).padStart(2, "0")}-${String(Math.min(d, lastDay)).padStart(2, "0")}`;
    ids.push(
      await createTransactionAdmin({
        ownerUid: uid,
        account,
        accountId,
        categoryId: sub.categoryId,
        description: sub.description,
        totalAmount: sub.amount,
        purchaseDate: dateFromYMD(next),
        kind: "expense",
        installments: 1,
        currency: sub.currency,
        forceFirstBillingMonth: period,
        projected: true,
      }),
    );
  }
  return ids;
};

/** Un fijo de Firestore, con lo necesario para reconocerlo en un resumen. */
export const fijoInfo = (id: string, data: FirebaseFirestore.DocumentData): FijoMatchInfo => ({
  id,
  name: String(data.name ?? ""),
  accountId: String(data.accountId ?? ""),
  kind: String(data.kind ?? "expense"),
  active: data.active !== false,
  matchKey: typeof data.matchKey === "string" && data.matchKey ? data.matchKey : null,
});

/**
 * Borra lo que se cargó de un fijo para este resumen al aplicar los fijos del
 * mes (era una estimación: el renglón real del resumen lo reemplaza, aunque el
 * monto haya cambiado). `description` es la del renglón, para pasarle al real
 * el reparto si el gasto estaba dividido.
 */
export const deleteAppliedFijos = async (
  uid: string,
  accountId: string,
  period: string,
  targets: Array<{ recurringId: string; description: string }>,
): Promise<RemovedProjected[]> => {
  if (targets.length === 0) return [];
  const db = adminDb();
  const lineFor = new Map(targets.map((t) => [t.recurringId, t.description]));
  const ins = await db
    .collection(`users/${uid}/installments`)
    .where("accountId", "==", accountId)
    .where("billingMonth", "==", period)
    .get();
  const txIds = new Map<string, string>();
  for (const d of ins.docs) {
    const r = d.data().recurringId as string | undefined;
    if (r && lineFor.has(r)) txIds.set(String(d.data().transactionId), r);
  }
  const removed: RemovedProjected[] = [];
  for (const [txId, recurringId] of txIds) {
    const ref = db.doc(`users/${uid}/transactions/${txId}`);
    const tx = await ref.get();
    const t = tx.data();
    if (!t || t.projected || (t.installments ?? 1) > 1) continue;
    removed.push({
      txId,
      description: lineFor.get(recurringId)!,
      currency: String(t.currency ?? "ARS"),
      firstBillingMonth: period,
      amount: Number(t.totalAmount ?? 0),
      splitIds: await activeSplitIdsForTx(uid, txId),
    });
    const its = await db.collection(`users/${uid}/installments`).where("transactionId", "==", txId).get();
    const batch = db.batch();
    its.docs.forEach((d) => batch.delete(d.ref));
    batch.delete(ref);
    await batch.commit();
  }
  return removed;
};

// === Resumen leído por WhatsApp: carga del detalle ===

const CHARGE_LINE_TYPES = new Set<StatementLineType>(["tax", "fee", "interest"]);

export interface DraftLinesResult {
  created: number;
  /** Renglones que ya estaban cargados y no se repitieron. */
  duplicates: number;
  /** Comercios cuya categoría quedó aprendida para la próxima. */
  rulesSaved: number;
  /** Lo cargado en la tarjeta para este resumen que el resumen no trae. */
  notInStatement: NotInStatement[];
}

/** Los renglones de un resumen leído por WhatsApp, como los del análisis de la web. */
const draftAnalyzedLines = (draft: StatementDraft): AnalyzedLine[] =>
  draft.lines.map((l, index): AnalyzedLine => {
    const m = l.installment?.match(/(\d+)\s*\/\s*(\d+)/);
    const k = m ? Number(m[1]) : null;
    const n = m ? Number(m[2]) : null;
    const hasInstallments = Boolean(k && n && n > 1 && k >= 1 && k <= n);
    return {
      index,
      date: l.date && isYMD(l.date) ? l.date : null,
      description: l.description,
      amount: round2(l.amount),
      currency: l.currency,
      installmentNumber: hasInstallments ? k : null,
      installmentsTotal: hasInstallments ? n : null,
      type: hasInstallments && l.type === "purchase" ? "installment" : l.type,
      merchantKey: normalizeMerchant(l.description),
      suggestedCategoryId: null,
      categorySource: null,
      duplicateOf: null,
    };
  });

/**
 * Lo cargado en la tarjeta para un resumen leído por WhatsApp que el resumen
 * no trae (para "Solo resumen": no carga nada, solo avisa).
 */
export const notInDraftStatement = async (
  uid: string,
  draft: StatementDraft,
  accountId: string,
): Promise<NotInStatement[]> => {
  const analyzed = draftAnalyzedLines(draft);
  await markDuplicates(uid, accountId, draft.period, analyzed);
  return findNotInStatement(uid, accountId, draft.period, analyzed);
};

/**
 * Carga el detalle de un resumen confirmado por WhatsApp ("Guardar todo"):
 * consumos, cuotas, suscripciones, impuestos/cargos y reintegros, renglón por
 * renglón y sin repetir lo que ya estaba cargado. Se llama después de
 * saveStatementAdmin (con la tarjeta y sus fechas ya actualizadas).
 */
export const loadStatementDraftLines = async (
  uid: string,
  draft: StatementDraft,
  accountId: string,
  /** Los impuestos/cargos ya estaban cargados como un solo gasto (resumen guardado antes). */
  skipCharges: boolean,
): Promise<DraftLinesResult> => {
  const db = adminDb();
  const [accounts, categories, rules, recurringSnap] = await Promise.all([
    loadAccounts(uid),
    loadCategories(uid),
    loadCategoryRules(uid),
    db.collection(`users/${uid}/recurring`).where("accountId", "==", accountId).get(),
  ]);
  const card = accounts.find((a) => a.id === accountId);
  if (!card) return { created: 0, duplicates: 0, rulesSaved: 0, notInStatement: [] };
  const period = draft.period;

  const analyzed = draftAnalyzedLines(draft);

  // Cada suscripción, con su fijo (por cómo figura en el resumen o por el nombre).
  const fijos = recurringSnap.docs.map((d) => fijoInfo(d.id, d.data()));
  const fijoOf = new Map<number, string>();
  for (const l of analyzed) {
    if (l.type !== "subscription" || l.amount <= 0 || l.installmentNumber) continue;
    const f = fijoForLine(fijos, accountId, l.description);
    if (f) fijoOf.set(l.index, f.id);
  }

  // Si un resumen anterior se importó desde la web, las suscripciones de este
  // quedaron estimadas: se reemplazan por lo real. Lo mismo con los fijos que
  // se aplicaron a mano para este resumen (la prepaga que aumenta cada mes).
  const removedProjected = [
    ...(await deleteProjected(uid, accountId, [period])),
    ...(await deleteAppliedFijos(
      uid,
      accountId,
      period,
      [...fijoOf.entries()].map(([index, recurringId]) => ({ recurringId, description: analyzed[index].description })),
    )),
  ];
  await markDuplicates(uid, accountId, period, analyzed);
  // Antes de cargar los renglones (si no, lo recién cargado no cuenta).
  const notInStatement = await findNotInStatement(uid, accountId, period, analyzed);

  const catKind = new Map(categories.map((c) => [c.id, c.kind]));
  const ruleByKey = new Map(rules.map((r) => [r.key, r.categoryId]));

  const toLoad: LoadableLine[] = [];
  // Igual que al importar desde la app: lo que se carga con categoría se
  // aprende por comercio (no los impuestos/cargos del banco, que van todos a
  // la misma categoría).
  const learned = new Map<string, { categoryId: string; sample: string }>();
  for (const l of analyzed) {
    if (isPaymentLine(l) || l.duplicateOf) continue;
    const isCharge = CHARGE_LINE_TYPES.has(l.type);
    if (isCharge && skipCharges) continue;
    const chosen = draft.lines[l.index].categoryId;
    const ruled = ruleByKey.get(l.merchantKey);
    const categoryId =
      (chosen && catKind.get(chosen) === "expense" ? chosen : null) ??
      (ruled && catKind.get(ruled) === "expense" ? ruled : null) ??
      (isCharge ? draft.chargesCategoryId : null);
    if (categoryId && !isCharge && l.merchantKey) {
      learned.set(l.merchantKey, { categoryId, sample: l.description });
    }
    toLoad.push({
      ...l,
      categoryId,
      recurringId: fijoOf.get(l.index) ?? null,
    });
  }

  const loaded = await loadStatementLines(uid, toServerAccount(card), period, draft.closingDate, toLoad, categories);
  const relinked = await relinkProjectedSplits(uid, removedProjected, loaded.ids);
  await applySplitRules(uid, loaded.ids.filter((id) => !relinked.has(id)));
  await saveCategoryRules(uid, learned);
  return {
    created: loaded.created,
    duplicates: analyzed.filter((l) => l.duplicateOf).length,
    rulesSaved: learned.size,
    notInStatement,
  };
};
