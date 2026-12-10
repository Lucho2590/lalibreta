import "server-only";

import { FieldValue, Timestamp } from "firebase-admin/firestore";
import { adminDb } from "./firebase-admin";
import { notify } from "./notifications";
import { PeopleError, ensureConnectedByShare, loadProfile } from "./connections";
import { ShareAccessError, loadShareForGrantee, myTransactionIds, visibilityOf } from "./shared-movements";
import {
  checkCategory,
  loadOwnerExpense,
  participantTxId,
  removeParticipantBooks,
  splitShareText,
  writeParticipantBooks,
} from "./splits";
import { computeShares, profileName, userRef, type Split, type SplitParticipant } from "@/lib/domain/people";
import { claimLabel } from "@/lib/domain/shared-movements";

/**
 * Tomar gastos de una cuenta compartida. Si el dueño me deja ver todos los
 * gastos de su tarjeta, yo marco cuáles son míos ("es mío", 100 %) o
 * compartidos ("a medias", 50 %, u otro %). Queda como un gasto repartido
 * (splits/{id}) del dueño con mi parte ya aceptada, y sumada a mis gastos:
 * cuenta como plata que le debo, cuota por cuota como la paga la tarjeta.
 * Al dueño le avisamos y lo puede cancelar como cualquier reparto; yo lo
 * puedo soltar o cambiar el %.
 */

const splits = () => adminDb().collection("splits");

/** Mi categoría para ese gasto: la que elegí, o la del dueño si tengo una con el mismo nombre. */
const pickCategory = async (granteeUid: string, ownerUid: string, ownerCategoryId: string, wanted?: string | null) => {
  if (wanted) {
    await checkCategory(granteeUid, wanted);
    return wanted;
  }
  const db = adminDb();
  const [ownerCat, mine] = await Promise.all([
    db.doc(`users/${ownerUid}/categories/${ownerCategoryId}`).get(),
    db.collection(`users/${granteeUid}/categories`).where("kind", "==", "expense").get(),
  ]);
  const name = String(ownerCat.data()?.name ?? "").trim().toLowerCase();
  const byName = mine.docs.find((d) => String(d.data().name ?? "").trim().toLowerCase() === name);
  const fallback =
    byName ?? mine.docs.find((d) => /^otros?$/i.test(String(d.data().name ?? "").trim())) ?? mine.docs[0];
  if (!fallback) throw new PeopleError("Creá una categoría de gastos para sumarlo a tus gastos");
  return fallback.id;
};

const loadShare = async (shareId: string, granteeUid: string) => {
  try {
    return await loadShareForGrantee(shareId, granteeUid);
  } catch (err) {
    if (err instanceof ShareAccessError) throw new PeopleError(err.message, 403);
    throw err;
  }
};

export interface ClaimInput {
  shareId: string;
  /** Id de la cuota (lo que lista /api/account-shares/movements). */
  movementId: string;
  /** Mi parte, en % (100 = es mío, 50 = a medias). */
  percent: number;
  categoryId?: string | null;
}

