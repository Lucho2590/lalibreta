import { authedPost } from "@/lib/server/route";
import { PeopleError } from "@/lib/server/connections";
import { claimSharedExpense } from "@/lib/server/expense-claims";

export const runtime = "nodejs";

/** Tomar un gasto de una cuenta que me comparten: es mío (100 %) o compartido (otro %). */
export const POST = authedPost<{ shareId?: string; movementId?: string; percent?: number; categoryId?: string | null }>(
  async (user, body) => {
    if (!body.shareId || !body.movementId) throw new PeopleError("Faltan datos");
    if (typeof body.percent !== "number") throw new PeopleError("Falta tu parte");
    return claimSharedExpense(user.uid, {
      shareId: body.shareId,
      movementId: body.movementId,
      percent: body.percent,
      categoryId: body.categoryId ?? null,
    });
  },
);
