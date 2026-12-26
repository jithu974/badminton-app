import { config } from "dotenv";
import crypto from "node:crypto";
import { and, asc, eq, inArray, sql } from "drizzle-orm";
import { drizzle, type NodePgDatabase } from "drizzle-orm/node-postgres";
import { Pool } from "pg";
import { afterAll, afterEach, describe, expect, it } from "vitest";
import * as schema from "@/db/schema";
import {
  accessTokens,
  expenses,
  groups,
  idempotencyKeys,
  players,
  rsvpEvents,
  rsvps,
  sessions,
  settlements,
  type Player,
  type Session,
} from "@/db/schema";
import {
  authenticateToken,
  claimPlayer,
  hashAccessToken,
  resetPlayerAccess,
} from "@/services/auth";
import { ServiceError } from "@/services/errors";
import {
  cancelSession,
  joinSession,
  overrideBilling,
  type RsvpMutationResult,
} from "@/services/rsvp";
import { calculateSettlement, settleSession } from "@/services/settlement";

config({ path: ".env.local" });

const testDbUrl = process.env.TEST_DATABASE_URL ?? process.env.DATABASE_URL;
if (!testDbUrl) {
  throw new Error(
    "Set TEST_DATABASE_URL or DATABASE_URL in .env.local to run integration tests",
  );
}

const pool = new Pool({
  connectionString: testDbUrl,
  max: 10,
});
const testDb: NodePgDatabase<typeof schema> = drizzle(pool, { schema });

const createdGroupIds: string[] = [];

async function createFixture(options?: {
  playerCount?: number;
  capacity?: number;
  freeCancellationOffsetMs?: number;
  lateCancelBillable?: boolean;
}): Promise<{
  groupId: string;
  organiser: Player;
  allPlayers: Player[];
  session: Session;
}> {
  const playerCount = options?.playerCount ?? 10;
  const capacity = options?.capacity ?? 8;
  const offsetMs = options?.freeCancellationOffsetMs ?? 24 * 60 * 60 * 1000;
  const lateCancelBillable = options?.lateCancelBillable ?? true;

  const unique = crypto.randomUUID().slice(0, 8);
  const [group] = await testDb
    .insert(groups)
    .values({
      name: `Test Group ${unique}`,
      slug: `test-${unique}`,
      defaultVenue: "Test Hall",
    })
    .returning();
  createdGroupIds.push(group.id);

  const playerValues = Array.from({ length: playerCount }, (_, idx) => ({
    groupId: group.id,
    name: idx === 0 ? `Organiser ${unique}` : `Player ${idx} ${unique}`,
    swishPhone: `070${String(1000000 + idx).slice(-7)}`,
    role: (idx === 0 ? "organiser" : "player") as "organiser" | "player",
    claimLocked: false,
    isActive: true,
  }));

  const insertedPlayers = await testDb
    .insert(players)
    .values(playerValues)
    .returning();

  const startsAt = new Date(Date.now() + 48 * 60 * 60 * 1000);
  const endsAt = new Date(startsAt.getTime() + 2 * 60 * 60 * 1000);
  const freeCancellationDeadlineAt = new Date(Date.now() + offsetMs);

  const [session] = await testDb
    .insert(sessions)
    .values({
      groupId: group.id,
      shortCode: `t-${unique}`,
      title: "Test Session",
      venue: "Test Hall",
      startsAt,
      endsAt,
      capacity,
      freeCancellationDeadlineAt,
      lateCancelBillable,
      status: "open",
    })
    .returning();

  return {
    groupId: group.id,
    organiser: insertedPlayers[0],
    allPlayers: insertedPlayers,
    session,
  };
}

