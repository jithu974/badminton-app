import { formatOreForSwish } from "./swish";

function formatStockholmDateTime(date: Date): string {
  const parts = new Intl.DateTimeFormat("en-GB", {
    timeZone: "Europe/Stockholm",
    weekday: "short",
    day: "numeric",
    month: "short",
    hour: "2-digit",
    minute: "2-digit",
    hourCycle: "h23",
  }).formatToParts(date);
  const get = (type: Intl.DateTimeFormatPartTypes) =>
    parts.find((p) => p.type === type)?.value ?? "";
  return `${get("weekday")} ${get("day")} ${get("month")}, ${get("hour")}:${get("minute")}`;
}

function formatSekDisplay(amountOre: number): string {
  return `${formatOreForSwish(amountOre)} kr`;
}

export interface SessionInviteMessageInput {
  title: string;
  venue: string;
  startsAt: Date;
  endsAt: Date;
  capacity: number;
  confirmedCount: number;
  freeCancellationDeadlineAt: Date;
  sessionUrl: string;
}

export function formatSessionInviteMessage(
  input: SessionInviteMessageInput,
): string {
  const startStr = formatStockholmDateTime(input.startsAt);
  const endParts = new Intl.DateTimeFormat("en-GB", {
    timeZone: "Europe/Stockholm",
    hour: "2-digit",
    minute: "2-digit",
    hourCycle: "h23",
  }).formatToParts(input.endsAt);
  const getEnd = (type: Intl.DateTimeFormatPartTypes) =>
    endParts.find((p) => p.type === type)?.value ?? "";
  const endTimeStr = `${getEnd("hour")}:${getEnd("minute")}`;
  const deadlineStr = formatStockholmDateTime(input.freeCancellationDeadlineAt);
  const spotsLeft = Math.max(0, input.capacity - input.confirmedCount);

  return [
    `🏸 ${input.title}`,
    `📅 ${startStr}–${endTimeStr}`,
    `📍 ${input.venue}`,
    `👥 ${input.confirmedCount}/${input.capacity} booked (${spotsLeft} left)`,
    `⏰ Free cancel until: ${deadlineStr}`,
    `👉 RSVP: ${input.sessionUrl}`,
  ].join("\n");
}

export interface WaitlistPromotionMessageInput {
  playerName: string;
  guestName?: string | null;
  title: string;
  venue: string;
  startsAt: Date;
  sessionUrl: string;
}

export function formatWaitlistPromotionMessage(
  input: WaitlistPromotionMessageInput,
): string {
  const label = input.guestName
    ? `${input.playerName} (+1: ${input.guestName})`
    : input.playerName;
  const startStr = formatStockholmDateTime(input.startsAt);

  return [
    `🎉 Spot opened! ${label}, you're IN!`,
    `🏸 ${input.title} — ${startStr}`,
    `📍 ${input.venue}`,
    `👉 Details: ${input.sessionUrl}`,
  ].join("\n");
}

export interface RosterEntry {
  playerName: string;
  guestName?: string | null;
}

export interface TransferSummaryEntry {
  fromName: string;
  toName: string;
  amountOre: number;
  status: "unpaid" | "marked_paid" | "confirmed";
}

export interface RosterAndPaymentMessageInput {
  title: string;
  startsAt: Date;
  capacity: number;
  confirmed: RosterEntry[];
  waitlisted: RosterEntry[];
  cancelledBillable?: RosterEntry[];
  totalOre?: number | null;
  transfers?: TransferSummaryEntry[];
  sessionUrl: string;
}

function formatEntry(entry: RosterEntry): string {
  return entry.guestName
    ? `${entry.playerName} (+1: ${entry.guestName})`
    : entry.playerName;
}

function statusBadge(status: TransferSummaryEntry["status"]): string {
  switch (status) {
    case "confirmed":
      return "✅";
    case "marked_paid":
      return "🟡";
    case "unpaid":
      return "⏳";
  }
}

export function formatRosterAndPaymentMessage(
  input: RosterAndPaymentMessageInput,
): string {
  const lines: string[] = [
    `🏸 ${input.title} — ${formatStockholmDateTime(input.startsAt)}`,
    "",
    `Confirmed (${input.confirmed.length}/${input.capacity}):`,
  ];

  if (input.confirmed.length === 0) {
    lines.push("  (none yet)");
  } else {
    input.confirmed.forEach((entry, idx) => {
      lines.push(`  ${idx + 1}. ${formatEntry(entry)}`);
    });
  }

  if (input.waitlisted.length > 0) {
    lines.push("", `Waitlist (${input.waitlisted.length}):`);
    input.waitlisted.forEach((entry, idx) => {
      lines.push(`  W${idx + 1}. ${formatEntry(entry)}`);
    });
  }

  if (input.cancelledBillable && input.cancelledBillable.length > 0) {
    lines.push("", "Late cancels (billable):");
    input.cancelledBillable.forEach((entry) => {
      lines.push(`  - ${formatEntry(entry)}`);
    });
  }

  if (input.totalOre != null && input.totalOre > 0) {
    lines.push("", `Total cost: ${formatSekDisplay(input.totalOre)}`);
  }

  if (input.transfers && input.transfers.length > 0) {
    lines.push("", "Swish transfers:");
    for (const transfer of input.transfers) {
      lines.push(
        `  ${statusBadge(transfer.status)} ${transfer.fromName} → ${transfer.toName}: ${formatSekDisplay(transfer.amountOre)}`,
      );
    }
  }

  lines.push("", `👉 ${input.sessionUrl}`);

  return lines.join("\n");
}
