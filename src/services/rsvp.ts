import crypto from "node:crypto";
import { and, asc, eq, gt, isNull, ne, sql } from "drizzle-orm";
import { db as defaultDb, type Database } from "@/db";
import {
  idempotencyKeys,
  players,
  rsvpEvents,
  rsvps,
  type Player,
  type Rsvp,
} from "@/db/schema";
import { ServiceError } from "./errors";

const IDEMPOTENCY_TTL_MS = 24 * 60 * 60 * 1000;

export interface RsvpDto {
  id: string;
  sessionId: string;
  groupId: string;
  playerId: string;
  guestName: string | null;
  status: "confirmed" | "waitlisted" | "cancelled";
  queueSeq: number;
  isBillable: boolean;
  replacedByRsvpId: string | null;
  billingOverride: "billable" | "waived" | null;
  billingOverrideReason: string | null;
  billingOverrideBy: string | null;
  billedShareOre: number | null;
  cancelledAt: string | null;
  createdAt: string;
  updatedAt: string;
}

export interface RsvpMutationResult {
  rsvp: RsvpDto;
  status: "confirmed" | "waitlisted" | "cancelled";
  isBillable: boolean;
  promotedRsvpId: string | null;
  rescuedRsvpId: string | null;
  replayed: boolean;
  eventTypes: string[];
}

interface LockedSessionRow extends Record<string, unknown> {
  id: string;
  group_id: string;
  short_code: string;
  capacity: number;
  starts_at: Date | string;
  free_cancellation_deadline_at: Date | string;
  late_cancel_billable: boolean;
  status: "open" | "settled" | "cancelled";
  is_past_deadline: boolean;
  has_started: boolean;
}

function toRsvpDto(row: Rsvp): RsvpDto {
  return {
    id: row.id,
    sessionId: row.sessionId,
    groupId: row.groupId,
    playerId: row.playerId,
    guestName: row.guestName,
    status: row.status,
    queueSeq: row.queueSeq,
    isBillable: row.isBillable,
    replacedByRsvpId: row.replacedByRsvpId,
    billingOverride: row.billingOverride,
    billingOverrideReason: row.billingOverrideReason,
    billingOverrideBy: row.billingOverrideBy,
    billedShareOre: row.billedShareOre,
    cancelledAt: row.cancelledAt ? row.cancelledAt.toISOString() : null,
    createdAt: row.createdAt.toISOString(),
    updatedAt: row.updatedAt.toISOString(),
  };
}

function normalizeGuestName(guestName?: string | null): string | null {
  if (guestName == null) return null;
  const trimmed = guestName.trim();
  return trimmed.length > 0 ? trimmed : null;
}

function hashRequestPayload(payload: Record<string, unknown>): string {
  const canonical = JSON.stringify(
    Object.keys(payload)
      .sort()
      .reduce<Record<string, unknown>>((acc, key) => {
        acc[key] = payload[key];
        return acc;
      }, {}),
  );
  return crypto.createHash("sha256").update(canonical).digest("hex");
}

type Transaction = Parameters<Parameters<Database["transaction"]>[0]>[0];

async function lockSessionByShortCode(
  tx: Transaction,
  shortCode: string,
  actorGroupId: string,
): Promise<LockedSessionRow> {
  const result = await tx.execute<LockedSessionRow>(sql`
    SELECT
      id,
      group_id,
      short_code,
      capacity,
      starts_at,
      free_cancellation_deadline_at,
      late_cancel_billable,
      status,
      (NOW() >= free_cancellation_deadline_at) AS is_past_deadline,
      (NOW() >= starts_at) AS has_started
    FROM sessions
    WHERE short_code = ${shortCode}
    FOR UPDATE
  `);

  const session = result.rows[0];
  if (!session) {
    throw new ServiceError("SESSION_NOT_FOUND", 404, "Session not found");
  }
  if (session.group_id !== actorGroupId) {
    throw new ServiceError(
      "FORBIDDEN",
      403,
      "Session belongs to a different group",
    );
  }
  return session;
}

