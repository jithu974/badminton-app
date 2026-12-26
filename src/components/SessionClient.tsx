"use client";

import Link from "next/link";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { ClipboardButton } from "@/components/ClipboardButton";
import {
  formatOreToSek,
  formatStockholmDateTime,
  formatStockholmTime,
  generateIdempotencyKey,
} from "@/lib/format";
import type {
  PaymentInstructionView,
  ProjectedSessionResponse,
  SessionRsvpView,
} from "@/services/session-view";
import {
  formatRosterAndPaymentMessage,
  formatSessionInviteMessage,
  formatWaitlistPromotionMessage,
} from "@/services/whatsapp";

interface SessionClientProps {
  shortCode: string;
  initialData: ProjectedSessionResponse;
  claimToken: string | null;
}

interface PromotionAlert {
  playerName: string;
  guestName: string | null;
  message: string;
}

function SwishPaymentCard({
  instruction,
  busy,
  onMarkPaid,
}: {
  instruction: PaymentInstructionView;
  busy: boolean;
  onMarkPaid: (settlementId: string) => void;
}) {
  const [qrOpen, setQrOpen] = useState(false);
  const [qrLoading, setQrLoading] = useState(false);
  const [qrUrl, setQrUrl] = useState<string | null>(null);
  const [qrError, setQrError] = useState<string | null>(null);
  const qrUrlRef = useRef<string | null>(null);

  useEffect(() => {
    return () => {
      if (qrUrlRef.current) {
        URL.revokeObjectURL(qrUrlRef.current);
      }
    };
  }, []);

  async function toggleQr() {
    if (qrOpen) {
      setQrOpen(false);
      return;
    }
    setQrOpen(true);
    if (qrUrl || !instruction.toSwishPhone) return;

    setQrLoading(true);
    setQrError(null);
    try {
      const res = await fetch("/api/swish-qr", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          payee: instruction.toSwishPhone,
          amountOre: instruction.amountOre,
          message: instruction.message,
        }),
      });
      if (!res.ok) {
        const err = await res.json().catch(() => ({}));
        setQrError(err.error ?? "Could not load Swish QR code.");
        return;
      }
      const svgText = await res.text();
      const blob = new Blob([svgText], { type: "image/svg+xml" });
      const nextUrl = URL.createObjectURL(blob);
      if (qrUrlRef.current) {
        URL.revokeObjectURL(qrUrlRef.current);
      }
      qrUrlRef.current = nextUrl;
      setQrUrl(nextUrl);
    } catch {
      setQrError("Network error while loading QR code.");
    } finally {
      setQrLoading(false);
    }
  }

  return (
    <div className="rounded-xl border border-emerald-200 bg-white p-4 shadow-xs">
      <div className="flex items-start justify-between gap-3">
        <div>
          <p className="text-xs font-medium uppercase tracking-wide text-slate-500">
            Pay {instruction.toPlayerName}
          </p>
          <p className="mt-0.5 text-2xl font-bold tabular-nums text-slate-900">
            {formatOreToSek(instruction.amountOre)}
          </p>
          {instruction.toSwishPhone && (
            <p className="mt-0.5 text-xs tabular-nums text-slate-500">
              Swish: {instruction.toSwishPhone}
            </p>
          )}
        </div>
        <span
          className={
            instruction.status === "confirmed"
              ? "rounded-full bg-emerald-100 px-2.5 py-1 text-xs font-semibold text-emerald-800"
              : instruction.status === "marked_paid"
                ? "rounded-full bg-amber-100 px-2.5 py-1 text-xs font-semibold text-amber-800"
                : "rounded-full bg-slate-100 px-2.5 py-1 text-xs font-semibold text-slate-700"
          }
        >
          {instruction.status === "confirmed"
            ? "Confirmed"
            : instruction.status === "marked_paid"
              ? "Marked paid"
              : "Unpaid"}
        </span>
      </div>

      {instruction.status !== "confirmed" && (
        <div className="mt-4 flex flex-col gap-2">
          {instruction.swishUri && (
            <a
              href={instruction.swishUri}
              className="flex min-h-12 w-full items-center justify-center rounded-xl bg-emerald-700 px-4 text-sm font-semibold text-white transition hover:bg-emerald-800 active:scale-[0.99]"
            >
              Open in Swish
            </a>
          )}

          {instruction.toSwishPhone && (
            <button
              type="button"
              onClick={toggleQr}
              className="flex min-h-11 w-full items-center justify-center rounded-xl border border-slate-300 bg-white px-4 text-sm font-medium text-slate-800 transition hover:bg-slate-50"
            >
              {qrOpen ? "Hide QR Code" : "Show Swish QR Code"}
            </button>
          )}

          {qrOpen && (
            <div className="flex flex-col items-center justify-center rounded-xl border border-slate-200 bg-slate-50 p-4">
              {qrLoading && (
                <p className="text-sm text-slate-500">Loading QR code…</p>
              )}
              {qrError && <p className="text-xs text-rose-600">{qrError}</p>}
              {qrUrl && (
                <img
                  src={qrUrl}
                  alt={`Swish QR code for ${instruction.toPlayerName}`}
                  className="h-52 w-52 rounded-lg bg-white p-2"
                />
              )}
            </div>
          )}

          {instruction.fallback && (
            <ClipboardButton
              text={`${instruction.fallback.phone} ${instruction.fallback.amountSek}`}
              label="Copy Swish Number & Amount"
              copiedLabel="Copied Number & Amount!"
              className="flex min-h-11 w-full items-center justify-center rounded-xl border border-slate-300 bg-slate-50 px-4 text-sm font-medium text-slate-800 transition hover:bg-slate-100"
            />
          )}

          {instruction.status === "unpaid" && (
            <button
              type="button"
              disabled={busy}
              onClick={() => onMarkPaid(instruction.settlementId)}
              className="flex min-h-12 w-full items-center justify-center rounded-xl bg-slate-900 px-4 text-sm font-semibold text-white transition hover:bg-slate-800 disabled:opacity-50"
            >
              I&apos;ve Swished
            </button>
          )}
        </div>
      )}
    </div>
  );
}