afterEach(async () => {
  if (createdGroupIds.length === 0) return;
  const ids = createdGroupIds.splice(0, createdGroupIds.length);
  await testDb.delete(rsvpEvents).where(inArray(rsvpEvents.groupId, ids));
  await testDb.delete(settlements).where(inArray(settlements.groupId, ids));
  await testDb.delete(expenses).where(inArray(expenses.groupId, ids));
  await testDb.delete(rsvps).where(inArray(rsvps.groupId, ids));
  await testDb
    .delete(idempotencyKeys)
    .where(inArray(idempotencyKeys.groupId, ids));
  await testDb.delete(accessTokens).where(inArray(accessTokens.groupId, ids));
  await testDb.delete(sessions).where(inArray(sessions.groupId, ids));
  await testDb.delete(players).where(inArray(players.groupId, ids));
  await testDb.delete(groups).where(inArray(groups.id, ids));
});

afterAll(async () => {
  await pool.end();
});

describe("auth service", () => {
  it("locks player on first claim, authenticates by SHA-256 hash, and resets access", async () => {
    const { groupId, organiser, allPlayers } = await createFixture({
      playerCount: 2,
    });
    const player = allPlayers[1];

    const claim = await claimPlayer(
      { groupId, playerId: player.id },
      testDb,
    );
    expect(claim.player.claimLocked).toBe(true);
    expect(claim.rawToken).toMatch(/^[0-9a-f]{64}$/);
    expect(claim.cookieOptions.httpOnly).toBe(true);
    expect(claim.cookieOptions.sameSite).toBe("lax");

    // Verify only SHA-256 hash is stored in DB.
    const [stored] = await testDb
      .select()
      .from(accessTokens)
      .where(eq(accessTokens.playerId, player.id));
    expect(stored.tokenHash).toBe(hashAccessToken(claim.rawToken));
    expect(stored.tokenHash).not.toBe(claim.rawToken);

    // Second claim must fail with 409.
    await expect(
      claimPlayer({ groupId, playerId: player.id }, testDb),
    ).rejects.toMatchObject({ statusCode: 409 });

    // Token authenticates cleanly.
    const auth = await authenticateToken(claim.rawToken, testDb);
    expect(auth?.player.id).toBe(player.id);

    // Non-organiser cannot reset access.
    await expect(
      resetPlayerAccess(
        { actor: player, targetPlayerId: player.id },
        testDb,
      ),
    ).rejects.toMatchObject({ statusCode: 403 });

    // Organiser resets access: revokes tokens and unlocks claim_locked.
    const reset = await resetPlayerAccess(
      { actor: organiser, targetPlayerId: player.id },
      testDb,
    );
    expect(reset.revokedCount).toBe(1);

    expect(await authenticateToken(claim.rawToken, testDb)).toBeNull();

    // Player can now reclaim on a new device.
    const reclaim = await claimPlayer(
      { groupId, playerId: player.id },
      testDb,
    );
    expect(reclaim.rawToken).not.toBe(claim.rawToken);
  });
});