export const claimSharedExpense = async (
  granteeUid: string,
  input: ClaimInput,
): Promise<{ splitId: string; amount: number; updated: boolean }> => {
  const percent = Math.round(Number(input.percent) * 100) / 100;
  if (!(percent > 0 && percent <= 100)) throw new PeopleError("La parte tiene que ser entre 1 y 100 %");

  const share = await loadShare(input.shareId, granteeUid);
  const ownerUid = share.ownerUid;
  const db = adminDb();
  const insSnap = await db.doc(`users/${ownerUid}/installments/${input.movementId}`).get();
  const ins = insSnap.data();
  if (!ins || ins.accountId !== share.accountId) throw new PeopleError("Ese gasto no está en la cuenta compartida", 404);
  if (ins.kind !== "expense") throw new PeopleError("Solo se pueden tomar gastos");
  if (ins.vaquitaId) throw new PeopleError("Es un gasto de una vaquita: se reparte desde la vaquita");
  if (ins.splitId || ins.p2pTransferId) throw new PeopleError("Ese gasto no se puede tomar");
  const txId = String(ins.transactionId);

  // Si el dueño solo me deja ver lo mío, solo puedo tomar lo que cargué yo.
  if (visibilityOf(share) !== "all") {
    const mine = await myTransactionIds(share, granteeUid);
    if (!mine.has(txId)) throw new PeopleError("Ese gasto no está en la cuenta compartida", 404);
  }

  const [tx, active] = await Promise.all([
    loadOwnerExpense(ownerUid, txId),
    splits().where("ownerTxId", "==", txId).get(),
  ]);
  if (!(tx.totalAmount > 0)) throw new PeopleError("El gasto no tiene monto");
  const existing = active.docs
    .map((d) => ({ id: d.id, ...d.data() }) as Split)
    .find((s) => s.ownerUid === ownerUid && s.status === "active");
  const { amounts, error } = computeShares(tx.totalAmount, [{ shareType: "percent", value: percent }]);
  if (error) throw new PeopleError(error);
  const amount = amounts[0];

  const ownerName = share.ownerDisplayName || share.ownerEmail?.split("@")[0] || "el dueño";
  if (existing && existing.claimedByUid !== granteeUid) {
    const me = existing.participants.find((p) => p.uid === granteeUid);
    if (me?.status === "pending") {
      throw new PeopleError(`${ownerName} ya te asignó parte de este gasto: aceptalo desde Cuentas con gente.`);
    }
    if (me?.status === "accepted") throw new PeopleError("Ya tenés tu parte de este gasto.");
    throw new PeopleError(`${ownerName} ya repartió este gasto con otra persona.`);
  }

  await ensureConnectedByShare(ownerUid, granteeUid);
  const [granteeProfile, ownerProfile] = await Promise.all([loadProfile(granteeUid), loadProfile(ownerUid)]);
  const granteeName = profileName(granteeProfile);

  // Ya lo había tomado: cambio el %.
  if (existing) {
    const prev = existing.participants.find((p) => p.uid === granteeUid);
    if (!prev) throw new PeopleError("Ese gasto no se puede tomar");
    const categoryId = input.categoryId
      ? await pickCategory(granteeUid, ownerUid, String(ins.categoryId), input.categoryId)
      : (prev.categoryId ?? (await pickCategory(granteeUid, ownerUid, String(ins.categoryId))));
    if (Math.abs(prev.amount - amount) < 0.01 && prev.categoryId === categoryId) {
      return { splitId: existing.id, amount, updated: false };
    }
    const updatedMe: SplitParticipant = {
      ...prev,
      shareType: "percent",
      percent,
      amount,
      addToBooks: true,
      categoryId,
      participantTxId: participantTxId(existing.id),
    };
    const updated: Split = { ...existing, participants: [updatedMe] };
    await removeParticipantBooks(granteeUid, existing.id);
    const batch = db.batch();
    batch.update(splits().doc(existing.id), { participants: [updatedMe], updatedAt: FieldValue.serverTimestamp() });
    await writeParticipantBooks(batch, granteeUid, updated, updatedMe, categoryId);
    await batch.commit();
    if (Math.abs(prev.amount - amount) >= 0.01) {
      await notify(ownerUid, {
        kind: "split-response",
        title: `${granteeName} cambió su parte de ${existing.description}`,
        body: `Ahora: ${claimLabel(percent)}. Te debe ${splitShareText(updated, amount)}.`,
        url: `/compartidas/gasto/${existing.id}`,
        dedupeKey: `claim-change-${existing.id}-${amount}`,
      });
    }
    return { splitId: existing.id, amount, updated: true };
  }

  const categoryId = await pickCategory(granteeUid, ownerUid, String(ins.categoryId), input.categoryId);
  const ref = splits().doc();
  const participant: SplitParticipant = {
    ref: userRef(granteeUid),
    uid: granteeUid,
    contactId: null,
    name: granteeName,
    email: granteeProfile.email || null,
    shareType: "percent",
    percent,
    amount,
    // Lo armó él mismo: no tiene nada que aceptar.
    status: "accepted",
    respondedAt: Timestamp.now(),
    rejectReason: null,
    addToBooks: true,
    categoryId,
    participantTxId: participantTxId(ref.id),
  };
  const split: Omit<Split, "id"> = {
    ownerUid,
    ownerName: profileName(ownerProfile),
    ownerEmail: ownerProfile.email || null,
    ownerTxId: txId,
    ownerAccountName: tx.accountName ?? share.accountName,
    description: tx.description || "Gasto",
    date: tx.date,
    currency: tx.currency,
    totalAmount: tx.totalAmount,
    installments: tx.installments,
    schedule: tx.schedule,
    // Se lo paga como lo paga la tarjeta: cuota por cuota.
    mode: tx.schedule.length > 1 ? "installments" : "lump",
    participants: [participant],
    uids: [ownerUid, granteeUid],
    status: "active",
    ruleId: null,
    claimedByUid: granteeUid,
  };
  const batch = db.batch();
  batch.set(ref, { ...split, createdAt: FieldValue.serverTimestamp(), updatedAt: FieldValue.serverTimestamp() });
  const created: Split = { id: ref.id, ...split };
  await writeParticipantBooks(batch, granteeUid, created, participant, categoryId);
  await batch.commit();

  const what = claimLabel(percent);
  await notify(ownerUid, {
    kind: "split-response",
    title: `${granteeName} tomó un gasto de tu ${share.accountName}`,
    body: `${created.description}: ${what}. Te debe ${splitShareText(created, amount)}. Si no es así, entrá y cancelalo.`,
    url: `/compartidas/gasto/${ref.id}`,
    whatsappText: `🙋 *${granteeName}* tomó *${created.description}* de tu ${share.accountName} (${what}): te debe *${splitShareText(created, amount)}*.`,
    dedupeKey: `claim-${ref.id}`,
  });
  return { splitId: ref.id, amount, updated: false };
};

