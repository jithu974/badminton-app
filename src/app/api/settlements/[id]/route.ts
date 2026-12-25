import { eq, sql } from "drizzle-orm";
import { NextResponse } from "next/server";
import { z } from "zod";
import { db } from "@/db";
import { settlements } from "@/db/schema";
import { handleRouteError, requireAuth } from "@/services/api-helpers";
import { ServiceError } from "@/services/errors";

const paramsSchema = z.object({
  id: z.string().uuid(),
});

const patchSettlementSchema = z.object({
  status: z.enum(["marked_paid", "confirmed"]),
});

export async function PATCH(
  req: Request,
  context: { params: Promise<{ id: string }> },
) {
  try {
    const auth = await requireAuth(req);
    const { id } = paramsSchema.parse(await context.params);
    const body = patchSettlementSchema.parse(await req.json());

    const updated = await db.transaction(async (tx) => {
      const lockResult = await tx.execute<{
        id: string;
        group_id: string;
        from_player_id: string;
        to_player_id: string;
        status: "unpaid" | "marked_paid" | "confirmed";
      }>(sql`
        SELECT id, group_id, from_player_id, to_player_id, status
        FROM settlements
        WHERE id = ${id}
        FOR UPDATE
      `);

      const current = lockResult.rows[0];
      if (!current) {
        throw new ServiceError(
          "SETTLEMENT_NOT_FOUND",
          404,
          "Settlement transfer not found",
        );
      }
      if (current.group_id !== auth.groupId) {
        throw new ServiceError(
          "FORBIDDEN",
          403,
          "Settlement belongs to a different group",
        );
      }

      if (body.status === "marked_paid") {
        if (current.from_player_id !== auth.player.id) {
          throw new ServiceError(
            "FORBIDDEN",
            403,
            "Only the debtor can mark this transfer as paid",
          );
        }
        if (current.status === "confirmed") {
          throw new ServiceError(
            "INVALID_TRANSITION",
            409,
            "Cannot revert a confirmed transfer to marked_paid",
          );
        }
        if (current.status === "marked_paid") {
          const [existing] = await tx
            .select()
            .from(settlements)
            .where(eq(settlements.id, current.id))
            .limit(1);
          return existing;
        }

        const [row] = await tx
          .update(settlements)
          .set({
            status: "marked_paid",
            markedPaidAt: sql`NOW()`,
            updatedAt: sql`NOW()`,
          })
          .where(eq(settlements.id, current.id))
          .returning();
        return row;
      }

      // status === "confirmed": creditor or organiser only
      const isCreditor = current.to_player_id === auth.player.id;
      const isOrganiser = auth.player.role === "organiser";
      if (!isCreditor && !isOrganiser) {
        throw new ServiceError(
          "FORBIDDEN",
          403,
          "Only the creditor or an organiser can confirm this transfer",
        );
      }

      if (current.status === "confirmed") {
        const [existing] = await tx
          .select()
          .from(settlements)
          .where(eq(settlements.id, current.id))
          .limit(1);
        return existing;
      }

      const [row] = await tx
        .update(settlements)
        .set({
          status: "confirmed",
          confirmedAt: sql`NOW()`,
          updatedAt: sql`NOW()`,
        })
        .where(eq(settlements.id, current.id))
        .returning();
      return row;
    });

    return NextResponse.json({ settlement: updated });
  } catch (err) {
    return handleRouteError(err);
  }
}
