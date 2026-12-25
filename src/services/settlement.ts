import { and, eq, isNull, ne, or, sql } from "drizzle-orm";
import { db as defaultDb, type Database } from "@/db";
import {
  expenses,
  rsvps,
  settlements,
  sessions,
  type Player,
  type Settlement,
} from "@/db/schema";
import { ServiceError } from "./errors";

export interface BillableRsvpInput {
  rsvpId: string;
  playerId: string;
  guestName?: string | null;
}

export interface ExpenseInput {
  paidByPlayerId: string;
  amountOre: number;
}

export interface CalculatedRsvpShare {
  rsvpId: string;
  playerId: string;
  guestName: string | null;
  shareOre: number;
}

export interface CalculatedTransfer {
  fromPlayerId: string;
  toPlayerId: string;
  amountOre: number;
}

export interface SettlementCalculation {
  totalOre: number;
  unitOre: 100 | 1;
  sharesByRsvp: CalculatedRsvpShare[];
  sharesByPlayer: Record<string, number>;
  paidByPlayer: Record<string, number>;
  netBalances: Record<string, number>;
  transfers: CalculatedTransfer[];
}

export interface SettleSessionResult extends SettlementCalculation {
  sessionId: string;
  shortCode: string;
  settlements: Settlement[];
}

function compareStrings(a: string, b: string): number {
  if (a < b) return -1;
  if (a > b) return 1;
  return 0;
}

export function calculateSettlement(input: {
  billableRsvps: BillableRsvpInput[];
  expenses: ExpenseInput[];
}): SettlementCalculation {
  let totalOre = 0;
  for (const exp of input.expenses) {
    if (!Number.isSafeInteger(exp.amountOre) || exp.amountOre <= 0) {
      throw new ServiceError(
        "INVALID_EXPENSE_AMOUNT",
        400,
        "Expense amount must be a positive integer in öre",
      );
    }
    totalOre += exp.amountOre;
    if (!Number.isSafeInteger(totalOre)) {
      throw new ServiceError(
        "AMOUNT_OVERFLOW",
        400,
        "Total expense amount exceeds safe integer range",
      );
    }
  }

  const unitOre: 100 | 1 = totalOre % 100 === 0 ? 100 : 1;

  if (input.billableRsvps.length === 0) {
    if (totalOre > 0) {
      throw new ServiceError(
        "NO_BILLABLE_PLAYERS",
        400,
        "Cannot settle expenses with zero billable RSVPs",
      );
    }
    return {
      totalOre: 0,
      unitOre,
      sharesByRsvp: [],
      sharesByPlayer: {},
      paidByPlayer: {},
      netBalances: {},
      transfers: [],
    };
  }

  const sortedRsvps = [...input.billableRsvps].sort((a, b) =>
    compareStrings(a.rsvpId, b.rsvpId),
  );

  const count = sortedRsvps.length;
  const totalUnits = totalOre / unitOre; // Exact integer because unitOre divides totalOre.
  const baseUnits = Math.floor(totalUnits / count);
  const remainderUnits = totalUnits - baseUnits * count;

  const sharesByRsvp: CalculatedRsvpShare[] = sortedRsvps.map((rsvp, index) => {
    const units = baseUnits + (index < remainderUnits ? 1 : 0);
    return {
      rsvpId: rsvp.rsvpId,
      playerId: rsvp.playerId,
      guestName: rsvp.guestName ?? null,
      shareOre: units * unitOre,
    };
  });

  // Aggregate +1 guest shares onto their host playerId.
  const sharesByPlayer: Record<string, number> = {};
  for (const share of sharesByRsvp) {
    sharesByPlayer[share.playerId] =
      (sharesByPlayer[share.playerId] ?? 0) + share.shareOre;
  }

  const paidByPlayer: Record<string, number> = {};
  for (const exp of input.expenses) {
    paidByPlayer[exp.paidByPlayerId] =
      (paidByPlayer[exp.paidByPlayerId] ?? 0) + exp.amountOre;
  }

  const allPlayerIds = new Set<string>([
    ...Object.keys(sharesByPlayer),
    ...Object.keys(paidByPlayer),
  ]);

  const netBalances: Record<string, number> = {};
  let balanceSum = 0;

  for (const playerId of [...allPlayerIds].sort(compareStrings)) {
    const net = (paidByPlayer[playerId] ?? 0) - (sharesByPlayer[playerId] ?? 0);
    netBalances[playerId] = net;
    balanceSum += net;
  }

  if (balanceSum !== 0) {
    throw new Error(
      `Settlement invariant violated: sum(netBalances) = ${balanceSum} (expected 0)`,
    );
  }

  const creditors = Object.entries(netBalances)
    .filter(([, bal]) => bal > 0)
    .map(([playerId, amount]) => ({ playerId, amount }))
    .sort(
      (a, b) => b.amount - a.amount || compareStrings(a.playerId, b.playerId),
    );

  const debtors = Object.entries(netBalances)
    .filter(([, bal]) => bal < 0)
    .map(([playerId, bal]) => ({ playerId, amount: -bal }))
    .sort(
      (a, b) => b.amount - a.amount || compareStrings(a.playerId, b.playerId),
    );

  const transfers: CalculatedTransfer[] = [];
  let ci = 0;
  let di = 0;

  while (ci < creditors.length && di < debtors.length) {
    const creditor = creditors[ci];
    const debtor = debtors[di];
    const transferAmount = Math.min(creditor.amount, debtor.amount);

    if (transferAmount > 0) {
      transfers.push({
        fromPlayerId: debtor.playerId,
        toPlayerId: creditor.playerId,
        amountOre: transferAmount,
      });
    }

    creditor.amount -= transferAmount;
    debtor.amount -= transferAmount;

    if (creditor.amount === 0) ci += 1;
    if (debtor.amount === 0) di += 1;
  }

  return {
    totalOre,
    unitOre,
    sharesByRsvp,
    sharesByPlayer,
    paidByPlayer,
    netBalances,
    transfers,
  };
}

