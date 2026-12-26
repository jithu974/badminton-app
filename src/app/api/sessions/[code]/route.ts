import { and, eq, ne, sql } from "drizzle-orm";
import { NextResponse } from "next/server";
import { z } from "zod";
import { db } from "@/db";
import { rsvps, sessions, settlements } from "@/db/schema";
import {
  getAuthContextFromRequest,
  handleRouteError,
  requireOrganiser,
} from "@/services/api-helpers";
import { ServiceError } from "@/services/errors";
import { getSessionViewByCode } from "@/services/session-view";

const patchSessionSchema = z.object({
  title: z.string().trim().min(1).max(120).optional(),
  venue: z.string().trim().min(1).max(200).optional(),
  startsAt: z.string().datetime({ offset: true }).optional(),
  endsAt: z.string().datetime({ offset: true }).optional(),
  capacity: z.number().int().positive().max(100).optional(),
  freeCancellationDeadlineAt: z.string().datetime({ offset: true }).optional(),
  lateCancelBillable: z.boolean().optional(),
  status: z.enum(["open", "settled", "cancelled"]).optional(),
  resetSettlements: z.boolean().optional(),
});

export async function GET(
  req: Request,
  context: { params: Promise<{ code: string }> },
) {
  try {
    const { code } = await context.params;
    const auth = await getAuthContextFromRequest(req);
    const view = await getSessionViewByCode(code, auth?.player ?? null);
    return NextResponse.json(view);
  } catch (err) {
    return handleRouteError(err);
  }
}

export async function PATCH(
  req: Request,
  context: { params: Promise<{ code: string }> },
) {
  try {
    const auth = await requireOrganiser(req);
    const { code } = await context.params;
    const body = patchSessionSchema.parse(await req.json());

    const updated = await db.transaction(async (tx) => {
      const lockResult = await tx.execute<{
        id: string;
        group_id: string;
        starts_at: Date | string;
        ends_at: Date | string;
        status: "open" | "settled" | "cancelled";
      }>(sql`
        SELECT id, group_id, starts_at, ends_at, status
        FROM sessions
        WHERE short_code = ${code}
        FOR UPDATE
      `);

      const current = lockResult.rows[0];
      if (!current) {
        throw new ServiceError("SESSION_NOT_FOUND", 404, "Session not found");
      }
      if (current.group_id !== auth.groupId) {
        throw new ServiceError("FORBIDDEN", 403, "Forbidden for this session");
      }

      const shouldResetSettlements =
        body.status === "open" &&
        current.status === "settled" &&
        body.resetSettlements === true;

      if (
        body.status &&
        body.status !== "settled" &&
        current.status === "settled" &&
        !shouldResetSettlements
      ) {
        const locked = await tx
          .select({ id: settlements.id })
          .from(settlements)
          .where(
            and(
              eq(settlements.sessionId, current.id),
              ne(settlements.status, "unpaid"),
            ),
          )
          .limit(1);

        if (locked.length > 0) {
          throw new ServiceError(
            "SETTLEMENT_LOCKED",
            409,
            "Cannot change session status after transfers have been marked paid or confirmed",
          );
        }
      }

      if (shouldResetSettlements) {
        await tx
          .delete(settlements)
          .where(eq(settlements.sessionId, current.id));
        await tx
          .update(rsvps)
          .set({ billedShareOre: null, updatedAt: sql`NOW()` })
          .where(eq(rsvps.sessionId, current.id));
      }

      const nextStartsAt = body.startsAt
        ? new Date(body.startsAt)
        : new Date(current.starts_at);
      const nextEndsAt = body.endsAt
        ? new Date(body.endsAt)
        : new Date(current.ends_at);
      if (nextEndsAt <= nextStartsAt) {
        throw new ServiceError(
          "INVALID_TIME_RANGE",
          400,
          "endsAt must be after startsAt",
        );
      }

      const [session] = await tx
        .update(sessions)
        .set({
          ...(body.title !== undefined ? { title: body.title } : {}),
          ...(body.venue !== undefined ? { venue: body.venue } : {}),
          ...(body.startsAt !== undefined ? { startsAt: nextStartsAt } : {}),
          ...(body.endsAt !== undefined ? { endsAt: nextEndsAt } : {}),
          ...(body.capacity !== undefined ? { capacity: body.capacity } : {}),
          ...(body.freeCancellationDeadlineAt !== undefined
            ? {
                freeCancellationDeadlineAt: new Date(
                  body.freeCancellationDeadlineAt,
                ),
              }
            : {}),
          ...(body.lateCancelBillable !== undefined
            ? { lateCancelBillable: body.lateCancelBillable }
            : {}),
          ...(body.status !== undefined ? { status: body.status } : {}),
          ...(shouldResetSettlements
            ? { settledTotalOre: null, settledAt: null }
            : {}),
          updatedAt: sql`NOW()`,
        })
        .where(eq(sessions.id, current.id))
        .returning();

      return session;
    });

    return NextResponse.json({ session: updated });
  } catch (err) {
    return handleRouteError(err);
  }
}
