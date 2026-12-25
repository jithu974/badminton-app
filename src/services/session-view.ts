import { asc, eq, isNull, and } from "drizzle-orm";
import { db as defaultDb, type Database } from "@/db";
import {
  expenses,
  groups,
  players,
  rsvps,
  sessions,
  settlements,
  type Expense,
  type Player,
  type Rsvp,
  type Session,
  type Settlement,
} from "@/db/schema";
import { ServiceError } from "./errors";
import {
  buildSwishFallback,
  buildSwishPaymentUri,
  type SwishFallback,
} from "./swish";

export interface PublicPlayerView {
  id: string;
  name: string;
  role: "organiser" | "player";
  claimLocked: boolean;
}

export interface MemberPlayerView extends PublicPlayerView {
  swishPhone: string | null;
}

export interface SessionRsvpView {
  id: string;
  playerId: string;
  playerName: string;
  guestName: string | null;
  status: "confirmed" | "waitlisted" | "cancelled";
  queueSeq: number;
  isBillable: boolean;
  replacedByRsvpId: string | null;
  billingOverride: "billable" | "waived" | null;
  billingOverrideReason: string | null;
  billedShareOre: number | null;
  cancelledAt: string | null;
}

export interface SettlementTransferView {
  id: string;
  fromPlayerId: string;
  fromPlayerName: string;
  toPlayerId: string;
  toPlayerName: string;
  toSwishPhone: string | null;
  amountOre: number;
  status: "unpaid" | "marked_paid" | "confirmed";
  markedPaidAt: string | null;
  confirmedAt: string | null;
}

export interface PaymentInstructionView {
  settlementId: string;
  toPlayerId: string;
  toPlayerName: string;
  toSwishPhone: string | null;
  amountOre: number;
  status: "unpaid" | "marked_paid" | "confirmed";
  message: string;
  swishUri: string | null;
  fallback: SwishFallback | null;
}

export interface ProjectedSessionResponse {
  session: {
    id: string;
    groupId: string;
    groupSlug?: string;
    shortCode: string;
    title: string;
    venue: string;
    startsAt: string;
    endsAt: string;
    capacity: number;
    confirmedCount: number;
    waitlistCount: number;
    freeCancellationDeadlineAt: string;
    lateCancelBillable: boolean;
    status: "open" | "settled" | "cancelled";
    settledTotalOre: number | null;
    settledAt: string | null;
  };
  authenticated: boolean;
  viewer: MemberPlayerView | null;
  players: Array<PublicPlayerView | MemberPlayerView>;
  rsvps: SessionRsvpView[];
  expenses: Array<{
    id: string;
    paidByPlayerId: string;
    paidByPlayerName: string;
    description: string;
    amountOre: number;
    createdAt: string;
  }>;
  settlements: SettlementTransferView[];
  myPaymentInstructions: PaymentInstructionView[];
}