export async function settleSession(
  input: {
    shortCode: string;
    actor: Player;
  },
  db: Database = defaultDb,
): Promise<SettleSessionResult> {
  if (input.actor.role !== "organiser") {
    throw new ServiceError(
      "FORBIDDEN",
      403,
      "Only an organiser can settle a session",
    );
  }

  return db.transaction(async (tx) => {
    const sessionLock = await tx.execute<{
      id: string;
      group_id: string;
      short_code: string;
      status: "open" | "settled" | "cancelled";
    }>(sql`
      SELECT id, group_id, short_code, status
      FROM sessions
      WHERE short_code = ${input.shortCode}
      FOR UPDATE
    `);

    const session = sessionLock.rows[0];
    if (!session) {
      throw new ServiceError("SESSION_NOT_FOUND", 404, "Session not found");
    }
    if (session.group_id !== input.actor.groupId) {
      throw new ServiceError(
        "FORBIDDEN",
        403,
        "Session belongs to a different group",
      );
    }
    if (session.status === "cancelled") {
      throw new ServiceError(
        "SESSION_CANCELLED",
        409,
        "Cannot settle a cancelled session",
      );
    }

    // Immutability guard: block recalculation if any settlement is marked_paid or confirmed.
    const lockedTransfers = await tx
      .select({ id: settlements.id, status: settlements.status })
      .from(settlements)
      .where(
        and(
          eq(settlements.sessionId, session.id),
          ne(settlements.status, "unpaid"),
        ),
      )
      .limit(1);

    if (lockedTransfers.length > 0) {
      throw new ServiceError(
        "SETTLEMENT_LOCKED",
        409,
        "Cannot recalculate settlement after a transfer has been marked paid or confirmed",
      );
    }

    const sessionExpenses = await tx
      .select({
        paidByPlayerId: expenses.paidByPlayerId,
        amountOre: expenses.amountOre,
      })
      .from(expenses)
      .where(and(eq(expenses.sessionId, session.id), isNull(expenses.voidedAt)));

    const billableRows = await tx
      .select({
        rsvpId: rsvps.id,
        playerId: rsvps.playerId,
        guestName: rsvps.guestName,
      })
      .from(rsvps)
      .where(
        and(
          eq(rsvps.sessionId, session.id),
          or(
            eq(rsvps.billingOverride, "billable"),
            and(isNull(rsvps.billingOverride), eq(rsvps.isBillable, true)),
          ),
        ),
      );

    const calculation = calculateSettlement({
      billableRsvps: billableRows,
      expenses: sessionExpenses,
    });

    // Clear stale billed shares across session, then write fresh per-RSVP shares.
    await tx
      .update(rsvps)
      .set({ billedShareOre: null, updatedAt: sql`NOW()` })
      .where(eq(rsvps.sessionId, session.id));

    for (const share of calculation.sharesByRsvp) {
      await tx
        .update(rsvps)
        .set({ billedShareOre: share.shareOre, updatedAt: sql`NOW()` })
        .where(eq(rsvps.id, share.rsvpId));
    }

    // Replace previous unpaid settlements.
    await tx
      .delete(settlements)
      .where(eq(settlements.sessionId, session.id));

    const insertedSettlements =
      calculation.transfers.length > 0
        ? await tx
            .insert(settlements)
            .values(
              calculation.transfers.map((t) => ({
                sessionId: session.id,
                groupId: session.group_id,
                fromPlayerId: t.fromPlayerId,
                toPlayerId: t.toPlayerId,
                amountOre: t.amountOre,
                status: "unpaid" as const,
              })),
            )
            .returning()
        : [];

    await tx
      .update(sessions)
      .set({
        status: "settled",
        settledTotalOre: calculation.totalOre,
        settledAt: sql`NOW()`,
        updatedAt: sql`NOW()`,
      })
      .where(eq(sessions.id, session.id));

    return {
      sessionId: session.id,
      shortCode: session.short_code,
      settlements: insertedSettlements,
      ...calculation,
    };
  });
}