describe("rsvp service", () => {
  it("serializes two concurrent joins racing for spot 8 of 8 (1 confirmed, 1 waitlisted)", async () => {
    const { allPlayers, session } = await createFixture({
      playerCount: 9,
      capacity: 8,
    });

    // Fill spots 1..7 sequentially.
    for (let i = 0; i < 7; i++) {
      const res = await joinSession(
        { shortCode: session.shortCode, actor: allPlayers[i] },
        testDb,
      );
      expect(res.status).toBe("confirmed");
    }

    // Race player 7 and player 8 concurrently for the final spot.
    const [r1, r2] = await Promise.all([
      joinSession(
        { shortCode: session.shortCode, actor: allPlayers[7] },
        testDb,
      ),
      joinSession(
        { shortCode: session.shortCode, actor: allPlayers[8] },
        testDb,
      ),
    ]);

    const statuses = [r1.status, r2.status].sort();
    expect(statuses).toEqual(["confirmed", "waitlisted"]);

    const rows = await testDb
      .select()
      .from(rsvps)
      .where(eq(rsvps.sessionId, session.id));
    expect(rows.filter((r) => r.status === "confirmed")).toHaveLength(8);
    expect(rows.filter((r) => r.status === "waitlisted")).toHaveLength(1);
  });

  it("promotes Waitlist #1 on late cancel and relieves canceller with replaced_by_rsvp_id", async () => {
    const { allPlayers, session } = await createFixture({
      playerCount: 10,
      capacity: 8,
      freeCancellationOffsetMs: -60 * 60 * 1000, // Past deadline
      lateCancelBillable: true,
    });

    // Fill 8 confirmed spots (0..7) + 2 waitlisted (8, 9).
    const joined: RsvpMutationResult[] = [];
    for (let i = 0; i < 10; i++) {
      joined.push(
        await joinSession(
          { shortCode: session.shortCode, actor: allPlayers[i] },
          testDb,
        ),
      );
    }
    expect(joined[8].status).toBe("waitlisted");
    expect(joined[9].status).toBe("waitlisted");

    // Player 0 (confirmed) late-cancels.
    const cancelRes = await cancelSession(
      { shortCode: session.shortCode, actor: allPlayers[0] },
      testDb,
    );
    expect(cancelRes.status).toBe("cancelled");
    expect(cancelRes.isBillable).toBe(false);
    expect(cancelRes.promotedRsvpId).toBe(joined[8].rsvp.id);
    expect(cancelRes.rsvp.replacedByRsvpId).toBe(joined[8].rsvp.id);

    // Waitlist #1 is promoted & billable; Waitlist #2 stays waitlisted.
    const [w1] = await testDb
      .select()
      .from(rsvps)
      .where(eq(rsvps.id, joined[8].rsvp.id));
    const [w2] = await testDb
      .select()
      .from(rsvps)
      .where(eq(rsvps.id, joined[9].rsvp.id));
    expect(w1.status).toBe("confirmed");
    expect(w1.isBillable).toBe(true);
    expect(w2.status).toBe("waitlisted");
    expect(w2.isBillable).toBe(false);

    // Events logged for both promotion and cancellation.
    const events = await testDb
      .select()
      .from(rsvpEvents)
      .where(eq(rsvpEvents.sessionId, session.id));
    expect(events.some((e) => e.eventType === "promoted" && e.rsvpId === w1.id)).toBe(
      true,
    );
    expect(
      events.some(
        (e) => e.eventType === "cancelled" && e.rsvpId === joined[0].rsvp.id,
      ),
    ).toBe(true);
  });

  it("performs delayed late-cancel rescue so 8 spots are billed instead of 9", async () => {
    const { allPlayers, session } = await createFixture({
      playerCount: 9,
      capacity: 8,
      freeCancellationOffsetMs: -60 * 60 * 1000, // Past deadline
      lateCancelBillable: true,
    });

    // 8 confirmed players (0..7), empty waitlist.
    const joined: RsvpMutationResult[] = [];
    for (let i = 0; i < 8; i++) {
      joined.push(
        await joinSession(
          { shortCode: session.shortCode, actor: allPlayers[i] },
          testDb,
        ),
      );
    }

    // Player 0 late-cancels with empty waitlist -> remains billable.
    const lateCancel = await cancelSession(
      { shortCode: session.shortCode, actor: allPlayers[0] },
      testDb,
    );
    expect(lateCancel.status).toBe("cancelled");
    expect(lateCancel.isBillable).toBe(true);
    expect(lateCancel.promotedRsvpId).toBeNull();
    expect(lateCancel.rsvp.replacedByRsvpId).toBeNull();

    // Later, player 8 joins into the open confirmed spot -> rescues player 0!
    const rescueJoin = await joinSession(
      { shortCode: session.shortCode, actor: allPlayers[8] },
      testDb,
    );
    expect(rescueJoin.status).toBe("confirmed");
    expect(rescueJoin.rescuedRsvpId).toBe(joined[0].rsvp.id);
    expect(rescueJoin.eventTypes).toContain("late_cancel_rescued");

    const [rescued] = await testDb
      .select()
      .from(rsvps)
      .where(eq(rsvps.id, joined[0].rsvp.id));
    expect(rescued.status).toBe("cancelled");
    expect(rescued.isBillable).toBe(false);
    expect(rescued.replacedByRsvpId).toBe(rescueJoin.rsvp.id);

    const billableCountRows = await testDb
      .select()
      .from(rsvps)
      .where(
        and(eq(rsvps.sessionId, session.id), eq(rsvps.isBillable, true)),
      );
    expect(billableCountRows).toHaveLength(8);

    const rescueEvents = await testDb
      .select()
      .from(rsvpEvents)
      .where(
        and(
          eq(rsvpEvents.rsvpId, joined[0].rsvp.id),
          eq(rsvpEvents.eventType, "late_cancel_rescued"),
        ),
      );
    expect(rescueEvents).toHaveLength(1);
  });

  it("resets stale replaced_by_rsvp_id, billing_override, and billed_share_ore on rejoin and moves to back of waitlist", async () => {
    const { organiser, allPlayers, session } = await createFixture({
      playerCount: 10,
      capacity: 8,
      freeCancellationOffsetMs: -60 * 60 * 1000,
    });

    // Players 0..7 confirmed, player 8 waitlisted.
    const joined: RsvpMutationResult[] = [];
    for (let i = 0; i < 9; i++) {
      joined.push(
        await joinSession(
          { shortCode: session.shortCode, actor: allPlayers[i] },
          testDb,
        ),
      );
    }

    // Player 0 cancels -> Waitlist #1 (player 8) promoted, player 0 gets replaced_by_rsvp_id.
    const cancelRes = await cancelSession(
      { shortCode: session.shortCode, actor: allPlayers[0] },
      testDb,
    );
    expect(cancelRes.rsvp.replacedByRsvpId).toBe(joined[8].rsvp.id);

    // Organiser sets billing override + simulate stale billed_share_ore on player 0.
    await overrideBilling(
      {
        shortCode: session.shortCode,
        actor: organiser,
        rsvpId: joined[0].rsvp.id,
        override: "waived",
        reason: "Injured before match",
      },
      testDb,
    );
    await testDb
      .update(rsvps)
      .set({ billedShareOre: 12500 })
      .where(eq(rsvps.id, joined[0].rsvp.id));

    // Player 9 joins waitlist ahead of player 0's rejoin.
    const p9Join = await joinSession(
      { shortCode: session.shortCode, actor: allPlayers[9] },
      testDb,
    );
    expect(p9Join.status).toBe("waitlisted");

    // Player 0 rejoins -> full field cleanup + waitlisted BEHIND player 9.
    const oldQueueSeq = joined[0].rsvp.queueSeq;
    const rejoin = await joinSession(
      { shortCode: session.shortCode, actor: allPlayers[0] },
      testDb,
    );
    expect(rejoin.status).toBe("waitlisted");
    expect(rejoin.isBillable).toBe(false);
    expect(rejoin.rsvp.replacedByRsvpId).toBeNull();
    expect(rejoin.rsvp.billingOverride).toBeNull();
    expect(rejoin.rsvp.billingOverrideReason).toBeNull();
    expect(rejoin.rsvp.billingOverrideBy).toBeNull();
    expect(rejoin.rsvp.billedShareOre).toBeNull();
    expect(rejoin.rsvp.cancelledAt).toBeNull();
    expect(rejoin.rsvp.queueSeq).toBeGreaterThan(oldQueueSeq);
    expect(rejoin.rsvp.queueSeq).toBeGreaterThan(p9Join.rsvp.queueSeq);

    const waitlist = await testDb
      .select()
      .from(rsvps)
      .where(
        and(eq(rsvps.sessionId, session.id), eq(rsvps.status, "waitlisted")),
      )
      .orderBy(asc(rsvps.queueSeq));
    expect(waitlist.map((r) => r.playerId)).toEqual([
      allPlayers[9].id,
      allPlayers[0].id,
    ]);
  });

  it("replays duplicate cancel with same idempotencyKey without double-promoting", async () => {
    const { allPlayers, session } = await createFixture({
      playerCount: 10,
      capacity: 8,
    });

    const joined: RsvpMutationResult[] = [];
    for (let i = 0; i < 10; i++) {
      joined.push(
        await joinSession(
          { shortCode: session.shortCode, actor: allPlayers[i] },
          testDb,
        ),
      );
    }

    const key = `cancel-${crypto.randomUUID()}`;
    const first = await cancelSession(
      { shortCode: session.shortCode, actor: allPlayers[0], idempotencyKey: key },
      testDb,
    );
    expect(first.replayed).toBe(false);
    expect(first.promotedRsvpId).toBe(joined[8].rsvp.id);

    const second = await cancelSession(
      { shortCode: session.shortCode, actor: allPlayers[0], idempotencyKey: key },
      testDb,
    );
    expect(second.replayed).toBe(true);
    expect(second.promotedRsvpId).toBe(first.promotedRsvpId);
    expect(second.rsvp.id).toBe(first.rsvp.id);

    // Confirm Waitlist #2 was NOT promoted and only 1 promotion event occurred.
    const [w2] = await testDb
      .select()
      .from(rsvps)
      .where(eq(rsvps.id, joined[9].rsvp.id));
    expect(w2.status).toBe("waitlisted");

    const promoEvents = await testDb
      .select()
      .from(rsvpEvents)
      .where(
        and(
          eq(rsvpEvents.sessionId, session.id),
          eq(rsvpEvents.eventType, "promoted"),
        ),
      );
    expect(promoEvents).toHaveLength(1);
  });

  it("keeps join idempotent on already-confirmed RSVP and preserves queue_seq", async () => {
    const { allPlayers, session } = await createFixture({
      playerCount: 2,
      capacity: 8,
    });

    const first = await joinSession(
      { shortCode: session.shortCode, actor: allPlayers[0] },
      testDb,
    );
    const second = await joinSession(
      { shortCode: session.shortCode, actor: allPlayers[0] },
      testDb,
    );

    expect(second.status).toBe("confirmed");
    expect(second.rsvp.id).toBe(first.rsvp.id);
    expect(second.rsvp.queueSeq).toBe(first.rsvp.queueSeq);
    expect(second.eventTypes).toEqual([]);
  });

  it("blocks regular players from joining after start time (409) while allowing organiser manual add", async () => {
    const { organiser, allPlayers, session } = await createFixture({
      playerCount: 2,
      capacity: 8,
    });
    const player = allPlayers[1];

    // Move startsAt into the past (keeping endsAt after startsAt).
    const pastStart = new Date(Date.now() - 60 * 60 * 1000);
    const futureEnd = new Date(Date.now() + 60 * 60 * 1000);
    await testDb
      .update(sessions)
      .set({ startsAt: pastStart, endsAt: futureEnd })
      .where(eq(sessions.id, session.id));

    await expect(
      joinSession({ shortCode: session.shortCode, actor: player }, testDb),
    ).rejects.toSatisfy(
      (err: unknown) =>
        err instanceof ServiceError &&
        err.statusCode === 409 &&
        err.code === "SESSION_STARTED",
    );

    const addedByAdmin = await joinSession(
      {
        shortCode: session.shortCode,
        actor: organiser,
        playerId: player.id,
      },
      testDb,
    );
    expect(addedByAdmin.status).toBe("confirmed");
    expect(addedByAdmin.rsvp.playerId).toBe(player.id);
  });
});

