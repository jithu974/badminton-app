import { describe, expect, it } from "vitest";
import type { Player, Rsvp, Session, Settlement } from "@/db/schema";
import { projectSessionResponse } from "@/services/session-view";
import {
  SWISH_MAX_MESSAGE_LENGTH,
  buildSwishFallback,
  buildSwishPaymentUri,
  formatOreForSwish,
  normalizeSwishPhone,
  truncateSwishMessage,
} from "@/services/swish";
import {
  formatRosterAndPaymentMessage,
  formatSessionInviteMessage,
  formatWaitlistPromotionMessage,
} from "@/services/whatsapp";

describe("swish service", () => {
  it("normalizes Swedish phone formats to 07XXXXXXXX", () => {
    expect(normalizeSwishPhone("+46 70 123 45 67")).toBe("0701234567");
    expect(normalizeSwishPhone("+46701234567")).toBe("0701234567");
    expect(normalizeSwishPhone("0046-73-987-65-43")).toBe("0739876543");
    expect(normalizeSwishPhone("46721234567")).toBe("0721234567");
    expect(normalizeSwishPhone("076-111 22 33")).toBe("0761112233");
  });

  it("rejects invalid Swedish mobile numbers", () => {
    expect(() => normalizeSwishPhone("08123456")).toThrow();
    expect(() => normalizeSwishPhone("070123")).toThrow();
    expect(() => normalizeSwishPhone("+45701234567")).toThrow();
  });

  it("formats integer öre cleanly without floating-point drift", () => {
    expect(formatOreForSwish(12500)).toBe("125");
    expect(formatOreForSwish(12550)).toBe("125.50");
    expect(formatOreForSwish(12505)).toBe("125.05");
    expect(formatOreForSwish(50)).toBe("0.50");
    expect(() => formatOreForSwish(0)).toThrow();
    expect(() => formatOreForSwish(-100)).toThrow();
    expect(() => formatOreForSwish(12.5)).toThrow();
  });

  it("truncates messages to exactly 50 code points and builds valid swish:// URI", () => {
    const longMsg =
      "Solna Badminton Lördag kväll — ÅÄÖ extra lång text som måste klippas här";
    const truncated = truncateSwishMessage(longMsg);
    expect(Array.from(truncated)).toHaveLength(SWISH_MAX_MESSAGE_LENGTH);

    const uri = buildSwishPaymentUri({
      payee: "+46 70 123 45 67",
      amountOre: 12550,
      message: longMsg,
    });
    expect(uri.startsWith("swish://payment?data=")).toBe(true);

    const encoded = uri.slice("swish://payment?data=".length);
    const decoded = JSON.parse(decodeURIComponent(encoded)) as {
      version: number;
      payee: { value: string; editable: boolean };
      amount: { value: number; editable: boolean };
      message: { value: string; editable: boolean };
    };

    expect(decoded.version).toBe(1);
    expect(decoded.payee).toEqual({ value: "0701234567", editable: false });
    expect(decoded.amount).toEqual({ value: 125.5, editable: false });
    expect(decoded.message.value).toBe(truncated);
    expect(Array.from(decoded.message.value)).toHaveLength(50);

    const fallback = buildSwishFallback({
      payee: "+46701234567",
      amountOre: 12500,
      message: "Badminton",
    });
    expect(fallback.phone).toBe("0701234567");
    expect(fallback.amountSek).toBe("125");
    expect(fallback.copyText).toContain("0701234567");
    expect(fallback.copyText).toContain("125 kr");
  });
});

describe("whatsapp service", () => {
  const startsAt = new Date("2026-12-26T09:00:00Z"); // 10:00 CET
  const endsAt = new Date("2026-12-26T11:00:00Z"); // 12:00 CET
  const deadline = new Date("2026-12-25T09:00:00Z");
  const sessionUrl = "https://badminton.example/s/solna-sat1";

  it("formats a new session invite message", () => {
    const msg = formatSessionInviteMessage({
      title: "Saturday Badminton",
      venue: "Solna Badmintonhall",
      startsAt,
      endsAt,
      capacity: 8,
      confirmedCount: 5,
      freeCancellationDeadlineAt: deadline,
      sessionUrl,
    });

    expect(msg).toContain("Saturday Badminton");
    expect(msg).toContain("Solna Badmintonhall");
    expect(msg).toContain("5/8 booked (3 left)");
    expect(msg).toContain("Free cancel until:");
    expect(msg).toContain(sessionUrl);
  });

  it("formats a waitlist promotion alert message", () => {
    const msg = formatWaitlistPromotionMessage({
      playerName: "Anna Bergström",
      guestName: "Karl",
      title: "Saturday Badminton",
      venue: "Solna Badmintonhall",
      startsAt,
      sessionUrl,
    });

    expect(msg).toContain("Anna Bergström (+1: Karl)");
    expect(msg).toContain("you're IN!");
    expect(msg).toContain("Solna Badmintonhall");
    expect(msg).toContain(sessionUrl);
  });

  it("formats a session roster and payment status update message", () => {
    const msg = formatRosterAndPaymentMessage({
      title: "Saturday Badminton",
      startsAt,
      capacity: 8,
      confirmed: [
        { playerName: "Erik" },
        { playerName: "Anna", guestName: "Karl" },
      ],
      waitlisted: [{ playerName: "Johan" }],
      cancelledBillable: [{ playerName: "Maja" }],
      totalOre: 100000,
      transfers: [
        { fromName: "Anna", toName: "Erik", amountOre: 25000, status: "unpaid" },
        { fromName: "Johan", toName: "Erik", amountOre: 12500, status: "marked_paid" },
        { fromName: "Oskar", toName: "Erik", amountOre: 12500, status: "confirmed" },
      ],
      sessionUrl,
    });

    expect(msg).toContain("Confirmed (2/8):");
    expect(msg).toContain("1. Erik");
    expect(msg).toContain("2. Anna (+1: Karl)");
    expect(msg).toContain("W1. Johan");
    expect(msg).toContain("Late cancels (billable):");
    expect(msg).toContain("Maja");
    expect(msg).toContain("Total cost: 1000 kr");
    expect(msg).toContain("⏳ Anna → Erik: 250 kr");
    expect(msg).toContain("🟡 Johan → Erik: 125 kr");
    expect(msg).toContain("✅ Oskar → Erik: 125 kr");
    expect(msg).toContain(sessionUrl);
  });
});