/** Quien tomó el gasto lo suelta: el reparto se cancela y sale de sus gastos. */
export const releaseClaim = async (granteeUid: string, splitId: string): Promise<void> => {
  const ref = splits().doc(splitId);
  const snap = await ref.get();
  if (!snap.exists) return;
  const split = { id: snap.id, ...snap.data() } as Split;
  if (split.claimedByUid !== granteeUid) {
    throw new PeopleError("Ese reparto lo armó el dueño: para salir, rechazalo o pedile que lo cancele.", 403);
  }
  if (split.status !== "active") return;
  await ref.update({ status: "cancelled", updatedAt: FieldValue.serverTimestamp() });
  const me = split.participants.find((p) => p.uid === granteeUid);
  if (me?.participantTxId) await removeParticipantBooks(granteeUid, split.id);
  await notify(split.ownerUid, {
    kind: "split-cancelled",
    title: `${me?.name ?? "Alguien"} soltó ${split.description}`,
    body: "Ya no lo toma como suyo: el gasto vuelve a ser todo tuyo.",
    url: `/compartidas/gasto/${split.id}`,
    dedupeKey: `claim-release-${split.id}`,
  });
};

/** El reparto que armé al tomar ese gasto (por el id de la cuota), si lo tomé. */
export const claimedSplitFor = async (granteeUid: string, shareId: string, movementId: string): Promise<string | null> => {
  const share = await loadShare(shareId, granteeUid);
  const ins = (await adminDb().doc(`users/${share.ownerUid}/installments/${movementId}`).get()).data();
  if (!ins || ins.accountId !== share.accountId) return null;
  const snap = await splits().where("ownerTxId", "==", String(ins.transactionId)).get();
  const hit = snap.docs.find(
    (d) => d.data().ownerUid === share.ownerUid && d.data().status === "active" && d.data().claimedByUid === granteeUid,
  );
  return hit?.id ?? null;
};
