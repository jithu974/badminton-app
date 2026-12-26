"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { useEffect, useMemo, useState } from "react";
import { ClipboardButton } from "@/components/ClipboardButton";
import {
  formatOreToSek,
  formatStockholmDateTime,
  formatStockholmTime,
  generateIdempotencyKey,
  parseSekToOre,
} from "@/lib/format";
import type {
  ProjectedSessionResponse,
  SessionRsvpView,
  SettlementTransferView,
} from "@/services/session-view";
import {
  formatRosterAndPaymentMessage,
  formatSessionInviteMessage,
} from "@/services/whatsapp";

export interface AdminPlayerItem {
  id: string;
  name: string;
  swishPhone: string | null;
  role: "organiser" | "player";
  claimLocked: boolean;
}

export interface AdminExpenseItem {
  id: string;
  paidByPlayerId: string;
  paidByPlayerName: string;
  description: string;
  amountOre: number;
  createdAt: string;
}

export interface AdminSessionSummary {
  id: string;
  shortCode: string;
  title: string;
  venue: string;
  startsAt: string;
  endsAt: string;
  capacity: number;
  freeCancellationDeadlineAt: string;
  lateCancelBillable: boolean;
  status: "open" | "settled" | "cancelled";
  settledTotalOre: number | null;
  rsvps: SessionRsvpView[];
  expenses: AdminExpenseItem[];
  settlements: SettlementTransferView[];
}

interface AdminDashboardClientProps {
  group: {
    id: string;
    name: string;
    slug: string;
    defaultVenue: string;
  };
  organiserId: string;
  initialPlayers: AdminPlayerItem[];
  initialSessions: AdminSessionSummary[];
}

const DEFAULT_SESSION_DURATION_HOURS = 2;