async function checkIdempotencyReplay(
  tx: Transaction,
  groupId: string,
  idempotencyKey: string | undefined,
  requestHash: string,
): Promise<RsvpMutationResult | null> {
  const key = idempotencyKey?.trim();
  if (!key) return null;

  const [existing] = await tx
    .select()
    .from(idempotencyKeys)
    .where(
      and(
        eq(idempotencyKeys.groupId, groupId),
        eq(idempotencyKeys.key, key),
        gt(idempotencyKeys.expiresAt, sql`NOW()`),
      ),
    )
    .limit(1);

  if (!existing) return null;

  if (existing.requestHash !== requestHash) {
    throw new ServiceError(
      "IDEMPOTENCY_KEY_CONFLICT",
      409,
      "Idempotency key was already used with a different request payload",
    );
  }

  const saved = existing.responseBody as RsvpMutationResult;
  return {
    ...saved,
    replayed: true,
  };
}

async function saveIdempotencyResponse(
  tx: Transaction,
  params: {
    groupId: string;
    playerId: string;
    idempotencyKey: string | undefined;
    endpoint: string;
    requestHash: string;
    responseStatus: number;
    responseBody: RsvpMutationResult;
  },
): Promise<void> {
  const key = params.idempotencyKey?.trim();
  if (!key) return;

  const expiresAt = new Date(Date.now() + IDEMPOTENCY_TTL_MS);

  await tx
    .insert(idempotencyKeys)
    .values({
      groupId: params.groupId,
      playerId: params.playerId,
      key,
      endpoint: params.endpoint,
      requestHash: params.requestHash,
      responseStatus: params.responseStatus,
      responseBody: params.responseBody,
      expiresAt,
    })
    .onConflictDoUpdate({
      target: [idempotencyKeys.groupId, idempotencyKeys.key],
      set: {
        requestHash: params.requestHash,
        endpoint: params.endpoint,
        responseStatus: params.responseStatus,
        responseBody: params.responseBody,
        expiresAt,
      },
    });
}

async function findMatchingRsvp(
  tx: Transaction,
  sessionId: string,
  playerId: string,
  guestName: string | null,
): Promise<Rsvp | undefined> {
  const condition =
    guestName === null
      ? and(
          eq(rsvps.sessionId, sessionId),
          eq(rsvps.playerId, playerId),
          isNull(rsvps.guestName),
        )
      : and(
          eq(rsvps.sessionId, sessionId),
          eq(rsvps.playerId, playerId),
          sql`lower(btrim(${rsvps.guestName})) = lower(btrim(${guestName}))`,
        );

  const [row] = await tx.select().from(rsvps).where(condition).limit(1);
  return row;
}

