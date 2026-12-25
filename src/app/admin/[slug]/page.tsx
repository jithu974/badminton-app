import { and, asc, desc, eq, inArray, isNull } from "drizzle-orm";
import { cookies } from "next/headers";
import Link from "next/link";
import { notFound } from "next/navigation";
import {
  AdminDashboardClient,
  type AdminSessionSummary,
} from "@/components/AdminDashboardClient";
import { db } from "@/db";
import {
  expenses,
  groups,
  players,
  rsvps,
  sessions,
  settlements,
} from "@/db/schema";
import {
  ACCESS_TOKEN_COOKIE_NAME,
  authenticateToken,
} from "@/services/auth";

export const dynamic = "force-dynamic";

export default async function AdminPage(context: {
  params: Promise<{ slug: string }>;
}) {
  const { slug } = await context.params;

  const [group] = await db
    .select()
    .from(groups)
    .where(eq(groups.slug, slug))
    .limit(1);

  if (!group) {
    notFound();
  }

  const cookieStore = await cookies();
  const rawToken = cookieStore.get(ACCESS_TOKEN_COOKIE_NAME)?.value;
  const auth = rawToken ? await authenticateToken(rawToken) : null;

  if (!auth || auth.groupId !== group.id || auth.player.role !== "organiser") {
    return (
      <main className="mx-auto flex min-h-screen max-w-md flex-col justify-center px-4 py-12">
        <div className="rounded-2xl border border-slate-200 bg-white p-6 shadow-sm">
          <h1 className="text-xl font-bold text-slate-900">
            Organiser Access Required
          </h1>
          <p className="mt-2 text-sm text-slate-600">
            Sign in with the organiser claim link for{" "}
            <strong>{group.name}</strong> to manage players, sessions, expenses,
            and settlements.
          </p>
          <Link
            href="/"
            className="mt-4 inline-flex min-h-11 items-center rounded-xl border border-slate-300 px-4 text-sm font-semibold text-slate-800 hover:bg-slate-50"
          >
            Back Home
          </Link>
        </div>
      </main>
    );
  }

  const [groupPlayers, groupSessions] = await Promise.all([
    db
      .select()
      .from(players)
      .where(and(eq(players.groupId, group.id), eq(players.isActive, true)))
      .orderBy(asc(players.name)),
    db
      .select()
      .from(sessions)
      .where(eq(sessions.groupId, group.id))
      .orderBy(desc(sessions.startsAt))
      .limit(20),
  ]);

  const playerMap = new Map(groupPlayers.map((p) => [p.id, p]));
  const sessionIds = groupSessions.map((s) => s.id);

  const [allRsvps, allExpenses, allSettlements] =
    sessionIds.length > 0
      ? await Promise.all([
          db
            .select()
            .from(rsvps)
            .where(inArray(rsvps.sessionId, sessionIds))
            .orderBy(asc(rsvps.queueSeq)),
          db
            .select()
            .from(expenses)
            .where(
              and(
                inArray(expenses.sessionId, sessionIds),
                isNull(expenses.voidedAt),
              ),
            )
            .orderBy(asc(expenses.createdAt)),
          db
            .select()
            .from(settlements)
            .where(inArray(settlements.sessionId, sessionIds))
            .orderBy(asc(settlements.createdAt)),
        ])
      : [[], [], []];

  const serializedSessions: AdminSessionSummary[] = groupSessions.map((s) => ({
    id: s.id,
    shortCode: s.shortCode,
    title: s.title,
    venue: s.venue,
    startsAt: s.startsAt.toISOString(),
    endsAt: s.endsAt.toISOString(),
    capacity: s.capacity,
    freeCancellationDeadlineAt: s.freeCancellationDeadlineAt.toISOString(),
    lateCancelBillable: s.lateCancelBillable,
    status: s.status,
    settledTotalOre: s.settledTotalOre,
    rsvps: allRsvps
      .filter((r) => r.sessionId === s.id)
      .map((r) => ({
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
      })),
    expenses: allExpenses
      .filter((e) => e.sessionId === s.id)
      .map((e) => ({
        id: e.id,
        paidByPlayerId: e.paidByPlayerId,
        paidByPlayerName: playerMap.get(e.paidByPlayerId)?.name ?? "Unknown",
        description: e.description,
        amountOre: e.amountOre,
        createdAt: e.createdAt.toISOString(),
      })),
    settlements: allSettlements
      .filter((st) => st.sessionId === s.id)
      .map((st) => ({
        id: st.id,
        fromPlayerId: st.fromPlayerId,
        fromPlayerName: playerMap.get(st.fromPlayerId)?.name ?? "Unknown",
        toPlayerId: st.toPlayerId,
        toPlayerName: playerMap.get(st.toPlayerId)?.name ?? "Unknown",
        toSwishPhone: playerMap.get(st.toPlayerId)?.swishPhone ?? null,
        amountOre: st.amountOre,
        status: st.status,
        markedPaidAt: st.markedPaidAt ? st.markedPaidAt.toISOString() : null,
        confirmedAt: st.confirmedAt ? st.confirmedAt.toISOString() : null,
      })),
  }));

  return (
    <AdminDashboardClient
      group={{
        id: group.id,
        name: group.name,
        slug: group.slug,
        defaultVenue: group.defaultVenue ?? "",
      }}
      organiserId={auth.player.id}
      initialPlayers={groupPlayers.map((p) => ({
        id: p.id,
        name: p.name,
        swishPhone: p.swishPhone,
        role: p.role,
        claimLocked: p.claimLocked,
      }))}
      initialSessions={serializedSessions}
    />
  );
}