export function projectSessionResponse(input: {
  session: Session;
  groupSlug?: string;
  groupPlayers: Player[];
  sessionRsvps: Rsvp[];
  sessionExpenses: Expense[];
  sessionSettlements: Settlement[];
  viewer: Player | null;
}): ProjectedSessionResponse {
  const isMember =
    input.viewer !== null && input.viewer.groupId === input.session.groupId;

  const playerMap = new Map<string, Player>();
  for (const p of input.groupPlayers) {
    playerMap.set(p.id, p);
  }

  const confirmedCount = input.sessionRsvps.filter(
    (r) => r.status === "confirmed",
  ).length;
  const waitlistCount = input.sessionRsvps.filter(
    (r) => r.status === "waitlisted",
  ).length;

  const projectedPlayers: Array<PublicPlayerView | MemberPlayerView> =
    input.groupPlayers.map((p) => {
      const base: PublicPlayerView = {
        id: p.id,
        name: p.name,
        role: p.role,
        claimLocked: p.claimLocked,
      };
      // Strictly omit swishPhone for unauthenticated or cross-group viewers.
      if (!isMember) {
        return base;
      }
      return {
        ...base,
        swishPhone: p.swishPhone,
      };
    });

  const projectedRsvps: SessionRsvpView[] = input.sessionRsvps.map((r) => ({
    id: r.id,
    playerId: r.playerId,
    playerName: playerMap.get(r.playerId)?.name ?? "Unknown",
    guestName: r.guestName,
    status: r.status,
    queueSeq: r.queueSeq,
    isBillable: r.isBillable,
    replacedByRsvpId: r.replacedByRsvpId,
    billingOverride: r.billingOverride,
    billingOverrideReason: r.billingOverrideReason,
    billedShareOre: r.billedShareOre,
    cancelledAt: r.cancelledAt ? r.cancelledAt.toISOString() : null,
  }));

  const projectedExpenses = isMember
    ? input.sessionExpenses
        .filter((e) => e.voidedAt === null)
        .map((e) => ({
          id: e.id,
          paidByPlayerId: e.paidByPlayerId,
          paidByPlayerName: playerMap.get(e.paidByPlayerId)?.name ?? "Unknown",
          description: e.description,
          amountOre: e.amountOre,
          createdAt: e.createdAt.toISOString(),
        }))
    : [];

  const projectedSettlements: SettlementTransferView[] = isMember
    ? input.sessionSettlements.map((s) => ({
        id: s.id,
        fromPlayerId: s.fromPlayerId,
        fromPlayerName: playerMap.get(s.fromPlayerId)?.name ?? "Unknown",
        toPlayerId: s.toPlayerId,
        toPlayerName: playerMap.get(s.toPlayerId)?.name ?? "Unknown",
        toSwishPhone: playerMap.get(s.toPlayerId)?.swishPhone ?? null,
        amountOre: s.amountOre,
        status: s.status,
        markedPaidAt: s.markedPaidAt ? s.markedPaidAt.toISOString() : null,
        confirmedAt: s.confirmedAt ? s.confirmedAt.toISOString() : null,
      }))
    : [];

  const myPaymentInstructions: PaymentInstructionView[] =
    isMember && input.viewer
      ? input.sessionSettlements
          .filter((s) => s.fromPlayerId === input.viewer!.id)
          .map((s) => {
            const creditor = playerMap.get(s.toPlayerId);
            const toSwishPhone = creditor?.swishPhone ?? null;
            const message = `${input.session.title} (${input.session.shortCode})`;
            const canBuildSwish = Boolean(toSwishPhone);

            return {
              settlementId: s.id,
              toPlayerId: s.toPlayerId,
              toPlayerName: creditor?.name ?? "Unknown",
              toSwishPhone,
              amountOre: s.amountOre,
              status: s.status,
              message,
              swishUri: canBuildSwish
                ? buildSwishPaymentUri({
                    payee: toSwishPhone!,
                    amountOre: s.amountOre,
                    message,
                  })
                : null,
              fallback: canBuildSwish
                ? buildSwishFallback({
                    payee: toSwishPhone!,
                    amountOre: s.amountOre,
                    message,
                  })
                : null,
            };
          })
      : [];

  return {
    session: {
      id: input.session.id,
      groupId: input.session.groupId,
      ...(input.groupSlug ? { groupSlug: input.groupSlug } : {}),
      shortCode: input.session.shortCode,
      title: input.session.title,
      venue: input.session.venue,
      startsAt: input.session.startsAt.toISOString(),
      endsAt: input.session.endsAt.toISOString(),
      capacity: input.session.capacity,
      confirmedCount,
      waitlistCount,
      freeCancellationDeadlineAt:
        input.session.freeCancellationDeadlineAt.toISOString(),
      lateCancelBillable: input.session.lateCancelBillable,
      status: input.session.status,
      settledTotalOre: input.session.settledTotalOre,
      settledAt: input.session.settledAt
        ? input.session.settledAt.toISOString()
        : null,
    },
    authenticated: isMember,
    viewer:
      isMember && input.viewer
        ? {
            id: input.viewer.id,
            name: input.viewer.name,
            role: input.viewer.role,
            claimLocked: input.viewer.claimLocked,
            swishPhone: input.viewer.swishPhone,
          }
        : null,
    players: projectedPlayers,
    rsvps: projectedRsvps,
    expenses: projectedExpenses,
    settlements: projectedSettlements,
    myPaymentInstructions,
  };
}

export async function getSessionViewByCode(
  shortCode: string,
  viewer: Player | null,
  db: Database = defaultDb,
): Promise<ProjectedSessionResponse> {
  const [row] = await db
    .select({
      session: sessions,
      groupSlug: groups.slug,
    })
    .from(sessions)
    .innerJoin(groups, eq(groups.id, sessions.groupId))
    .where(eq(sessions.shortCode, shortCode))
    .limit(1);

  if (!row) {
    throw new ServiceError("SESSION_NOT_FOUND", 404, "Session not found");
  }
  const { session, groupSlug } = row;

  const isMember = viewer !== null && viewer.groupId === session.groupId;

  const [groupPlayers, sessionRsvps, sessionExpenses, sessionSettlements] =
    await Promise.all([
      db
        .select()
        .from(players)
        .where(
          and(
            eq(players.groupId, session.groupId),
            eq(players.isActive, true),
          ),
        )
        .orderBy(asc(players.name)),
      db
        .select()
        .from(rsvps)
        .where(eq(rsvps.sessionId, session.id))
        .orderBy(asc(rsvps.queueSeq)),
      isMember
        ? db
            .select()
            .from(expenses)
            .where(
              and(
                eq(expenses.sessionId, session.id),
                isNull(expenses.voidedAt),
              ),
            )
            .orderBy(asc(expenses.createdAt))
        : Promise.resolve([]),
      isMember
        ? db
            .select()
            .from(settlements)
            .where(eq(settlements.sessionId, session.id))
            .orderBy(asc(settlements.createdAt))
        : Promise.resolve([]),
    ]);

  return projectSessionResponse({
    session,
    groupSlug,
    groupPlayers,
    sessionRsvps,
    sessionExpenses,
    sessionSettlements,
    viewer,
  });
}
