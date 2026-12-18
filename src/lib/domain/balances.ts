import type { Account, AccountType, Currency, Installment } from "./types";
import { CURRENCIES, accountCurrencies, currencyOf, zeroMoney } from "./types";

/**
 * Saldos por cuenta y por moneda (funciones puras: las usan la web y el agente).
 *
 * - Cuentas (no tarjeta): saldo inicial + ingresos − gastos ± transferencias,
 *   cambios de moneda y pagos de tarjeta, contando solo lo que ya pasó.
 * - Tarjetas: lo que se debe = gastos de los resúmenes hasta el mes actual −
 *   pagos registrados.
 */

export type Money = Record<Currency, number>;

export const emptyMoney = (): Money => zeroMoney();

const round2 = (n: number) => Math.round(n * 100) / 100;

type AccountLike = Pick<Account, "id" | "type" | "currencies" | "openingBalances" | "savings"> & {
  type: AccountType;
  /** Cuándo se agregó (Timestamp del SDK o Date): lo anterior de una tarjeta se da por pagado. */
  createdAt?: { toDate(): Date } | Date | null;
};

const createdDate = (a: AccountLike): Date | null =>
  !a.createdAt ? null : a.createdAt instanceof Date ? a.createdAt : a.createdAt.toDate();

type InstallmentLike = Pick<
  Installment,
  "accountId" | "amount" | "kind" | "billingMonth" | "paymentMonth" | "transferRole" | "currency"
> & { billingDate: { toDate(): Date } };

export interface AccountBalance {
  accountId: string;
  /** Cuentas: saldo disponible. Tarjetas: lo que se debe (positivo = deuda). */
  amounts: Money;
  isCard: boolean;
}

// Los movimientos se comparan por DÍA en hora argentina: uno de hoy cuenta
// todo el día (se guardan a las 12:00 AR).
const arDay = new Intl.DateTimeFormat("en-CA", {
  timeZone: "America/Argentina/Buenos_Aires",
  year: "numeric",
  month: "2-digit",
  day: "2-digit",
});
const ymdAR = (d: Date) => arDay.format(d);

export const computeAccountBalances = (
  accounts: AccountLike[],
  installments: InstallmentLike[],
  now: Date = new Date(),
): Map<string, AccountBalance> => {
  const today = ymdAR(now);
  const currentMonth = today.slice(0, 7);
  const happened = (ins: InstallmentLike) => ymdAR(ins.billingDate.toDate()) <= today;
  const result = new Map<string, AccountBalance>();
  // Tarjetas: lo que vencía antes de agregarla a la app (ej. cuotas viejas de una
  // compra importada en cuotas) se da por pagado.
  const cardFloor = new Map<string, string>();
  for (const a of accounts) {
    const d = a.type === "credit" ? createdDate(a) : null;
    if (d) cardFloor.set(a.id, ymdAR(d).slice(0, 7));
  }
  for (const a of accounts) {
    const amounts = emptyMoney();
    if (a.type !== "credit") {
      for (const c of CURRENCIES) amounts[c] += a.openingBalances?.[c] ?? 0;
    }
    result.set(a.id, { accountId: a.id, amounts, isCard: a.type === "credit" });
  }

  for (const ins of installments) {
    const bal = result.get(ins.accountId);
    if (!bal) continue;
    const cur = currencyOf(ins);

    if (bal.isCard) {
      const floor = cardFloor.get(ins.accountId);
      if (floor && (ins.paymentMonth ?? ins.billingMonth) < floor && ins.kind !== "transfer") continue;
      // Deuda: gastos de resúmenes ya cerrados o en curso; los pagos la bajan.
      if (ins.kind === "expense" && ins.billingMonth <= currentMonth) bal.amounts[cur] += ins.amount;
      else if (ins.kind === "income" && ins.billingMonth <= currentMonth) bal.amounts[cur] -= ins.amount;
      else if (ins.kind === "transfer" && happened(ins)) {
        // Pago (entra a la tarjeta) baja la deuda; si sale plata de la tarjeta, sube.
        bal.amounts[cur] += ins.transferRole === "destination" ? -ins.amount : ins.amount;
      }
      continue;
    }

    // Cuentas: solo movimientos con fecha hasta hoy.
    if (!happened(ins)) continue;
    if (ins.kind === "income") bal.amounts[cur] += ins.amount;
    else if (ins.kind === "expense") bal.amounts[cur] -= ins.amount;
    else if (ins.kind === "transfer") {
      bal.amounts[cur] += ins.transferRole === "destination" ? ins.amount : -ins.amount;
    }
  }

  for (const b of result.values()) {
    for (const c of CURRENCIES) b.amounts[c] = round2(b.amounts[c]);
  }
  return result;
};

/** Cobacha de ahorro: se ve, pero no es plata para usar. */
export const isSavings = (a: Pick<AccountLike, "type" | "savings">) => a.type === "reserve" && a.savings === true;

/** Total de las cuentas (sin tarjetas ni cobachas de ahorro) por moneda. */
export const totalAvailable = (
  accounts: AccountLike[],
  balances: Map<string, AccountBalance>,
): Money => sumBalances(accounts.filter((a) => a.type !== "credit" && !isSavings(a)), balances);

/** Total de las cobachas de ahorro por moneda. */
export const totalSaved = (
  accounts: AccountLike[],
  balances: Map<string, AccountBalance>,
): Money => sumBalances(accounts.filter(isSavings), balances);

const sumBalances = (
  accounts: AccountLike[],
  balances: Map<string, AccountBalance>,
): Money => {
  const total = emptyMoney();
  for (const a of accounts) {
    const b = balances.get(a.id);
    if (!b) continue;
    for (const c of CURRENCIES) total[c] += b.amounts[c];
  }
  for (const c of CURRENCIES) total[c] = round2(total[c]);
  return total;
};

/** Monedas que conviene mostrar de una cuenta: las suyas + cualquiera con saldo. */
export const visibleCurrencies = (a: AccountLike, b?: AccountBalance): Currency[] =>
  CURRENCIES.filter(
    (c) => (a.type !== "credit" && accountCurrencies(a).includes(c)) || (b && Math.abs(b.amounts[c]) >= 0.01),
  );
