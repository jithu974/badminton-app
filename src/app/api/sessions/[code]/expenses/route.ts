import { and, eq, ne, sql } from "drizzle-orm";
import { NextResponse } from "next/server";
import { z } from "zod";
import { db } from "@/db";
import { expenses, players, settlements } from "@/db/schema";
import { handleRouteError, requireOrganiser } from "@/services/api-helpers";
import { ServiceError } from "@/services/errors";

const createExpenseSchema = z.object({
  paidByPlayerId: z.string().uuid(),
  description: z.string().trim().min(1).max(200),
  amountOre: z.number().int().positive(),
});

export async function POST(
  req: Request,
  context: { params: Promise<{ code: string }> },
) {
  try {
    const auth = await requireOrganiser(req);
    const { code } = await context.params;
    const body = createExpenseSchema.parse(await req.json());

    const expense = await db.transaction(async (tx) => {
      const sessionLock = await tx.execute<{
        id: string;
        group_id: string;
        status: "open" | "settled" | "cancelled";
      }>(sql`
        SELECT id, group_id, status
        FROM sessions
        WHERE short_code = ${code}
        FOR UPDATE
      `);

      const session = sessionLock.rows[0];
      if (!session) {
        throw new ServiceError("SESSION_NOT_FOUND", 404, "Session not found");
      }
      if (session.group_id !== auth.groupId) {
        throw new ServiceError("FORBIDDEN", 403, "Forbidden for this session");
      }
      if (session.status === "cancelled") {
        throw new ServiceError(
          "SESSION_CANCELLED",
          409,
          "Cannot add expenses to a cancelled session",
        );
      }

      const lockedTransfers = await tx
        .select({ id: settlements.id })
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
          "Cannot modify expenses after a transfer has been marked paid or confirmed",
        );
      }

      const [payer] = await tx
        .select({ id: players.id })
        .from(players)
        .where(
          and(
            eq(players.id, body.paidByPlayerId),
            eq(players.groupId, auth.groupId),
          ),
        )
        .limit(1);

      if (!payer) {
        throw new ServiceError("PLAYER_NOT_FOUND", 404, "Payer not found");
      }

      const [inserted] = await tx
        .insert(expenses)
        .values({
          sessionId: session.id,
          groupId: session.group_id,
          paidByPlayerId: body.paidByPlayerId,
          description: body.description,
          amountOre: body.amountOre,
        })
        .returning();

      return inserted;
    });

    return NextResponse.json({ expense }, { status: 201 });
  } catch (err) {
    return handleRouteError(err);
  }
}