describe("session privacy redaction", () => {
  const now = new Date("2026-12-25T10:00:00Z");
  const session: Session = {
    id: "sess-1",
    groupId: "grp-1",
    shortCode: "solna-sat1",
    title: "Saturday Badminton",
    venue: "Solna Badmintonhall",
    startsAt: new Date("2026-12-26T09:00:00Z"),
    endsAt: new Date("2026-12-26T11:00:00Z"),
    capacity: 8,
    freeCancellationDeadlineAt: new Date("2026-12-25T09:00:00Z"),
    lateCancelBillable: true,
    status: "settled",
    settledTotalOre: 25000,
    settledAt: now,
    createdAt: now,
    updatedAt: now,
  };

  const erik: Player = {
    id: "p-erik",
    groupId: "grp-1",
    name: "Erik",
    swishPhone: "0701234567",
    role: "organiser",
    claimLocked: true,
    isActive: true,
    createdAt: now,
  };

  const anna: Player = {
    id: "p-anna",
    groupId: "grp-1",
    name: "Anna",
    swishPhone: "0739876543",
    role: "player",
    claimLocked: true,
    isActive: true,
    createdAt: now,
  };

  const outsider: Player = {
    id: "p-out",
    groupId: "grp-other",
    name: "Outsider",
    swishPhone: "0721112233",
    role: "organiser",
    claimLocked: true,
    isActive: true,
    createdAt: now,
  };

  const sessionRsvps: Rsvp[] = [
    {
      id: "r-1",
      sessionId: "sess-1",
      groupId: "grp-1",
      playerId: "p-erik",
      guestName: null,
      status: "confirmed",
      queueSeq: 1,
      isBillable: true,
      replacedByRsvpId: null,
      billingOverride: null,
      billingOverrideReason: null,
      billingOverrideBy: null,
      billedShareOre: 12500,
      cancelledAt: null,
      createdAt: now,
      updatedAt: now,
    },
    {
      id: "r-2",
      sessionId: "sess-1",
      groupId: "grp-1",
      playerId: "p-anna",
      guestName: null,
      status: "confirmed",
      queueSeq: 2,
      isBillable: true,
      replacedByRsvpId: null,
      billingOverride: null,
      billingOverrideReason: null,
      billingOverrideBy: null,
      billedShareOre: 12500,
      cancelledAt: null,
      createdAt: now,
      updatedAt: now,
    },
  ];

  const sessionSettlements: Settlement[] = [
    {
      id: "st-1",
      sessionId: "sess-1",
      groupId: "grp-1",
      fromPlayerId: "p-anna",
      toPlayerId: "p-erik",
      amountOre: 12500,
      status: "unpaid",
      markedPaidAt: null,
      confirmedAt: null,
      createdAt: now,
      updatedAt: now,
    },
  ];

  it("omits swish_phone / swishPhone and payment instructions on unauthenticated responses", () => {
    const view = projectSessionResponse({
      session,
      groupPlayers: [erik, anna],
      sessionRsvps,
      sessionExpenses: [],
      sessionSettlements,
      viewer: null,
    });

    const serialized = JSON.stringify(view);
    expect(view.authenticated).toBe(false);
    expect(view.viewer).toBeNull();
    expect(view.settlements).toEqual([]);
    expect(view.myPaymentInstructions).toEqual([]);
    expect(serialized).not.toContain("0701234567");
    expect(serialized).not.toContain("0739876543");
    expect(serialized).not.toContain("swishPhone");
    expect(serialized).not.toContain("swish_phone");
    expect(serialized).not.toContain("swish://");
  });

  it("redacts swish_phone for authenticated users from a different group", () => {
    const view = projectSessionResponse({
      session,
      groupPlayers: [erik, anna],
      sessionRsvps,
      sessionExpenses: [],
      sessionSettlements,
      viewer: outsider,
    });

    const serialized = JSON.stringify(view);
    expect(view.authenticated).toBe(false);
    expect(serialized).not.toContain("0701234567");
    expect(serialized).not.toContain("0739876543");
    expect(serialized).not.toContain("swishPhone");
  });

  it("includes Swish details and own payment instructions for authenticated group members", () => {
    const view = projectSessionResponse({
      session,
      groupPlayers: [erik, anna],
      sessionRsvps,
      sessionExpenses: [],
      sessionSettlements,
      viewer: anna,
    });

    expect(view.authenticated).toBe(true);
    expect(view.players[0]).toMatchObject({
      id: "p-erik",
      swishPhone: "0701234567",
    });
    expect(view.settlements).toHaveLength(1);
    expect(view.settlements[0].toSwishPhone).toBe("0701234567");
    expect(view.myPaymentInstructions).toHaveLength(1);
    expect(view.myPaymentInstructions[0].swishUri).toMatch(
      /^swish:\/\/payment\?data=/,
    );
    expect(view.myPaymentInstructions[0].fallback?.phone).toBe("0701234567");
  });
});
