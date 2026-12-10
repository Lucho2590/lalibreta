import type { Currency, ShareVisibility, TransactionKind } from "./types";

/** Lo que tomé de un gasto de la cuenta compartida (splits/{splitId}, armado por mí). */
export interface SharedMovementClaim {
  splitId: string;
  /** Mi parte (%) del gasto. */
  percent: number;
  /** Mi parte de ESTA cuota. */
  amount: number;
}

/** Lo que ve el invitado de una cuenta compartida (GET /api/account-shares/movements). */
export interface SharedMovement {
  id: string;
  date: string;
  description: string;
  amount: number;
  currency: Currency;
  kind: TransactionKind;
  /** "3/6" si es una cuota. */
  installment: string | null;
  categoryName: string | null;
  createdByName: string | null;
  /** Lo cargó el que está mirando. */
  mine: boolean;
  /** Reintegro / saldo a favor de la tarjeta. */
  credit: boolean;
  /** Lo tomé como mío o compartido. */
  claim: SharedMovementClaim | null;
  /**
   * Por qué no se puede tomar (ya lo repartió el dueño, es de una vaquita…);
   * null si se puede.
   */
  notClaimable: string | null;
}

export interface SharedMovementsResponse {
  shareId: string;
  accountName: string;
  accountType: string;
  ownerName: string;
  visibility: ShareVisibility;
  month: string;
  items: SharedMovement[];
  /** Neto de lo que cargó el que mira (gastos − reintegros). */
  mineTotal: Record<Currency, number>;
  /** Mi parte de lo que tomé este mes (lo que le debo al dueño por esta cuenta). */
  claimedTotal: Record<Currency, number>;
  /** Total del mes de la cuenta (solo si puede ver todo). */
  accountTotal: Record<Currency, number> | null;
  dueDate: string | null;
}

/** "es tuyo" / "a medias" / "30 %". */
export const claimLabel = (percent: number, who: "suyo" | "tuyo" = "suyo") =>
  percent >= 100 ? `es ${who}` : percent === 50 ? "a medias" : `${percent} %`;