export async function joinSession(
  input: {
    shortCode: string;
    actor: Player;
    playerId?: string;
    guestName?: string | null;
    idempotencyKey?: string;
  },
  db: Database = defaultDb,
): Promise<RsvpMutationResult> {
  const targetPlayerId = input.playerId ?? input.actor.id;
  if (targetPlayerId !== input.actor.id && input.actor.role !== "organiser") {
    throw new ServiceError(
      "FORBIDDEN",
      403,
      "Only an organiser can RSVP on behalf of another player",
    );
  }

  const guestName = normalizeGuestName(input.guestName);
  const requestHash = hashRequestPayload({
    action: "join",
    shortCode: input.shortCode,
    playerId: targetPlayerId,
    guestName: guestName ? guestName.toLowerCase() : null,
  });

  return db.transaction(async (tx) => {
    const session = await lockSessionByShortCode(
      tx,
      input.shortCode,
      input.actor.groupId,
    );

    if (session.status !== "open") {
      throw new ServiceError(
        "SESSION_NOT_OPEN",
        409,
        `Cannot join a session with status '${session.status}'`,
      );
    }

    if (session.has_started && input.actor.role !== "organiser") {
      throw new ServiceError(
        "SESSION_STARTED",
        409,
        "Session has already started. Ask the organiser to add you.",
      );
    }

    const replay = await checkIdempotencyReplay(
      tx,
      input.actor.groupId,
      input.idempotencyKey,
      requestHash,
    );
    if (replay) return replay;

    if (targetPlayerId !== input.actor.id) {
      const [targetPlayer] = await tx
        .select({ id: players.id })
        .from(players)
        .where(
          and(
            eq(players.id, targetPlayerId),
            eq(players.groupId, input.actor.groupId),
          ),
        )
        .limit(1);
      if (!targetPlayer) {
        throw new ServiceError("PLAYER_NOT_FOUND", 404, "Target player not found");
      }
    }

    const existing = await findMatchingRsvp(
      tx,
      session.id,
      targetPlayerId,
      guestName,
    );

    // State-level idempotency: already confirmed or waitlisted is a no-op preserving queue_seq.
    if (
      existing &&
      (existing.status === "confirmed" || existing.status === "waitlisted")
    ) {
      const result: RsvpMutationResult = {
        rsvp: toRsvpDto(existing),
        status: existing.status,
        isBillable: existing.isBillable,
        promotedRsvpId: null,
        rescuedRsvpId: null,
        replayed: false,
        eventTypes: [],
      };
      await saveIdempotencyResponse(tx, {
        groupId: input.actor.groupId,
        playerId: input.actor.id,
        idempotencyKey: input.idempotencyKey,
        endpoint: `POST /api/sessions/${input.shortCode}/rsvp#join`,
        requestHash,
        responseStatus: 200,
        responseBody: result,
      });
      return result;
    }

    const countResult = await tx.execute<{ cnt: number }>(sql`
      SELECT COUNT(*)::int AS cnt
      FROM rsvps
      WHERE session_id = ${session.id}
        AND status = 'confirmed'
    `);
    const confirmedCount = Number(countResult.rows[0]?.cnt ?? 0);
    const targetStatus: "confirmed" | "waitlisted" =
      confirmedCount < session.capacity ? "confirmed" : "waitlisted";
    const targetBillable = targetStatus === "confirmed";

    let savedRsvp: Rsvp;
    const eventTypes: string[] = [];

    if (existing && existing.status === "cancelled") {
      const [updated] = await tx
        .update(rsvps)
        .set({
          status: targetStatus,
          isBillable: targetBillable,
          replacedByRsvpId: null,
          billingOverride: null,
          billingOverrideReason: null,
          billingOverrideBy: null,
          billedShareOre: null,
          cancelledAt: null,
          queueSeq: sql`nextval('rsvp_queue_seq')`,
          updatedAt: sql`NOW()`,
        })
        .where(eq(rsvps.id, existing.id))
        .returning();
      savedRsvp = updated;

      const eventType =
        targetStatus === "confirmed"
          ? "rejoined_confirmed"
          : "rejoined_waitlist";
      eventTypes.push(eventType);

      await tx.insert(rsvpEvents).values({
        rsvpId: savedRsvp.id,
        sessionId: session.id,
        groupId: session.group_id,
        actorPlayerId: input.actor.id,
        eventType,
        fromStatus: "cancelled",
        toStatus: targetStatus,
        isBillable: targetBillable,
        metadata: {
          guestName,
          queueSeq: savedRsvp.queueSeq,
        },
      });
    } else {
      const [inserted] = await tx
        .insert(rsvps)
        .values({
          sessionId: session.id,
          groupId: session.group_id,
          playerId: targetPlayerId,
          guestName,
          status: targetStatus,
          isBillable: targetBillable,
          queueSeq: sql`nextval('rsvp_queue_seq')`,
        })
        .returning();
      savedRsvp = inserted;

      const eventType =
        targetStatus === "confirmed" ? "joined_confirmed" : "joined_waitlist";
      eventTypes.push(eventType);

      await tx.insert(rsvpEvents).values({
        rsvpId: savedRsvp.id,
        sessionId: session.id,
        groupId: session.group_id,
        actorPlayerId: input.actor.id,
        eventType,
        fromStatus: null,
        toStatus: targetStatus,
        isBillable: targetBillable,
        metadata: {
          guestName,
          queueSeq: savedRsvp.queueSeq,
        },
      });
    }

    // Two-way late-cancel rescue: on join into an open confirmed spot, rescue oldest unreplaced late canceller.
    let rescuedRsvpId: string | null = null;
    if (targetStatus === "confirmed") {
      const [rescueCandidate] = await tx
        .select()
        .from(rsvps)
        .where(
          and(
            eq(rsvps.sessionId, session.id),
            eq(rsvps.status, "cancelled"),
            eq(rsvps.isBillable, true),
            isNull(rsvps.replacedByRsvpId),
            isNull(rsvps.billingOverride),
            ne(rsvps.id, savedRsvp.id),
          ),
        )
        .orderBy(
          sql`${rsvps.cancelledAt} ASC NULLS LAST`,
          asc(rsvps.createdAt),
          asc(rsvps.id),
        )
        .limit(1);

      if (rescueCandidate) {
        await tx
          .update(rsvps)
          .set({
            isBillable: false,
            replacedByRsvpId: savedRsvp.id,
            updatedAt: sql`NOW()`,
          })
          .where(eq(rsvps.id, rescueCandidate.id));

        await tx.insert(rsvpEvents).values({
          rsvpId:rescueCandidate.id,
          sessionId: session.id,
          groupId: session.group_id,
          actorPlayerId: input.actor.id,
          eventType: "late_cancel_rescued",
          fromStatus: "cancelled",
          toStatus: "cancelled",
          isBillable: false,
          metadata: {
            rescuedByRsvpId: savedRsvp.id,
          },
        });

        rescuedRsvpId = rescueCandidate.id;
        eventTypes.push("late_cancel_rescued");
      }
    }

    const result: RsvpMutationResult = {
      rsvp: toRsvpDto(savedRsvp),
      status: savedRsvp.status,
      isBillable: savedRsvp.isBillable,
      promotedRsvpId: null,
      rescuedRsvpId,
      replayed: false,
      eventTypes,
    };

    await saveIdempotencyResponse(tx, {
      groupId: input.actor.groupId,
      playerId: input.actor.id,
      idempotencyKey: input.idempotencyKey,
      endpoint: `POST /api/sessions/${input.shortCode}/rsvp#join`,
      requestHash,
      responseStatus: 200,
      responseBody: result,
    });

    return result;
  });
}