describe("settlement service", () => {
  it("splits 1,000 SEK across 7 players + 1 host guest in whole kronor, doubles host share, and blocks recalculation after payment (409)", async () => {
    const { groupId, organiser, allPlayers, session } = await createFixture({
      playerCount: 7,
      capacity: 8,
    });

    // 7 member RSVPs + 1 host (+1) guest brought by organiser = 8 spots.
    for (let i = 0; i < 7; i++) {
      const res = await joinSession(
        { shortCode: session.shortCode, actor: allPlayers[i] },
        testDb,
      );
      expect(res.status).toBe("confirmed");
    }
    const guestJoin = await joinSession(
      {
        shortCode: session.shortCode,
        actor: organiser,
        guestName: "Friend Plus One",
      },
      testDb,
    );
    expect(guestJoin.status).toBe("confirmed");

    // 1,000 SEK (100,000 öre) across 2 payers: organiser paid 700 SEK, player 1 paid 300 SEK.
    await testDb.insert(expenses).values([
      {
        sessionId: session.id,
        groupId,
        paidByPlayerId: organiser.id,
        description: "Court booking",
        amountOre: 70000,
      },
      {
        sessionId: session.id,
        groupId,
        paidByPlayerId: allPlayers[1].id,
        description: "Shuttles",
        amountOre: 30000,
      },
    ]);

    const result = await settleSession(
      { shortCode: session.shortCode, actor: organiser },
      testDb,
    );

    expect(result.totalOre).toBe(100000);
    expect(result.unitOre).toBe(100);
    expect(result.sharesByRsvp).toHaveLength(8);
    expect(result.sharesByRsvp.every((s) => s.shareOre === 12500)).toBe(true);
    // Organiser pays double share (self + guest).
    expect(result.sharesByPlayer[organiser.id]).toBe(25000);
    for (let i = 1; i < 7; i++) {
      expect(result.sharesByPlayer[allPlayers[i].id]).toBe(12500);
    }

    // Zero residual öre and zero-sum net balances.
    const totalShares = Object.values(result.sharesByPlayer).reduce(
      (a, b) => a + b,
      0,
    );
    expect(totalShares).toBe(100000);
    const netSum = Object.values(result.netBalances).reduce((a, b) => a + b, 0);
    expect(netSum).toBe(0);

    // Organiser net = 70000 - 25000 = +45000, Player 1 net = 30000 - 12500 = +17500.
    // Players 2..6 net = -12500 each (5 * 12500 = 62500 = 45000 + 17500).
    expect(result.netBalances[organiser.id]).toBe(45000);
    expect(result.netBalances[allPlayers[1].id]).toBe(17500);
    expect(result.transfers.reduce((s, t) => s + t.amountOre, 0)).toBe(62500);

    // Recalculating while all transfers are still 'unpaid' is allowed.
    const recalculated = await settleSession(
      { shortCode: session.shortCode, actor: organiser },
      testDb,
    );
    expect(recalculated.settlements.length).toBe(result.settlements.length);

    // Verify session is locked to 'settled'.
    const [settledSession] = await testDb
      .select()
      .from(sessions)
      .where(eq(sessions.id, session.id));
    expect(settledSession.status).toBe("settled");
    expect(settledSession.settledTotalOre).toBe(100000);

    // Mark one transfer as 'marked_paid'.
    const firstTransfer = recalculated.settlements[0];
    await testDb
      .update(settlements)
      .set({ status: "marked_paid", markedPaidAt: sql`NOW()` })
      .where(eq(settlements.id, firstTransfer.id));

    // Recalculation must now be rejected with HTTP 409.
    await expect(
      settleSession({ shortCode: session.shortCode, actor: organiser }, testDb),
    ).rejects.toSatisfy(
      (err: unknown) => err instanceof ServiceError && err.statusCode === 409,
    );
  });

  it("uses exact öre when total is not divisible by 100", () => {
    const calc = calculateSettlement({
      billableRsvps: [
        { rsvpId: "a", playerId: "p1" },
        { rsvpId: "b", playerId: "p2" },
        { rsvpId: "c", playerId: "p3" },
      ],
      expenses: [{ paidByPlayerId: "p1", amountOre: 10001 }],
    });

    expect(calc.unitOre).toBe(1);
    expect(calc.sharesByRsvp.map((s) => s.shareOre)).toEqual([3334, 3334, 3333]);
    expect(
      Object.values(calc.netBalances).reduce((a, b) => a + b, 0),
    ).toBe(0);
    expect(calc.transfers).toEqual([
      { fromPlayerId: "p2", toPlayerId: "p1", amountOre: 3334 },
      { fromPlayerId: "p3", toPlayerId: "p1", amountOre: 3333 },
    ]);
  });
});