export function SessionClient({
  shortCode,
  initialData,
  claimToken,
}: SessionClientProps) {
  const [data, setData] = useState<ProjectedSessionResponse>(initialData);
  const [busy, setBusy] = useState(false);
  const [claimingToken, setClaimingToken] = useState(Boolean(claimToken));
  const [error, setError] = useState<string | null>(null);
  const [guestName, setGuestName] = useState("");
  const [promotionAlert, setPromotionAlert] = useState<PromotionAlert | null>(
    null,
  );
  const [origin, setOrigin] = useState("");
  const [deadlinePassed, setDeadlinePassed] = useState(false);
  const [hasSessionStarted, setHasSessionStarted] = useState(false);
  const claimAttemptedRef = useRef(false);

  useEffect(() => {
    setOrigin(window.location.origin);
  }, []);

  useEffect(() => {
    const updateTimeFlags = () => {
      const nowMs = Date.now();
      setDeadlinePassed(
        nowMs >= new Date(data.session.freeCancellationDeadlineAt).getTime(),
      );
      setHasSessionStarted(nowMs >= new Date(data.session.startsAt).getTime());
    };
    updateTimeFlags();
  }, [data.session.freeCancellationDeadlineAt, data.session.startsAt]);

  const sessionUrl = useMemo(() => {
    return origin ? `${origin}/s/${shortCode}` : `/s/${shortCode}`;
  }, [origin, shortCode]);

  const refresh = useCallback(async () => {
    const res = await fetch(`/api/sessions/${shortCode}`, {
      cache: "no-store",
    });
    if (!res.ok) {
      const err = await res.json().catch(() => ({}));
      throw new Error(err.error ?? "Failed to refresh session");
    }
    const next = (await res.json()) as ProjectedSessionResponse;
    setData(next);
    return next;
  }, [shortCode]);

  useEffect(() => {
    if (!claimToken || claimAttemptedRef.current) return;
    claimAttemptedRef.current = true;

    (async () => {
      try {
        const res = await fetch("/api/auth/claim", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ token: claimToken }),
        });
        const payload = await res.json().catch(() => ({}));
        if (!res.ok) {
          setError(payload.error ?? "Could not redeem claim link.");
        } else {
          window.history.replaceState({}, "", `/s/${shortCode}`);
          await refresh();
        }
      } catch {
        setError("Network error while activating claim link.");
      } finally {
        setClaimingToken(false);
      }
    })();
  }, [claimToken, refresh, shortCode]);

  const confirmedRsvps = useMemo(
    () =>
      data.rsvps
        .filter((r) => r.status === "confirmed")
        .sort((a, b) => a.queueSeq - b.queueSeq),
    [data.rsvps],
  );

  const waitlistedRsvps = useMemo(
    () =>
      data.rsvps
        .filter((r) => r.status === "waitlisted")
        .sort((a, b) => a.queueSeq - b.queueSeq),
    [data.rsvps],
  );

  const cancelledBillableRsvps = useMemo(
    () =>
      data.rsvps.filter(
        (r) =>
          r.status === "cancelled" &&
          (r.billingOverride === "billable" ||
            (r.billingOverride === null && r.isBillable)),
      ),
    [data.rsvps],
  );

  const myMemberRsvp = useMemo<SessionRsvpView | undefined>(() => {
    if (!data.viewer) return undefined;
    return data.rsvps.find(
      (r) => r.playerId === data.viewer!.id && r.guestName === null,
    );
  }, [data.rsvps, data.viewer]);

  const myGuestRsvps = useMemo<SessionRsvpView[]>(() => {
    if (!data.viewer) return [];
    return data.rsvps.filter(
      (r) =>
        r.playerId === data.viewer!.id &&
        r.guestName !== null &&
        r.status !== "cancelled",
    );
  }, [data.rsvps, data.viewer]);

  const unlockedPlayers = useMemo(
    () => data.players.filter((p) => !p.claimLocked),
    [data.players],
  );

  const lockedCount = useMemo(
    () => data.players.filter((p) => p.claimLocked).length,
    [data.players],
  );

  const isMySpotActive =
    myMemberRsvp?.status === "confirmed" ||
    myMemberRsvp?.status === "waitlisted";

  const myIncomingTransfers = useMemo(() => {
    if (!data.viewer) return [];
    return data.settlements.filter((s) => s.toPlayerId === data.viewer!.id);
  }, [data.settlements, data.viewer]);

  const totalIncomingOre = useMemo(
    () => myIncomingTransfers.reduce((sum, s) => sum + s.amountOre, 0),
    [myIncomingTransfers],
  );

  const unpaidIncomingOre = useMemo(
    () =>
      myIncomingTransfers
        .filter((s) => s.status === "unpaid")
        .reduce((sum, s) => sum + s.amountOre, 0),
    [myIncomingTransfers],
  );

  const allIncomingConfirmed =
    myIncomingTransfers.length > 0 &&
    myIncomingTransfers.every((s) => s.status === "confirmed");

  const whatsappUpdateText = useMemo(() => {
    if (
      data.session.status === "open" &&
      confirmedRsvps.length === 0 &&
      waitlistedRsvps.length === 0
    ) {
      return formatSessionInviteMessage({
        title: data.session.title,
        venue: data.session.venue,
        startsAt: new Date(data.session.startsAt),
        endsAt: new Date(data.session.endsAt),
        capacity: data.session.capacity,
        confirmedCount: confirmedRsvps.length,
        freeCancellationDeadlineAt: new Date(
          data.session.freeCancellationDeadlineAt,
        ),
        sessionUrl,
      });
    }

    return formatRosterAndPaymentMessage({
      title: data.session.title,
      startsAt: new Date(data.session.startsAt),
      capacity: data.session.capacity,
      confirmed: confirmedRsvps.map((r) => ({
        playerName: r.playerName,
        guestName: r.guestName,
      })),
      waitlisted: waitlistedRsvps.map((r) => ({
        playerName: r.playerName,
        guestName: r.guestName,
      })),
      cancelledBillable: cancelledBillableRsvps.map((r) => ({
        playerName: r.playerName,
        guestName: r.guestName,
      })),
      totalOre: data.session.settledTotalOre,
      transfers: data.authenticated
        ? data.settlements.map((s) => ({
            fromName: s.fromPlayerName,
            toName: s.toPlayerName,
            amountOre: s.amountOre,
            status: s.status,
          }))
        : undefined,
      sessionUrl,
    });
  }, [
    cancelledBillableRsvps,
    confirmedRsvps,
    data.authenticated,
    data.session,
    data.settlements,
    sessionUrl,
    waitlistedRsvps,
  ]);

  async function handleClaimPlayer(playerId: string) {
    if (!data.session.groupSlug) {
      setError("Group slug missing for claim.");
      return;
    }
    setBusy(true);
    setError(null);
    try {
      const res = await fetch("/api/auth/claim", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          groupSlug: data.session.groupSlug,
          playerId,
        }),
      });
      const payload = await res.json().catch(() => ({}));
      if (!res.ok) {
        setError(payload.error ?? "Could not claim this name.");
        return;
      }
      await refresh();
    } catch {
      setError("Network error while claiming name.");
    } finally {
      setBusy(false);
    }
  }

  async function handleRsvp(params: {
    action: "join" | "cancel";
    guestName?: string | null;
    rsvpId?: string;
  }) {
    setBusy(true);
    setError(null);
    setPromotionAlert(null);

    try {
      const idempotencyKey = generateIdempotencyKey();
      const res = await fetch(`/api/sessions/${shortCode}/rsvp`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          action: params.action,
          idempotencyKey,
          ...(params.guestName !== undefined
            ? { guestName: params.guestName }
            : {}),
          ...(params.rsvpId ? { rsvpId: params.rsvpId } : {}),
        }),
      });
      const payload = await res.json().catch(() => ({}));
      if (!res.ok) {
        setError(payload.error ?? "Could not update RSVP.");
        return;
      }

      const promotedId: string | null = payload.promotedRsvpId ?? null;
      const updated = await refresh();

      if (promotedId) {
        const promotedRsvp = updated.rsvps.find((r) => r.id === promotedId);
        if (promotedRsvp) {
          setPromotionAlert({
            playerName: promotedRsvp.playerName,
            guestName: promotedRsvp.guestName,
            message: formatWaitlistPromotionMessage({
              playerName: promotedRsvp.playerName,
              guestName: promotedRsvp.guestName,
              title: updated.session.title,
              venue: updated.session.venue,
              startsAt: new Date(updated.session.startsAt),
              sessionUrl,
            }),
          });
        }
      }

      if (params.action === "join" && params.guestName) {
        setGuestName("");
      }
    } catch {
      setError("Network error while updating RSVP.");
    } finally {
      setBusy(false);
    }
  }

  async function handleMarkPaid(settlementId: string) {
    setBusy(true);
    setError(null);
    try {
      const res = await fetch(`/api/settlements/${settlementId}`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ status: "marked_paid" }),
      });
      const payload = await res.json().catch(() => ({}));
      if (!res.ok) {
        setError(payload.error ?? "Could not mark transfer as paid.");
        return;
      }
      await refresh();
    } catch {
      setError("Network error while updating payment status.");
    } finally {
      setBusy(false);
    }
  }

  async function handleConfirmReceived(settlementId: string) {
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
        setError(payload.error ?? "Could not confirm payment.");
        return;
      }
      await refresh();
    } catch {
      setError("Network error while confirming payment.");
    } finally {
      setBusy(false);
    }
  }

  const allSessionTransfersConfirmed =
    data.authenticated &&
    data.settlements.length > 0 &&
    data.settlements.every((s) => s.status === "confirmed");

  const myOutgoingAllConfirmed =
    data.myPaymentInstructions.length > 0 &&
    data.myPaymentInstructions.every((i) => i.status === "confirmed") &&
    myIncomingTransfers.length === 0;

  const statusBadge =
    data.session.status === "open"
      ? {
          label: "Open",
          className:
            "rounded-full bg-emerald-100 px-2.5 py-0.5 text-xs font-semibold text-emerald-800",
        }
      : data.session.status === "cancelled"
        ? {
            label: "Cancelled",
            className:
              "rounded-full bg-rose-100 px-2.5 py-0.5 text-xs font-semibold text-rose-800",
          }
        : allSessionTransfersConfirmed
          ? {
              label: "Settled",
              className:
                "rounded-full bg-emerald-100 px-2.5 py-0.5 text-xs font-semibold text-emerald-800",
            }
          : myOutgoingAllConfirmed
            ? {
                label: "Paid",
                className:
                  "rounded-full bg-emerald-100 px-2.5 py-0.5 text-xs font-semibold text-emerald-800",
              }
            : {
                label: "Payment open",
                className:
                  "rounded-full bg-sky-100 px-2.5 py-0.5 text-xs font-semibold text-sky-800",
              };

  return (
    <main className="mx-auto min-h-screen max-w-lg px-4 pb-16 pt-4">
      {/* Header Card */}
      <header className="rounded-2xl border border-slate-200 bg-white p-4 shadow-xs">
        <div className="flex items-start justify-between gap-2">
          <div className="min-w-0">
            <div className="flex flex-wrap items-center gap-2">
              <span className={statusBadge.className}>{statusBadge.label}</span>
              {data.viewer && (
                <span className="truncate text-xs text-slate-500">
                  Signed in as <strong className="text-slate-700">{data.viewer.name}</strong>
                </span>
              )}
            </div>
            <h1 className="mt-1.5 text-xl font-bold tracking-tight text-slate-900">
              {data.session.title}
            </h1>
          </div>

          {data.viewer?.role === "organiser" && data.session.groupSlug && (
            <Link
              href={`/admin/${data.session.groupSlug}`}
              className="shrink-0 rounded-lg border border-slate-200 bg-slate-50 px-2.5 py-1.5 text-xs font-semibold text-slate-700 hover:bg-slate-100"
            >
              Admin
            </Link>
          )}
        </div>

        <dl className="mt-3 space-y-1.5 text-sm text-slate-700">
          <div className="flex items-center gap-2">
            <dt className="sr-only">Date and time</dt>
            <span aria-hidden="true">📅</span>
            <dd className="tabular-nums font-medium">
              {formatStockholmDateTime(data.session.startsAt)}–
              {formatStockholmTime(data.session.endsAt)}
            </dd>
          </div>
          <div className="flex items-center gap-2">
            <dt className="sr-only">Venue</dt>
            <span aria-hidden="true">📍</span>
            <dd>{data.session.venue}</dd>
          </div>
          <div className="flex items-center gap-2">
            <dt className="sr-only">Free cancellation deadline</dt>
            <span aria-hidden="true">⏰</span>
            <dd className="tabular-nums text-xs text-slate-600">
              Free cancel until{" "}
              <strong className={deadlinePassed ? "text-amber-700" : "text-slate-800"}>
                {formatStockholmDateTime(data.session.freeCancellationDeadlineAt)}
              </strong>
              {deadlinePassed && data.session.lateCancelBillable && " (late cancels billable)"}
            </dd>
          </div>
        </dl>

        <div className="mt-4 flex items-center justify-between rounded-xl bg-slate-50 px-3.5 py-2.5">
          <p className="text-sm font-semibold tabular-nums text-slate-900">
            {data.session.confirmedCount}/{data.session.capacity} Confirmed
            {data.session.waitlistCount > 0 &&
              ` · ${data.session.waitlistCount} Waitlist`}
          </p>
          {data.session.settledTotalOre != null && (
            <span className="text-xs font-semibold tabular-nums text-slate-600">
              Total: {formatOreToSek(data.session.settledTotalOre)}
            </span>
          )}
        </div>
      </header>

      {/* Error Banner */}
      {error && (
        <div
          role="alert"
          className="mt-3 rounded-xl border border-rose-200 bg-rose-50 px-4 py-3 text-sm text-rose-800"
        >
          {error}
        </div>
      )}

      {/* Promotion Alert Banner */}
      {promotionAlert && (
        <section className="mt-3 rounded-2xl border border-emerald-300 bg-emerald-50 p-4">
          <p className="text-sm font-semibold text-emerald-900">
            🎉{" "}
            {promotionAlert.guestName
              ? `${promotionAlert.playerName} (+1: ${promotionAlert.guestName})`
              : promotionAlert.playerName}{" "}
            was promoted from the waitlist!
          </p>
          <p className="mt-1 text-xs text-emerald-800">
            Let them know in WhatsApp:
          </p>
          <div className="mt-3 flex gap-2">
            <ClipboardButton
              text={promotionAlert.message}
              label="Copy WhatsApp Alert"
              copiedLabel="Alert Copied!"
              className="flex min-h-11 flex-1 items-center justify-center rounded-xl bg-emerald-700 px-3 text-sm font-semibold text-white hover:bg-emerald-800"
            />
            <a
              href={`https://wa.me/?text=${encodeURIComponent(promotionAlert.message)}`}
              target="_blank"
              rel="noopener noreferrer"
              className="flex min-h-11 items-center justify-center rounded-xl border border-emerald-700 bg-white px-3 text-sm font-semibold text-emerald-800 hover:bg-emerald-100"
            >
              Open WA
            </a>
          </div>
        </section>
      )}

      {/* Token redemption loading */}
      {claimingToken && (
        <section className="mt-3 rounded-2xl border border-slate-200 bg-white p-5 text-center text-sm text-slate-600 shadow-xs">
          Signing you in…
        </section>
      )}

      {/* First-visit Claim Sheet */}
      {!claimingToken && !data.authenticated && (
        <section className="mt-3 rounded-2xl border border-emerald-200 bg-white p-4 shadow-xs">
          <h2 className="text-base font-bold text-slate-900">
            Who are you?
          </h2>
          <p className="mt-1 text-xs text-slate-600">
            Tap your name to claim access on this device. No password needed.
          </p>

          {unlockedPlayers.length > 0 ? (
            <div className="mt-3 grid grid-cols-2 gap-2">
              {unlockedPlayers.map((p) => (
                <button
                  key={p.id}
                  type="button"
                  disabled={busy}
                  onClick={() => handleClaimPlayer(p.id)}
                  className="flex min-h-12 items-center justify-center rounded-xl border border-slate-200 bg-slate-50 px-3 text-sm font-semibold text-slate-900 transition hover:border-emerald-400 hover:bg-emerald-50 active:scale-[0.98] disabled:opacity-50"
                >
                  {p.name}
                </button>
              ))}
            </div>
          ) : (
            <p className="mt-3 rounded-xl bg-slate-50 p-3 text-xs text-slate-600">
              All names are currently locked on devices.
            </p>
          )}

          {lockedCount > 0 && (
            <p className="mt-3 text-xs text-slate-500">
              Don&apos;t see your name? ({lockedCount} locked on another device.) Ask the organiser to tap <strong>Reset Access</strong> for you.
            </p>
          )}
        </section>
      )}

      {/* Primary RSVP Actions */}
      {data.authenticated && data.session.status === "open" && (
        <section className="mt-3 rounded-2xl border border-slate-200 bg-white p-4 shadow-xs">
          <div className="flex flex-col gap-2.5">
            {!isMySpotActive ? (
              !hasSessionStarted || data.viewer?.role === "organiser" ? (
                <button
                  type="button"
                  disabled={busy}
                  onClick={() => handleRsvp({ action: "join" })}
                  className="flex min-h-12 w-full items-center justify-center rounded-xl bg-emerald-700 px-4 text-base font-bold text-white shadow-xs transition hover:bg-emerald-800 active:scale-[0.99] disabled:opacity-50"
                >
                  {data.session.confirmedCount < data.session.capacity
                    ? "Join Session"
                    : "Join Waitlist"}
                </button>
              ) : (
                <p className="rounded-xl bg-slate-50 px-3.5 py-2.5 text-center text-sm text-slate-600">
                  Session has started — joining is closed. Ask the organiser if
                  you need to be added.
                </p>
              )
            ) : (
              <div className="flex flex-col gap-2">
                <div className="flex items-center justify-between rounded-xl bg-emerald-50 px-3.5 py-2.5">
                  <span className="text-sm font-semibold text-emerald-900">
                    {myMemberRsvp?.status === "confirmed"
                      ? "You're confirmed!"
                      : `You're on the waitlist (#${waitlistedRsvps.findIndex((w) => w.id === myMemberRsvp?.id) + 1})`}
                  </span>
                  <button
                    type="button"
                    disabled={busy}
                    onClick={() => handleRsvp({ action: "cancel" })}
                    className="min-h-10 rounded-lg border border-rose-300 bg-white px-3.5 text-sm font-semibold text-rose-700 hover:bg-rose-50 disabled:opacity-50"
                  >
                    Cancel Spot
                  </button>
                </div>
              </div>
            )}

            {/* +1 Guest controls */}
            {(!hasSessionStarted || data.viewer?.role === "organiser") && (
              <form
                onSubmit={(e) => {
                  e.preventDefault();
                  if (!guestName.trim()) return;
                  handleRsvp({ action: "join", guestName: guestName.trim() });
                }}
                className="mt-1 flex gap-2"
              >
                <input
                  type="text"
                  value={guestName}
                  onChange={(e) => setGuestName(e.target.value)}
                  placeholder="+1 Guest name"
                  maxLength={120}
                  className="min-h-11 flex-1 rounded-xl border border-slate-300 bg-white px-3 text-sm text-slate-900 placeholder:text-slate-400 focus:border-emerald-600 focus:outline-none"
                />
                <button
                  type="submit"
                  disabled={busy || !guestName.trim()}
                  className="min-h-11 shrink-0 rounded-xl border border-emerald-700 bg-white px-3.5 text-sm font-semibold text-emerald-800 hover:bg-emerald-50 disabled:opacity-40"
                >
                  Add +1
                </button>
              </form>
            )}

            {myGuestRsvps.length > 0 && (
              <div className="space-y-1.5 pt-1">
                {myGuestRsvps.map((g) => (
                  <div
                    key={g.id}
                    className="flex items-center justify-between rounded-lg bg-slate-50 px-3 py-2 text-xs"
                  >
                    <span className="font-medium text-slate-700">
                      +1 {g.guestName}{" "}
                      <span className="text-slate-500">({g.status})</span>
                    </span>
                    <button
                      type="button"
                      disabled={busy}
                      onClick={() =>
                        handleRsvp({ action: "cancel", rsvpId: g.id })
                      }
                      className="font-semibold text-rose-700 hover:underline disabled:opacity-50"
                    >
                      Cancel
                    </button>
                  </div>
                ))}
              </div>
            )}
          </div>
        </section>
      )}

      {/* Settled Payment Instructions */}
      {data.authenticated && data.session.status === "settled" && (
        <section className="mt-3 space-y-2.5">
          <h2 className="px-1 text-sm font-bold uppercase tracking-wide text-slate-600">
            {myIncomingTransfers.length > 0 &&
            data.myPaymentInstructions.length === 0
              ? "Payments To You"
              : "Your Payment"}
          </h2>

          {myIncomingTransfers.length > 0 && (
            <div className="rounded-xl border border-emerald-200 bg-white p-4 shadow-xs">
              <p className="text-lg font-bold tabular-nums text-slate-900">
                {unpaidIncomingOre > 0
                  ? `You are owed ${formatOreToSek(unpaidIncomingOre)}`
                  : allIncomingConfirmed
                    ? `All payments confirmed (${formatOreToSek(totalIncomingOre)})`
                    : `Payments received (${formatOreToSek(totalIncomingOre)})`}
              </p>

              <ul className="mt-3 divide-y divide-slate-100">
                {myIncomingTransfers.map((transfer) => {
                  const hasPaid =
                    transfer.status === "marked_paid" ||
                    transfer.status === "confirmed";
                  return (
                    <li
                      key={transfer.id}
                      className="flex flex-wrap items-center justify-between gap-2 py-2.5 text-sm"
                    >
                      <span
                        className={
                          hasPaid
                            ? "font-medium text-emerald-900"
                            : "font-medium text-slate-900"
                        }
                      >
                        {hasPaid
                          ? `${transfer.fromPlayerName} paid you ${formatOreToSek(transfer.amountOre)}`
                          : `${transfer.fromPlayerName} owes you ${formatOreToSek(transfer.amountOre)}`}
                      </span>
                      <div className="flex items-center gap-2">
                        <span
                          className={
                            transfer.status === "confirmed"
                              ? "rounded-full bg-emerald-100 px-2 py-0.5 text-xs font-semibold text-emerald-800"
                              : transfer.status === "marked_paid"
                                ? "rounded-full bg-amber-100 px-2 py-0.5 text-xs font-semibold text-amber-800"
                                : "rounded-full bg-slate-100 px-2 py-0.5 text-xs font-semibold text-slate-700"
                          }
                        >
                          {transfer.status === "confirmed"
                            ? "Confirmed"
                            : transfer.status === "marked_paid"
                              ? "Marked paid"
                              : "Unpaid"}
                        </span>
                        {transfer.status === "marked_paid" && (
                          <button
                            type="button"
                            disabled={busy}
                            onClick={() => handleConfirmReceived(transfer.id)}
                            className="rounded-lg bg-emerald-700 px-2.5 py-1 text-xs font-semibold text-white hover:bg-emerald-800 disabled:opacity-50"
                          >
                            Confirm
                          </button>
                        )}
                      </div>
                    </li>
                  );
                })}
              </ul>
            </div>
          )}

          {data.myPaymentInstructions.map((inst) => (
            <SwishPaymentCard
              key={inst.settlementId}
              instruction={inst}
              busy={busy}
              onMarkPaid={handleMarkPaid}
            />
          ))}

          {data.myPaymentInstructions.length === 0 &&
            myIncomingTransfers.length === 0 && (
              <div className="rounded-2xl border border-emerald-200 bg-emerald-50 p-4 text-sm font-medium text-emerald-900">
                You have no outstanding Swish payments for this session.
              </div>
            )}
        </section>
      )}

      {/* Confirmed Roster */}
      <section className="mt-4 rounded-2xl border border-slate-200 bg-white p-4 shadow-xs">
        <h2 className="text-sm font-bold uppercase tracking-wide text-slate-700">
          Confirmed ({confirmedRsvps.length}/{data.session.capacity})
        </h2>
        {confirmedRsvps.length === 0 ? (
          <p className="mt-2 text-sm text-slate-500">No players confirmed yet.</p>
        ) : (
          <ol className="mt-2 divide-y divide-slate-100">
            {confirmedRsvps.map((r, idx) => (
              <li
                key={r.id}
                className="flex items-center justify-between gap-2 py-2.5 text-sm"
              >
                <div className="flex min-w-0 items-center gap-2.5">
                  <span className="w-5 shrink-0 text-xs font-semibold tabular-nums text-slate-400">
                    {idx + 1}.
                  </span>
                  <span className="truncate font-medium text-slate-900">
                    {r.guestName ? `${r.guestName}` : r.playerName}
                  </span>
                  {r.guestName && (
                    <span className="shrink-0 rounded-full bg-indigo-50 px-2 py-0.5 text-[11px] font-semibold text-indigo-700">
                      +1 of {r.playerName}
                    </span>
                  )}
                  {r.billingOverride === "waived" && (
                    <span className="shrink-0 rounded-full bg-slate-100 px-2 py-0.5 text-[11px] font-semibold text-slate-600">
                      Waived
                    </span>
                  )}
                </div>
                {r.billedShareOre != null && (
                  <span className="shrink-0 text-xs font-semibold tabular-nums text-slate-600">
                    {formatOreToSek(r.billedShareOre)}
                  </span>
                )}
              </li>
            ))}
          </ol>
        )}
      </section>

      {/* Waitlist */}
      {waitlistedRsvps.length > 0 && (
        <section className="mt-3 rounded-2xl border border-slate-200 bg-white p-4 shadow-xs">
          <h2 className="text-sm font-bold uppercase tracking-wide text-amber-700">
            Waitlist ({waitlistedRsvps.length})
          </h2>
          <ol className="mt-2 divide-y divide-slate-100">
            {waitlistedRsvps.map((r, idx) => (
              <li
                key={r.id}
                className="flex items-center justify-between gap-2 py-2.5 text-sm"
              >
                <div className="flex min-w-0 items-center gap-2.5">
                  <span className="w-7 shrink-0 text-xs font-bold tabular-nums text-amber-700">
                    #{idx + 1}
                  </span>
                  <span className="truncate font-medium text-slate-900">
                    {r.guestName ? `${r.guestName}` : r.playerName}
                  </span>
                  {r.guestName && (
                    <span className="shrink-0 rounded-full bg-indigo-50 px-2 py-0.5 text-[11px] font-semibold text-indigo-700">
                      +1 of {r.playerName}
                    </span>
                  )}
                </div>
              </li>
            ))}
          </ol>
        </section>
      )}

      {/* Billable Late Cancels */}
      {cancelledBillableRsvps.length > 0 && (
        <section className="mt-3 rounded-2xl border border-amber-200 bg-amber-50 p-4">
          <h2 className="text-sm font-bold uppercase tracking-wide text-amber-900">
            Late Cancels — Billable ({cancelledBillableRsvps.length})
          </h2>
          <ul className="mt-2 space-y-1.5 text-sm text-amber-900">
            {cancelledBillableRsvps.map((r) => (
              <li key={r.id} className="flex items-center justify-between gap-2">
                <span>
                  {r.guestName ? `${r.guestName} (+1 of ${r.playerName})` : r.playerName}
                </span>
                <span className="rounded-full bg-amber-200 px-2 py-0.5 text-[11px] font-semibold text-amber-950">
                  {r.billedShareOre != null
                    ? formatOreToSek(r.billedShareOre)
                    : "Billable"}
                </span>
              </li>
            ))}
          </ul>
        </section>
      )}

      {/* WhatsApp Share / Copy Update (organiser only) */}
      {data.viewer?.role === "organiser" && (
        <section className="mt-4 flex gap-2">
          <a
            href={`https://wa.me/?text=${encodeURIComponent(whatsappUpdateText)}`}
            target="_blank"
            rel="noopener noreferrer"
            className="flex min-h-12 flex-1 items-center justify-center rounded-xl bg-[#25D366] px-4 text-sm font-bold text-slate-950 shadow-xs hover:brightness-95"
          >
            Share on WhatsApp
          </a>
          <ClipboardButton
            text={whatsappUpdateText}
            label="Copy Update"
            copiedLabel="Copied!"
            className="flex min-h-12 shrink-0 items-center justify-center rounded-xl border border-slate-300 bg-white px-4 text-sm font-semibold text-slate-800 hover:bg-slate-50"
          />
        </section>
      )}
    </main>
  );
}