export async function cancelSession(
  input: {
    shortCode: string;
    actor: Player;
    rsvpId?: string;
    playerId?: string;
    guestName?: string | null;
    idempotencyKey?: string;
  },
  db: Database = defaultDb,
): Promise<RsvpMutationResult> {
  const targetPlayerId = input.playerId ?? input.actor.id;
  const guestName = normalizeGuestName(input.guestName);

  const requestHash = hashRequestPayload({
    action: "cancel",
    shortCode: input.shortCode,
    rsvpId: input.rsvpId ?? null,
    playerId: input.rsvpId ? null : targetPlayerId,
    guestName: input.rsvpId
      ? null
      : guestName
        ? guestName.toLowerCase()
        : null,
  });

  return db.transaction(async (tx) => {
    const session = await lockSessionByShortCode(
      tx,
      input.shortCode,
      input.actor.groupId,
    );

    if (session.status !== "open") {
      throw new ServiceError(
        "SESSION_NOT_OPEN",
        409,
        `Cannot cancel in a session with status '${session.status}'`,
      );
    }

    const replay = await checkIdempotencyReplay(
      tx,
      input.actor.groupId,
      input.idempotencyKey,
      requestHash,
    );
    if (replay) return replay;

    let target: Rsvp | undefined;
    if (input.rsvpId) {
      const [row] = await tx
        .select()
        .from(rsvps)
        .where(
          and(eq(rsvps.id, input.rsvpId), eq(rsvps.sessionId, session.id)),
        )
        .limit(1);
      target = row;
    } else {
      target = await findMatchingRsvp(tx, session.id, targetPlayerId, guestName);
    }

    if (!target) {
      throw new ServiceError("RSVP_NOT_FOUND", 404, "RSVP not found");
    }

    if (target.playerId !== input.actor.id && input.actor.role !== "organiser") {
      throw new ServiceError(
        "FORBIDDEN",
        403,
        "Only the RSVP owner or an organiser can cancel this RSVP",
      );
    }

    // State-level idempotency: cancelling an already-cancelled RSVP is a no-op (never double-promotes).
    if (target.status === "cancelled") {
      const result: RsvpMutationResult = {
        rsvp: toRsvpDto(target),
        status: target.status,
        isBillable: target.isBillable,
        promotedRsvpId: null,
        rescuedRsvpId: null,
        replayed: false,
        eventTypes: [],
      };
      await saveIdempotencyResponse(tx, {
        groupId: input.actor.groupId,
        playerId: input.actor.id,
        idempotencyKey: input.idempotencyKey,
        endpoint: `POST /api/sessions/${input.shortCode}/rsvp#cancel`,
        requestHash,
        responseStatus: 200,
        responseBody: result,
      });
      return result;
    }

    const fromStatus = target.status;
    let promotedRsvpId: string | null = null;
    let cancellerBillable = false;
    const eventTypes: string[] = [];

    if (fromStatus === "confirmed") {
      const [nextWaitlisted] = await tx
        .select()
        .from(rsvps)
        .where(
          and(
            eq(rsvps.sessionId, session.id),
            eq(rsvps.status, "waitlisted"),
          ),
        )
        .orderBy(asc(rsvps.queueSeq))
        .limit(1);

      if (nextWaitlisted) {
        const [promoted] = await tx
          .update(rsvps)
          .set({
            status: "confirmed",
            isBillable: true,
            updatedAt: sql`NOW()`,
          })
          .where(eq(rsvps.id, nextWaitlisted.id))
          .returning();

        await tx.insert(rsvpEvents).values({
          rsvpId: promoted.id,
          sessionId: session.id,
          groupId: session.group_id,
          actorPlayerId: input.actor.id,
          eventType: "promoted",
          fromStatus: "waitlisted",
          toStatus: "confirmed",
          isBillable: true,
          metadata: {
            replacedRsvpId: target.id,
          },
        });

        promotedRsvpId = promoted.id;
        cancellerBillable = false;
        eventTypes.push("promoted");
      } else {
        cancellerBillable =
          Boolean(session.is_past_deadline) && session.late_cancel_billable;
      }
    }

    const [cancelled] = await tx
      .update(rsvps)
      .set({
        status: "cancelled",
        isBillable: cancellerBillable,
        replacedByRsvpId: promotedRsvpId,
        cancelledAt: sql`NOW()`,
        updatedAt: sql`NOW()`,
      })
      .where(eq(rsvps.id, target.id))
      .returning();

    await tx.insert(rsvpEvents).values({
      rsvpId: cancelled.id,
      sessionId: session.id,
      groupId: session.group_id,
      actorPlayerId: input.actor.id,
      eventType: "cancelled",
      fromStatus,
      toStatus: "cancelled",
      isBillable: cancellerBillable,
      metadata: {
        isPastDeadline: Boolean(session.is_past_deadline),
        promotedRsvpId,
      },
    });
    eventTypes.push("cancelled");

    const result: RsvpMutationResult = {
      rsvp: toRsvpDto(cancelled),
      status: cancelled.status,
      isBillable: cancelled.isBillable,
      promotedRsvpId,
      rescuedRsvpId: null,
      replayed: false,
      eventTypes,
    };

    await saveIdempotencyResponse(tx, {
      groupId: input.actor.groupId,
      playerId: input.actor.id,
      idempotencyKey: input.idempotencyKey,
      endpoint: `POST /api/sessions/${input.shortCode}/rsvp#cancel`,
      requestHash,
      responseStatus: 200,
      responseBody: result,
    });

    return result;
  });
}