function formatLocalDateTimeInput(d: Date): string {
  const pad = (n: number) => String(n).padStart(2, "0");
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}T${pad(d.getHours())}:${pad(d.getMinutes())}`;
}

const WEEKDAYS_UPPER = ["SUN", "MON", "TUE", "WED", "THU", "FRI", "SAT"];
const MONTHS_SHORT = [
  "Jan",
  "Feb",
  "Mar",
  "Apr",
  "May",
  "Jun",
  "Jul",
  "Aug",
  "Sep",
  "Oct",
  "Nov",
  "Dec",
];

function getOrdinalSuffix(day: number): string {
  const mod100 = day % 100;
  if (mod100 >= 11 && mod100 <= 13) return "th";
  switch (day % 10) {
    case 1:
      return "st";
    case 2:
      return "nd";
    case 3:
      return "rd";
    default:
      return "th";
  }
}

function parseLocalDateTimeInput(localValue: string): Date | null {
  const match = /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2})$/.exec(localValue);
  if (!match) return null;

  const year = Number(match[1]);
  const month = Number(match[2]) - 1;
  const day = Number(match[3]);
  const hour = Number(match[4]);
  const minute = Number(match[5]);

  const date = new Date(year, month, day, hour, minute, 0, 0);
  return Number.isNaN(date.getTime()) ? null : date;
}

function formatSessionTitleFromLocalDateTime(localValue: string): string | null {
  const date = parseLocalDateTimeInput(localValue);
  if (!date) return null;

  const weekday = WEEKDAYS_UPPER[date.getDay()];
  const day = date.getDate();
  const month = MONTHS_SHORT[date.getMonth()];
  return `${weekday} ${day}${getOrdinalSuffix(day)} ${month}`;
}

function addHoursToLocalDateTime(localValue: string, hours: number): string | null {
  const date = parseLocalDateTimeInput(localValue);
  if (!date) return null;

  date.setTime(date.getTime() + hours * 60 * 60 * 1000);
  return formatLocalDateTimeInput(date);
}

function getDefaultSundayLocalInput(): { startsLocal: string; endsLocal: string } {
  const now = new Date();
  const sun = new Date(now);
  const daysUntilSun = (7 - now.getDay()) % 7 || 7;
  sun.setDate(now.getDate() + daysUntilSun);
  sun.setHours(8, 0, 0, 0);

  const startsLocal = formatLocalDateTimeInput(sun);
  const endsLocal =
    addHoursToLocalDateTime(startsLocal, DEFAULT_SESSION_DURATION_HOURS) ??
    formatLocalDateTimeInput(
      new Date(sun.getTime() + DEFAULT_SESSION_DURATION_HOURS * 60 * 60 * 1000),
    );
  return { startsLocal, endsLocal };
}

export function AdminDashboardClient({
  group,
  organiserId,
  initialPlayers,
  initialSessions,
}: AdminDashboardClientProps) {
  const router = useRouter();
  const [playersList, setPlayersList] =
    useState<AdminPlayerItem[]>(initialPlayers);
  const [sessionsList, setSessionsList] =
    useState<AdminSessionSummary[]>(initialSessions);
  const [selectedCode, setSelectedCode] = useState<string | null>(
    initialSessions[0]?.shortCode ?? null,
  );
  const [notice, setNotice] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  // Create session form state (initialized on client to avoid SSR/timezone hydration mismatch)
  const [sessionTitle, setSessionTitle] = useState("");
  const [sessionVenue, setSessionVenue] = useState(group.defaultVenue);
  const [sessionStarts, setSessionStarts] = useState("");
  const [sessionEnds, setSessionEnds] = useState("");
  const [sessionCapacity, setSessionCapacity] = useState("8");
  const [freeCancelHours, setFreeCancelHours] = useState("24");

  useEffect(() => {
    const defaults = getDefaultSundayLocalInput();
    setSessionStarts(defaults.startsLocal);
    setSessionEnds(defaults.endsLocal);
    setSessionTitle(
      formatSessionTitleFromLocalDateTime(defaults.startsLocal) ??
        "Sunday Badminton",
    );
  }, []);

  // Add player form state
  const [newPlayerName, setNewPlayerName] = useState("");
  const [newPlayerPhone, setNewPlayerPhone] = useState("");

  // Manual RSVP add state
  const [addRsvpPlayerId, setAddRsvpPlayerId] = useState(
    initialPlayers[0]?.id ?? organiserId,
  );
  const [addRsvpGuestName, setAddRsvpGuestName] = useState("");

  // Expense form state
  const [expDesc, setExpDesc] = useState("");
  const [expSek, setExpSek] = useState("");
  const [expPayerId, setExpPayerId] = useState(organiserId);

  // Billing override state
  const [overrideTargetId, setOverrideTargetId] = useState<string | null>(null);
  const [overrideValue, setOverrideValue] = useState<"billable" | "waived">(
    "waived",
  );
  const [overrideReason, setOverrideReason] = useState("");

  const activeSession = useMemo(
    () => sessionsList.find((s) => s.shortCode === selectedCode) ?? null,
    [selectedCode, sessionsList],
  );

  const [sessionBaseUrl, setSessionBaseUrl] = useState("");

  useEffect(() => {
    setSessionBaseUrl(window.location.origin);
  }, []);

  async function refreshSession(shortCode: string) {
    const res = await fetch(`/api/sessions/${shortCode}`, {
      cache: "no-store",
    });
    if (!res.ok) return;
    const view = (await res.json()) as ProjectedSessionResponse;
    setSessionsList((prev) =>
      prev.map((s) =>
        s.shortCode === shortCode
          ? {
              ...s,
              title: view.session.title,
              venue: view.session.venue,
              startsAt: view.session.startsAt,
              endsAt: view.session.endsAt,
              capacity: view.session.capacity,
              freeCancellationDeadlineAt: view.session.freeCancellationDeadlineAt,
              lateCancelBillable: view.session.lateCancelBillable,
              status: view.session.status,
              settledTotalOre: view.session.settledTotalOre,
              rsvps: view.rsvps,
              expenses: view.expenses,
              settlements: view.settlements,
            }
          : s,
      ),
    );
  }

  function showNotice(msg: string) {
    setError(null);
    setNotice(msg);
    setTimeout(() => setNotice((curr) => (curr === msg ? null : curr)), 3500);
  }

  async function handleCreateSession(e: React.FormEvent) {
    e.preventDefault();
    setBusy(true);
    setError(null);
    try {
      const startsAtDate = new Date(sessionStarts);
      const endsAtDate = new Date(sessionEnds);
      const hours = Number(freeCancelHours);
      if (
        Number.isNaN(startsAtDate.getTime()) ||
        Number.isNaN(endsAtDate.getTime())
      ) {
        setError("Please enter valid start and end times.");
        return;
      }
      if (!Number.isFinite(hours) || hours < 0) {
        setError("Free-cancel hours must be 0 or greater.");
        return;
      }
      const deadlineDate = new Date(
        startsAtDate.getTime() - hours * 60 * 60 * 1000,
      );

      const res = await fetch(`/api/groups/${group.slug}/sessions`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          title: sessionTitle.trim(),
          venue: sessionVenue.trim(),
          startsAt: startsAtDate.toISOString(),
          endsAt: endsAtDate.toISOString(),
          capacity: Number(sessionCapacity),
          freeCancellationDeadlineAt: deadlineDate.toISOString(),
          lateCancelBillable: true,
        }),
      });
      const payload = await res.json().catch(() => ({}));
      if (!res.ok) {
        setError(payload.error ?? "Failed to create session.");
        return;
      }

      const s = payload.session;
      const created: AdminSessionSummary = {
        id: s.id,
        shortCode: s.shortCode,
        title: s.title,
        venue: s.venue,
        startsAt: s.startsAt,
        endsAt: s.endsAt,
        capacity: s.capacity,
        freeCancellationDeadlineAt: s.freeCancellationDeadlineAt,
        lateCancelBillable: s.lateCancelBillable,
        status: s.status,
        settledTotalOre: s.settledTotalOre ?? null,
        rsvps: [],
        expenses: [],
        settlements: [],
      };
      setSessionsList((prev) => [created, ...prev]);
      setSelectedCode(created.shortCode);
      showNotice(`Created session "${created.title}" (/s/${created.shortCode})`);
      router.refresh();
    } catch {
      setError("Network error while creating session.");
    } finally {
      setBusy(false);
    }
  }

  async function handleAddPlayer(e: React.FormEvent) {
    e.preventDefault();
    if (!newPlayerName.trim()) return;
    setBusy(true);
    setError(null);
    try {
      const res = await fetch(`/api/groups/${group.slug}/players`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          name: newPlayerName.trim(),
          ...(newPlayerPhone.trim() ? { swishPhone: newPlayerPhone.trim() } : {}),
        }),
      });
      const payload = await res.json().catch(() => ({}));
      if (!res.ok) {
        setError(payload.error ?? "Failed to add player.");
        return;
      }
      const p = payload.player;
      setPlayersList((prev) =>
        [
          ...prev,
          {
            id: p.id,
            name: p.name,
            swishPhone: p.swishPhone,
            role: p.role,
            claimLocked: p.claimLocked,
          },
        ].sort((a, b) => a.name.localeCompare(b.name)),
      );
      setNewPlayerName("");
      setNewPlayerPhone("");
      showNotice(`Added ${p.name} to roster.`);
    } catch {
      setError("Network error while adding player.");
    } finally {
      setBusy(false);
    }
  }

  async function handleResetAccess(player: AdminPlayerItem) {
    setBusy(true);
    setError(null);
    try {
      const res = await fetch(
        `/api/groups/${group.slug}/players/${player.id}/reset-access`,
        { method: "POST" },
      );
      const payload = await res.json().catch(() => ({}));
      if (!res.ok) {
        setError(payload.error ?? "Failed to reset access.");
        return;
      }
      setPlayersList((prev) =>
        prev.map((p) => (p.id === player.id ? { ...p, claimLocked: false } : p)),
      );
      showNotice(
        `Access reset for ${player.name} (${payload.revokedCount ?? 0} token(s) revoked).`,
      );
    } catch {
      setError("Network error while resetting access.");
    } finally {
      setBusy(false);
    }
  }

  async function handleAddPlayerToSession(e: React.FormEvent) {
    e.preventDefault();
    if (!activeSession || !addRsvpPlayerId) return;
    setBusy(true);
    setError(null);
    try {
      const trimmedGuest = addRsvpGuestName.trim();
      const res = await fetch(
        `/api/sessions/${activeSession.shortCode}/rsvp`,
        {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            action: "join",
            playerId: addRsvpPlayerId,
            ...(trimmedGuest ? { guestName: trimmedGuest } : {}),
            idempotencyKey: generateIdempotencyKey(),
          }),
        },
      );
      const payload = await res.json().catch(() => ({}));
      if (!res.ok) {
        setError(payload.error ?? "Failed to add player to session.");
        return;
      }
      const addedName =
        playersList.find((p) => p.id === addRsvpPlayerId)?.name ?? "Player";
      setAddRsvpGuestName("");
      await refreshSession(activeSession.shortCode);
      showNotice(
        trimmedGuest
          ? `Added ${trimmedGuest} (+1 of ${addedName}) — ${payload.status}.`
          : `Added ${addedName} — ${payload.status}.`,
      );
    } catch {
      setError("Network error while adding player to session.");
    } finally {
      setBusy(false);
    }
  }

  async function handleAddExpense(e: React.FormEvent) {
    e.preventDefault();
    if (!activeSession) return;
    const amountOre = parseSekToOre(expSek);
    if (!amountOre) {
      setError("Enter a valid positive SEK amount (e.g. 600 or 249.50).");
      return;
    }
    if (!expDesc.trim()) {
      setError("Enter an expense description.");
      return;
    }

    setBusy(true);
    setError(null);
    try {
      const res = await fetch(
        `/api/sessions/${activeSession.shortCode}/expenses`,
        {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            paidByPlayerId: expPayerId,
            description: expDesc.trim(),
            amountOre,
          }),
        },
      );
      const payload = await res.json().catch(() => ({}));
      if (!res.ok) {
        setError(payload.error ?? "Failed to add expense.");
        return;
      }
      setExpDesc("");
      setExpSek("");
      await refreshSession(activeSession.shortCode);
      showNotice("Expense added.");
    } catch {
      setError("Network error while adding expense.");
    } finally {
      setBusy(false);
    }
  }

  async function handleVoidExpense(expenseId: string) {
    if (!activeSession) return;
    setBusy(true);
    setError(null);
    try {
      const res = await fetch(
        `/api/sessions/${activeSession.shortCode}/expenses/${expenseId}`,
        { method: "DELETE" },
      );
      const payload = await res.json().catch(() => ({}));
      if (!res.ok) {
        setError(payload.error ?? "Failed to void expense.");
        return;
      }
      await refreshSession(activeSession.shortCode);
      showNotice("Expense voided.");
    } catch {
      setError("Network error while voiding expense.");
    } finally {
      setBusy(false);
    }
  }

  async function handleBillingOverride(rsvpId: string) {
    if (!activeSession) return;
    if (!overrideReason.trim()) {
      setError("A reason is required for billing overrides.");
      return;
    }
    setBusy(true);
    setError(null);
    try {
      const res = await fetch(
        `/api/sessions/${activeSession.shortCode}/rsvps/${rsvpId}/billing`,
        {
          method: "PATCH",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            override: overrideValue,
            reason: overrideReason.trim(),
          }),
        },
      );
      const payload = await res.json().catch(() => ({}));
      if (!res.ok) {
        setError(payload.error ?? "Failed to save billing override.");
        return;
      }
      setOverrideTargetId(null);
      setOverrideReason("");
      await refreshSession(activeSession.shortCode);
      showNotice("Billing override saved.");
    } catch {
      setError("Network error while saving billing override.");
    } finally {
      setBusy(false);
    }
  }

  async function handleSettle() {
    if (!activeSession) return;
    setBusy(true);
    setError(null);
    try {
      const res = await fetch(
        `/api/sessions/${activeSession.shortCode}/settle`,
        { method: "POST" },
      );
      const payload = await res.json().catch(() => ({}));
      if (!res.ok) {
        setError(payload.error ?? "Failed to settle session.");
        return;
      }
      await refreshSession(activeSession.shortCode);
      showNotice(
        `Settlement locked (${formatOreToSek(payload.totalOre ?? 0)} across ${payload.sharesByRsvp?.length ?? 0} spots).`,
      );
    } catch {
      setError("Network error while settling session.");
    } finally {
      setBusy(false);
    }
  }

  async function handleConfirmTransfer(settlementId: string) {
    if (!activeSession) return;
    setBusy(true);
    setError(null);
    try {
      const res = await fetch(`/api/settlements/${settlementId}`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ status: "confirmed" }),
      });
      const payload = await res.json().catch(() => ({}));
      if (!res.ok) {
        setError(payload.error ?? "Failed to confirm payment.");
        return;
      }
      await refreshSession(activeSession.shortCode);
      showNotice("Payment confirmed.");
    } catch {
      setError("Network error while confirming payment.");
    } finally {
      setBusy(false);
    }
  }

  async function handleReopenExpenses() {
    if (!activeSession) return;
    const confirmed = window.confirm(
      "Set expenses back to Open? Current settlement transfers will be cleared so you can add missing expenses and recalculate.",
    );
    if (!confirmed) return;

    setBusy(true);
    setError(null);
    try {
      const res = await fetch(`/api/sessions/${activeSession.shortCode}`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ status: "open", resetSettlements: true }),
      });
      const payload = await res.json().catch(() => ({}));
      if (!res.ok) {
        setError(payload.error ?? "Failed to reopen expenses.");
        return;
      }
      await refreshSession(activeSession.shortCode);
      showNotice(
        "Expenses set to Open. Add any missing expenses and recalculate settlement.",
      );
    } catch {
      setError("Network error while reopening expenses.");
    } finally {
      setBusy(false);
    }
  }

  async function handleSessionStatus(status: "open" | "cancelled") {
    if (!activeSession) return;
    setBusy(true);
    setError(null);
    try {
      const res = await fetch(`/api/sessions/${activeSession.shortCode}`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ status }),
      });
      const payload = await res.json().catch(() => ({}));
      if (!res.ok) {
        setError(payload.error ?? "Failed to update session status.");
        return;
      }
      await refreshSession(activeSession.shortCode);
      showNotice(`Session marked ${status}.`);
    } catch {
      setError("Network error while updating session status.");
    } finally {
      setBusy(false);
    }
  }

  const activeTotalExpensesOre = activeSession
    ? activeSession.expenses.reduce((sum, e) => sum + e.amountOre, 0)
    : 0;

  const allTransfersConfirmed =
    activeSession !== null &&
    activeSession.status === "settled" &&
    activeSession.settlements.length > 0 &&
    activeSession.settlements.every((st) => st.status === "confirmed");

  const expensesSettled = allTransfersConfirmed;

  const activeInviteText = activeSession
    ? formatSessionInviteMessage({
        title: activeSession.title,
        venue: activeSession.venue,
        startsAt: new Date(activeSession.startsAt),
        endsAt: new Date(activeSession.endsAt),
        capacity: activeSession.capacity,
        confirmedCount: activeSession.rsvps.filter(
          (r) => r.status === "confirmed",
        ).length,
        freeCancellationDeadlineAt: new Date(
          activeSession.freeCancellationDeadlineAt,
        ),
        sessionUrl: `${sessionBaseUrl}/s/${activeSession.shortCode}`,
      })
    : "";

  const activeRosterText = activeSession
    ? formatRosterAndPaymentMessage({
        title: activeSession.title,
        startsAt: new Date(activeSession.startsAt),
        capacity: activeSession.capacity,
        confirmed: activeSession.rsvps
          .filter((r) => r.status === "confirmed")
          .map((r) => ({ playerName: r.playerName, guestName: r.guestName })),
        waitlisted: activeSession.rsvps
          .filter((r) => r.status === "waitlisted")
          .map((r) => ({ playerName: r.playerName, guestName: r.guestName })),
        cancelledBillable: activeSession.rsvps
          .filter(
            (r) =>
              r.status === "cancelled" &&
              (r.billingOverride === "billable" ||
                (r.billingOverride === null && r.isBillable)),
          )
          .map((r) => ({ playerName: r.playerName, guestName: r.guestName })),
        totalOre: activeSession.settledTotalOre,
        transfers: activeSession.settlements.map((s) => ({
          fromName: s.fromPlayerName,
          toName: s.toPlayerName,
          amountOre: s.amountOre,
          status: s.status,
        })),
        sessionUrl: `${sessionBaseUrl}/s/${activeSession.shortCode}`,
      })
    : "";

  return (
    <main className="mx-auto min-h-screen max-w-2xl px-4 pb-16 pt-4">
      <header className="mb-4 flex items-center justify-between gap-3">
        <div>
          <p className="text-xs font-semibold uppercase tracking-wide text-emerald-700">
            Organiser Admin
          </p>
          <h1 className="text-2xl font-bold tracking-tight text-slate-900">
            {group.name}
          </h1>
        </div>
        {activeSession && (
          <Link
            href={`/s/${activeSession.shortCode}`}
            className="shrink-0 rounded-xl border border-slate-300 bg-white px-3 py-2 text-xs font-semibold text-slate-800 hover:bg-slate-50"
          >
            Open Session ↗
          </Link>
        )}
      </header>

      {error && (
        <div
          role="alert"
          className="mb-3 rounded-xl border border-rose-200 bg-rose-50 px-4 py-3 text-sm text-rose-800"
        >
          {error}
        </div>
      )}

      {notice && (
        <div className="mb-3 rounded-xl border border-emerald-200 bg-emerald-50 px-4 py-3 text-sm font-medium text-emerald-900">
          {notice}
        </div>
      )}

      {/* Session Selector & Management */}
      <section className="rounded-2xl border border-slate-200 bg-white p-4 shadow-xs">
        <div className="flex items-center justify-between gap-2">
          <h2 className="text-base font-bold text-slate-900">Sessions</h2>
          <span className="text-xs text-slate-500">
            {sessionsList.length} total
          </span>
        </div>

        {sessionsList.length === 0 ? (
          <p className="mt-2 text-sm text-slate-500">
            No sessions yet. Create one below.
          </p>
        ) : (
          <div className="mt-3 flex gap-2 overflow-x-auto pb-1">
            {sessionsList.map((s) => (
              <button
                key={s.id}
                type="button"
                onClick={() => {
                  setSelectedCode(s.shortCode);
                  setOverrideTargetId(null);
                  setError(null);
                }}
                className={
                  s.shortCode === selectedCode
                    ? "shrink-0 rounded-xl border border-emerald-700 bg-emerald-700 px-3 py-2 text-left text-xs font-semibold text-white"
                    : "shrink-0 rounded-xl border border-slate-200 bg-slate-50 px-3 py-2 text-left text-xs font-semibold text-slate-700 hover:bg-slate-100"
                }
              >
                <div>{s.title}</div>
                <div className="mt-0.5 tabular-nums opacity-80">
                  {formatStockholmDateTime(s.startsAt)} ·{" "}
                  {s.status === "open"
                    ? "Open"
                    : s.status === "cancelled"
                      ? "Cancelled"
                      : s.settlements.length > 0 &&
                          s.settlements.every((st) => st.status === "confirmed")
                        ? "Settled"
                        : "Payment open"}
                </div>
              </button>
            ))}
          </div>
        )}

        {activeSession && (
          <div className="mt-4 space-y-5 border-t border-slate-100 pt-4">
            {/* Session Summary + Share */}
            <div className="flex flex-wrap items-start justify-between gap-3">
              <div>
                <h3 className="text-lg font-bold text-slate-900">
                  {activeSession.title}
                </h3>
                <p className="text-xs tabular-nums text-slate-600">
                  {formatStockholmDateTime(activeSession.startsAt)}–
                  {formatStockholmTime(activeSession.endsAt)} ·{" "}
                  {activeSession.venue}
                </p>
                <p className="mt-0.5 text-xs text-slate-500">
                  Link:{" "}
                  <Link
                    href={`/s/${activeSession.shortCode}`}
                    className="font-mono font-semibold text-emerald-700 underline"
                  >
                    /s/{activeSession.shortCode}
                  </Link>{" "}
                  · Status:{" "}
                  <strong>
                    {activeSession.status === "open"
                      ? "Open"
                      : activeSession.status === "cancelled"
                        ? "Cancelled"
                        : allTransfersConfirmed
                          ? "Settled"
                          : "Payment open"}
                  </strong>
                </p>
              </div>
              <div className="flex flex-wrap gap-2">
                <ClipboardButton
                  text={activeInviteText}
                  label="Copy Invite"
                  copiedLabel="Copied!"
                  className="min-h-9 rounded-lg border border-slate-300 bg-white px-3 text-xs font-semibold text-slate-800 hover:bg-slate-50"
                />
                <ClipboardButton
                  text={activeRosterText}
                  label="Copy Status"
                  copiedLabel="Copied!"
                  className="min-h-9 rounded-lg bg-[#25D366] px-3 text-xs font-bold text-slate-950 hover:brightness-95"
                />
                {activeSession.status === "open" && (
                  <button
                    type="button"
                    disabled={busy}
                    onClick={() => handleSessionStatus("cancelled")}
                    className="min-h-9 rounded-lg border border-rose-200 bg-rose-50 px-3 text-xs font-semibold text-rose-700 hover:bg-rose-100 disabled:opacity-50"
                  >
                    Cancel Session
                  </button>
                )}
                {activeSession.status === "settled" && (
                  <button
                    type="button"
                    disabled={busy}
                    onClick={handleReopenExpenses}
                    className="min-h-9 rounded-lg border border-amber-300 bg-amber-50 px-3 text-xs font-semibold text-amber-900 hover:bg-amber-100 disabled:opacity-50"
                  >
                    Set to Open
                  </button>
                )}
              </div>
            </div>

            {/* RSVPs & Billing Overrides */}
            <div>
              <h4 className="text-xs font-bold uppercase tracking-wide text-slate-500">
                RSVPs ({activeSession.rsvps.length})
              </h4>

              {activeSession.status === "open" ? (
                <form
                  onSubmit={handleAddPlayerToSession}
                  className="mt-2 flex flex-col gap-2 rounded-xl border border-slate-200 bg-slate-50 p-2.5 sm:flex-row"
                >
                  <select
                    value={addRsvpPlayerId}
                    onChange={(e) => setAddRsvpPlayerId(e.target.value)}
                    className="min-h-10 flex-1 rounded-lg border border-slate-300 bg-white px-2.5 text-xs font-medium text-slate-900 focus:border-emerald-600 focus:outline-none"
                  >
                    {playersList.map((p) => (
                      <option key={p.id} value={p.id}>
                        {p.name}
                      </option>
                    ))}
                  </select>
                  <input
                    type="text"
                    value={addRsvpGuestName}
                    onChange={(e) => setAddRsvpGuestName(e.target.value)}
                    placeholder="Optional +1 guest name"
                    maxLength={120}
                    className="min-h-10 flex-1 rounded-lg border border-slate-300 bg-white px-2.5 text-xs text-slate-900 placeholder:text-slate-400 focus:border-emerald-600 focus:outline-none"
                  />
                  <button
                    type="submit"
                    disabled={busy || !addRsvpPlayerId}
                    className="min-h-10 shrink-0 rounded-lg bg-emerald-700 px-3 text-xs font-semibold text-white hover:bg-emerald-800 disabled:opacity-50"
                  >
                    Add Player
                  </button>
                </form>
              ) : (
                activeSession.status === "settled" && (
                  <p className="mt-1.5 text-xs text-slate-500">
                    Session is settled. Click <strong>Set to Open</strong> in
                    Expenses to add more players and recalculate.
                  </p>
                )
              )}

              {activeSession.rsvps.length === 0 ? (
                <p className="mt-1.5 text-xs text-slate-500">No RSVPs yet.</p>
              ) : (
                <div className="mt-2 divide-y divide-slate-100 rounded-xl border border-slate-200">
                  {activeSession.rsvps.map((r) => {
                    const effectiveBillable =
                      r.billingOverride === "billable" ||
                      (r.billingOverride === null && r.isBillable);
                    const isEditing = overrideTargetId === r.id;

                    return (
                      <div key={r.id} className="p-3 text-sm">
                        <div className="flex flex-wrap items-center justify-between gap-2">
                          <div className="min-w-0">
                            <span className="font-medium text-slate-900">
                              {r.guestName
                                ? `${r.guestName} (+1 of ${r.playerName})`
                                : r.playerName}
                            </span>
                            <div className="mt-0.5 flex flex-wrap items-center gap-1.5 text-[11px]">
                              <span
                                className={
                                  r.status === "confirmed"
                                    ? "rounded-full bg-emerald-100 px-2 py-0.5 font-semibold text-emerald-800"
                                    : r.status === "waitlisted"
                                      ? "rounded-full bg-amber-100 px-2 py-0.5 font-semibold text-amber-800"
                                      : "rounded-full bg-slate-200 px-2 py-0.5 font-semibold text-slate-700"
                                }
                              >
                                {r.status}
                              </span>
                              <span
                                className={
                                  effectiveBillable
                                    ? "rounded-full bg-sky-100 px-2 py-0.5 font-semibold text-sky-800"
                                    : "rounded-full bg-slate-100 px-2 py-0.5 font-semibold text-slate-600"
                                }
                              >
                                {effectiveBillable ? "Billable" : "Not billed"}
                              </span>
                              {r.billingOverride && (
                                <span className="text-slate-500">
                                  (override: {r.billingOverride} —{" "}
                                  {r.billingOverrideReason})
                                </span>
                              )}
                              {r.billedShareOre != null && (
                                <span className="font-semibold tabular-nums text-slate-700">
                                  {formatOreToSek(r.billedShareOre)}
                                </span>
                              )}
                            </div>
                          </div>

                          {activeSession.status !== "settled" && (
                            <button
                              type="button"
                              onClick={() => {
                                if (isEditing) {
                                  setOverrideTargetId(null);
                                  setOverrideReason("");
                                } else {
                                  setOverrideTargetId(r.id);
                                  setOverrideValue(
                                    effectiveBillable ? "waived" : "billable",
                                  );
                                  setOverrideReason(
                                    r.billingOverrideReason ?? "",
                                  );
                                }
                              }}
                              className="rounded-lg border border-slate-200 bg-slate-50 px-2.5 py-1 text-xs font-semibold text-slate-700 hover:bg-slate-100"
                            >
                              {isEditing ? "Close" : "Override"}
                            </button>
                          )}
                        </div>

                        {isEditing && (
                          <div className="mt-2.5 flex flex-col gap-2 rounded-lg bg-slate-50 p-2.5">
                            <div className="flex gap-2">
                              <button
                                type="button"
                                onClick={() => setOverrideValue("waived")}
                                className={
                                  overrideValue === "waived"
                                    ? "min-h-9 flex-1 rounded-lg bg-slate-900 text-xs font-semibold text-white"
                                    : "min-h-9 flex-1 rounded-lg border border-slate-300 bg-white text-xs font-semibold text-slate-700"
                                }
                              >
                                Waived
                              </button>
                              <button
                                type="button"
                                onClick={() => setOverrideValue("billable")}
                                className={
                                  overrideValue === "billable"
                                    ? "min-h-9 flex-1 rounded-lg bg-slate-900 text-xs font-semibold text-white"
                                    : "min-h-9 flex-1 rounded-lg border border-slate-300 bg-white text-xs font-semibold text-slate-700"
                                }
                              >
                                Billable
                              </button>
                            </div>
                            <input
                              type="text"
                              value={overrideReason}
                              onChange={(e) => setOverrideReason(e.target.value)}
                              placeholder="Required reason (e.g. injured, guest comp)"
                              className="min-h-10 rounded-lg border border-slate-300 bg-white px-3 text-xs focus:border-emerald-600 focus:outline-none"
                            />
                            <button
                              type="button"
                              disabled={busy || !overrideReason.trim()}
                              onClick={() => handleBillingOverride(r.id)}
                              className="min-h-9 rounded-lg bg-emerald-700 text-xs font-semibold text-white hover:bg-emerald-800 disabled:opacity-50"
                            >
                              Save Override
                            </button>
                          </div>
                        )}
                      </div>
                    );
                  })}
                </div>
              )}
            </div>

            {/* Expenses */}
            <div>
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div className="flex items-center gap-2">
                  <h4 className="text-xs font-bold uppercase tracking-wide text-slate-500">
                    Expenses
                  </h4>
                  <span
                    className={
                      expensesSettled
                        ? "rounded-full bg-emerald-100 px-2 py-0.5 text-[11px] font-semibold text-emerald-800"
                        : "rounded-full bg-slate-100 px-2 py-0.5 text-[11px] font-semibold text-slate-600"
                    }
                  >
                    {expensesSettled ? "Settled" : "Open"}
                  </span>
                </div>
                <div className="flex items-center gap-2">
                  <span className="text-xs font-bold tabular-nums text-slate-700">
                    Total: {formatOreToSek(activeTotalExpensesOre)}
                  </span>
                  {expensesSettled && (
                    <button
                      type="button"
                      disabled={busy}
                      onClick={handleReopenExpenses}
                      className="rounded-lg border border-amber-300 bg-amber-50 px-2.5 py-1 text-xs font-semibold text-amber-900 hover:bg-amber-100 disabled:opacity-50"
                    >
                      Set to Open
                    </button>
                  )}
                </div>
              </div>

              <div className={expensesSettled ? "opacity-60" : ""}>
                {activeSession.expenses.length > 0 && (
                  <ul className="mt-2 divide-y divide-slate-100 rounded-xl border border-slate-200">
                    {activeSession.expenses.map((exp) => (
                      <li
                        key={exp.id}
                        className="flex items-center justify-between gap-2 px-3 py-2.5 text-sm"
                      >
                        <div className="min-w-0">
                          <p className="truncate font-medium text-slate-900">
                            {exp.description}
                          </p>
                          <p className="text-xs text-slate-500">
                            Paid by {exp.paidByPlayerName}
                          </p>
                        </div>
                        <div className="flex shrink-0 items-center gap-3">
                          <span className="font-semibold tabular-nums text-slate-900">
                            {formatOreToSek(exp.amountOre)}
                          </span>
                          <button
                            type="button"
                            disabled={busy || expensesSettled}
                            onClick={() => handleVoidExpense(exp.id)}
                            className="text-xs font-semibold text-rose-700 hover:underline disabled:cursor-not-allowed disabled:opacity-50"
                          >
                            Void
                          </button>
                        </div>
                      </li>
                    ))}
                  </ul>
                )}

                <fieldset disabled={busy || expensesSettled} className="mt-2.5 space-y-2">
                  <form onSubmit={handleAddExpense} className="space-y-2">
                    <div className="flex gap-2">
                      <button
                        type="button"
                        onClick={() => {
                          setExpDesc("Court booking");
                          if (!expSek) setExpSek("800");
                        }}
                        className="rounded-lg border border-slate-300 bg-slate-50 px-2.5 py-1.5 text-xs font-semibold text-slate-700 hover:bg-slate-100 disabled:cursor-not-allowed"
                      >
                        + Court booking
                      </button>
                      <button
                        type="button"
                        onClick={() => {
                          setExpDesc("Shuttles");
                          if (!expSek) setExpSek("200");
                        }}
                        className="rounded-lg border border-slate-300 bg-slate-50 px-2.5 py-1.5 text-xs font-semibold text-slate-700 hover:bg-slate-100 disabled:cursor-not-allowed"
                      >
                        + Shuttles
                      </button>
                    </div>

                    <div className="grid grid-cols-1 gap-2 sm:grid-cols-3">
                      <input
                        type="text"
                        value={expDesc}
                        onChange={(e) => setExpDesc(e.target.value)}
                        placeholder="Description"
                        className="min-h-11 rounded-xl border border-slate-300 px-3 text-sm focus:border-emerald-600 focus:outline-none disabled:cursor-not-allowed disabled:bg-slate-100"
                      />
                      <input
                        type="text"
                        inputMode="decimal"
                        value={expSek}
                        onChange={(e) => setExpSek(e.target.value)}
                        placeholder="Amount (SEK)"
                        className="min-h-11 rounded-xl border border-slate-300 px-3 text-sm tabular-nums focus:border-emerald-600 focus:outline-none disabled:cursor-not-allowed disabled:bg-slate-100"
                      />
                      <select
                        value={expPayerId}
                        onChange={(e) => setExpPayerId(e.target.value)}
                        className="min-h-11 rounded-xl border border-slate-300 bg-white px-3 text-sm focus:border-emerald-600 focus:outline-none disabled:cursor-not-allowed disabled:bg-slate-100"
                      >
                        {playersList.map((p) => (
                          <option key={p.id} value={p.id}>
                            {p.name}
                          </option>
                        ))}
                      </select>
                    </div>

                    <button
                      type="submit"
                      className="flex min-h-11 w-full items-center justify-center rounded-xl border border-slate-900 bg-white text-sm font-semibold text-slate-900 hover:bg-slate-50 disabled:cursor-not-allowed disabled:opacity-50"
                    >
                      Add Expense
                    </button>
                  </form>
                </fieldset>
              </div>
            </div>

            {/* Settle Button & Transfer Table */}
            <div>
              <button
                type="button"
                disabled={
                  busy || activeSession.status === "cancelled" || expensesSettled
                }
                onClick={handleSettle}
                className="flex min-h-12 w-full items-center justify-center rounded-xl bg-slate-900 px-4 text-sm font-bold text-white hover:bg-slate-800 disabled:cursor-not-allowed disabled:opacity-50"
              >
                {activeSession.status === "settled"
                  ? "Recalculate Settlement"
                  : "Calculate & Lock Settlement"}
              </button>
              {expensesSettled && (
                <p className="mt-1.5 text-center text-xs text-slate-500">
                  All payments confirmed. Click <strong>Set to Open</strong> in
                  Expenses to add missing items and recalculate.
                </p>
              )}

              {activeSession.settlements.length > 0 && (
                <div className="mt-3 overflow-hidden rounded-xl border border-slate-200">
                  <table className="w-full text-left text-xs">
                    <thead className="bg-slate-50 text-slate-500">
                      <tr>
                        <th className="px-3 py-2 font-semibold">Transfer</th>
                        <th className="px-3 py-2 font-semibold">Amount</th>
                        <th className="px-3 py-2 font-semibold">Status</th>
                        <th className="px-3 py-2 text-right font-semibold">
                          Action
                        </th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-slate-100">
                      {activeSession.settlements.map((st) => (
                        <tr key={st.id}>
                          <td className="px-3 py-2.5 font-medium text-slate-900">
                            {st.fromPlayerName} → {st.toPlayerName}
                          </td>
                          <td className="px-3 py-2.5 font-semibold tabular-nums text-slate-900">
                            {formatOreToSek(st.amountOre)}
                          </td>
                          <td className="px-3 py-2.5">
                            <span
                              className={
                                st.status === "confirmed"
                                  ? "rounded-full bg-emerald-100 px-2 py-0.5 font-semibold text-emerald-800"
                                  : st.status === "marked_paid"
                                    ? "rounded-full bg-amber-100 px-2 py-0.5 font-semibold text-amber-800"
                                    : "rounded-full bg-slate-100 px-2 py-0.5 font-semibold text-slate-700"
                              }
                            >
                              {st.status}
                            </span>
                          </td>
                          <td className="px-3 py-2.5 text-right">
                            {st.status !== "confirmed" ? (
                              <button
                                type="button"
                                disabled={busy}
                                onClick={() => handleConfirmTransfer(st.id)}
                                className="rounded-lg bg-emerald-700 px-2.5 py-1.5 font-semibold text-white hover:bg-emerald-800 disabled:opacity-50"
                              >
                                Confirm Paid
                              </button>
                            ) : (
                              <span className="text-emerald-700">✓ Done</span>
                            )}
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              )}
            </div>
          </div>
        )}
      </section>

      {/* Create Session */}
      <section className="mt-4 rounded-2xl border border-slate-200 bg-white p-4 shadow-xs">
        <h2 className="text-base font-bold text-slate-900">
          Create Session
        </h2>
        <form onSubmit={handleCreateSession} className="mt-3 space-y-2.5">
          <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
            <label className="block text-xs font-medium text-slate-600">
              Starts
              <input
                type="datetime-local"
                required
                value={sessionStarts}
                onChange={(e) => {
                  const nextStarts = e.target.value;
                  setSessionStarts(nextStarts);
                  const nextEnds = addHoursToLocalDateTime(
                    nextStarts,
                    DEFAULT_SESSION_DURATION_HOURS,
                  );
                  if (nextEnds) {
                    setSessionEnds(nextEnds);
                  }
                  const nextTitle =
                    formatSessionTitleFromLocalDateTime(nextStarts);
                  if (nextTitle) {
                    setSessionTitle(nextTitle);
                  }
                }}
                className="mt-1 min-h-11 w-full rounded-xl border border-slate-300 px-3 text-sm text-slate-900 tabular-nums focus:border-emerald-600 focus:outline-none"
              />
            </label>
            <label className="block text-xs font-medium text-slate-600">
              Ends
              <input
                type="datetime-local"
                required
                value={sessionEnds}
                onChange={(e) => setSessionEnds(e.target.value)}
                className="mt-1 min-h-11 w-full rounded-xl border border-slate-300 px-3 text-sm text-slate-900 tabular-nums focus:border-emerald-600 focus:outline-none"
              />
            </label>
          </div>
          <div className="grid grid-cols-2 gap-2">
            <label className="block text-xs font-medium text-slate-600">
              Capacity
              <input
                type="number"
                min={1}
                max={100}
                required
                value={sessionCapacity}
                onChange={(e) => setSessionCapacity(e.target.value)}
                className="mt-1 min-h-11 w-full rounded-xl border border-slate-300 px-3 text-sm text-slate-900 tabular-nums focus:border-emerald-600 focus:outline-none"
              />
            </label>
            <label className="block text-xs font-medium text-slate-600">
              Free-cancel hours before
              <input
                type="number"
                min={0}
                required
                value={freeCancelHours}
                onChange={(e) => setFreeCancelHours(e.target.value)}
                className="mt-1 min-h-11 w-full rounded-xl border border-slate-300 px-3 text-sm text-slate-900 tabular-nums focus:border-emerald-600 focus:outline-none"
              />
            </label>
          </div>
          <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
            <label className="block text-xs font-medium text-slate-600">
              Title
              <input
                type="text"
                required
                value={sessionTitle}
                onChange={(e) => setSessionTitle(e.target.value)}
                className="mt-1 min-h-11 w-full rounded-xl border border-slate-300 px-3 text-sm text-slate-900 focus:border-emerald-600 focus:outline-none"
              />
            </label>
            <label className="block text-xs font-medium text-slate-600">
              Venue
              <input
                type="text"
                required
                value={sessionVenue}
                onChange={(e) => setSessionVenue(e.target.value)}
                className="mt-1 min-h-11 w-full rounded-xl border border-slate-300 px-3 text-sm text-slate-900 focus:border-emerald-600 focus:outline-none"
              />
            </label>
          </div>
          <button
            type="submit"
            disabled={busy}
            className="flex min-h-12 w-full items-center justify-center rounded-xl bg-emerald-700 px-4 text-sm font-bold text-white hover:bg-emerald-800 disabled:opacity-50"
          >
            Create Session
          </button>
        </form>
      </section>

      {/* Group Roster Manager */}
      <section className="mt-4 rounded-2xl border border-slate-200 bg-white p-4 shadow-xs">
        <h2 className="text-base font-bold text-slate-900">
          Group Roster ({playersList.length})
        </h2>

        <form
          onSubmit={handleAddPlayer}
          className="mt-3 flex flex-col gap-2 sm:flex-row"
        >
          <input
            type="text"
            required
            value={newPlayerName}
            onChange={(e) => setNewPlayerName(e.target.value)}
            placeholder="Player name"
            className="min-h-11 flex-1 rounded-xl border border-slate-300 px-3 text-sm focus:border-emerald-600 focus:outline-none"
          />
          <input
            type="tel"
            value={newPlayerPhone}
            onChange={(e) => setNewPlayerPhone(e.target.value)}
            placeholder="Swish (07XXXXXXXX)"
            className="min-h-11 flex-1 rounded-xl border border-slate-300 px-3 text-sm tabular-nums focus:border-emerald-600 focus:outline-none"
          />
          <button
            type="submit"
            disabled={busy || !newPlayerName.trim()}
            className="min-h-11 shrink-0 rounded-xl bg-slate-900 px-4 text-sm font-semibold text-white hover:bg-slate-800 disabled:opacity-50"
          >
            Add
          </button>
        </form>

        <ul className="mt-3 divide-y divide-slate-100 rounded-xl border border-slate-200">
          {playersList.map((p) => (
            <li
              key={p.id}
              className="flex items-center justify-between gap-2 px-3 py-2.5 text-sm"
            >
              <div className="min-w-0">
                <p className="truncate font-medium text-slate-900">
                  {p.name}{" "}
                  {p.role === "organiser" && (
                    <span className="rounded bg-emerald-100 px-1.5 py-0.5 text-[10px] font-bold uppercase text-emerald-800">
                      Organiser
                    </span>
                  )}
                </p>
                <p className="text-xs tabular-nums text-slate-500">
                  {p.swishPhone ?? "No Swish number"} ·{" "}
                  {p.claimLocked ? "Claimed" : "Unlocked"}
                </p>
              </div>
              <button
                type="button"
                disabled={busy}
                onClick={() => handleResetAccess(p)}
                className="shrink-0 rounded-lg border border-slate-300 bg-white px-2.5 py-1.5 text-xs font-semibold text-slate-700 hover:bg-slate-50 disabled:opacity-50"
              >
                Reset Access
              </button>
            </li>
          ))}
        </ul>
      </section>
    </main>
  );
}
