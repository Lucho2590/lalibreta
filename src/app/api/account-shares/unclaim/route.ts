import { authedPost } from "@/lib/server/route";
import { PeopleError } from "@/lib/server/connections";
import { releaseClaim } from "@/lib/server/expense-claims";

export const runtime = "nodejs";

/** Soltar un gasto que había tomado de una cuenta compartida. */
export const POST = authedPost<{ splitId?: string }>(async (user, body) => {
  if (!body.splitId) throw new PeopleError("Falta splitId");
  await releaseClaim(user.uid, body.splitId);
});