export async function overrideBilling(
  input: {
    shortCode: string;
    actor: Player;
    rsvpId: string;
    override: "billable" | "waived";
    reason: string;
  },
  db: Database = defaultDb,
): Promise<RsvpDto> {
  if (input.actor.role !== "organiser") {
    throw new ServiceError(
      "FORBIDDEN",
      403,
      "Only an organiser can override RSVP billing",
    );
  }

  const trimmedReason = input.reason.trim();
  if (!trimmedReason) {
    throw new ServiceError(
      "INVALID_REASON",
      400,
      "A non-empty reason is required for billing overrides",
    );
  }

  return db.transaction(async (tx) => {
    const session = await lockSessionByShortCode(
      tx,
      input.shortCode,
      input.actor.groupId,
    );

    if (session.status === "settled") {
      throw new ServiceError(
        "SESSION_SETTLED",
        409,
        "Cannot override billing on a settled session",
      );
    }

    const [existing] = await tx
      .select()
      .from(rsvps)
      .where(
        and(eq(rsvps.id, input.rsvpId), eq(rsvps.sessionId, session.id)),
      )
      .limit(1);

    if (!existing) {
      throw new ServiceError("RSVP_NOT_FOUND", 404, "RSVP not found");
    }

    const newBillable = input.override === "billable";

    const [updated] = await tx
      .update(rsvps)
      .set({
        billingOverride: input.override,
        billingOverrideReason: trimmedReason,
        billingOverrideBy: input.actor.id,
        isBillable: newBillable,
        updatedAt: sql`NOW()`,
      })
      .where(eq(rsvps.id, existing.id))
      .returning();

    await tx.insert(rsvpEvents).values({
      rsvpId: updated.id,
      sessionId: session.id,
      groupId: session.group_id,
      actorPlayerId: input.actor.id,
      eventType: "billing_override",
      fromStatus: existing.status,
      toStatus: updated.status,
      isBillable: newBillable,
      metadata: {
        override: input.override,
        reason: trimmedReason,
        previousIsBillable: existing.isBillable,
        previousOverride: existing.billingOverride,
      },
    });

    return toRsvpDto(updated);
  });
}
