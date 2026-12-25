import { and, eq, isNull, ne, sql } from "drizzle-orm";
import { NextResponse } from "next/server";
import { z } from "zod";
import { db } from "@/db";
import { expenses, settlements } from "@/db/schema";
import { handleRouteError, requireOrganiser } from "@/services/api-helpers";
import { ServiceError } from "@/services/errors";

const paramsSchema = z.object({
  code: z.string().trim().min(1),
  expenseId: z.string().uuid(),
});

export async function DELETE(
  req: Request,
  context: { params: Promise<{ code: string; expenseId: string }> },
) {
  try {
    const auth = await requireOrganiser(req);
    const { code, expenseId } = paramsSchema.parse(await context.params);

    const voided = await db.transaction(async (tx) => {
      const sessionLock = await tx.execute<{
        id: string;
        group_id: string;
      }>(sql`
        SELECT id, group_id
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
          "Cannot void expenses after a transfer has been marked paid or confirmed",
        );
      }

      const [existing] = await tx
        .select()
        .from(expenses)
        .where(
          and(
            eq(expenses.id, expenseId),
            eq(expenses.sessionId, session.id),
            isNull(expenses.voidedAt),
          ),
        )
        .limit(1);

      if (!existing) {
        throw new ServiceError(
          "EXPENSE_NOT_FOUND",
          404,
          "Expense not found or already voided",
        );
      }

      const [updated] = await tx
        .update(expenses)
        .set({ voidedAt: sql`NOW()` })
        .where(eq(expenses.id, existing.id))
        .returning();

      return updated;
    });

    return NextResponse.json({ expense: voided });
  } catch (err) {
    return handleRouteError(err);
  }
}
