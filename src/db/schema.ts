import { sql } from "drizzle-orm";
import {
  boolean,
  check,
  foreignKey,
  index,
  integer,
  jsonb,
  pgSequence,
  pgTable,
  text,
  timestamp,
  unique,
  uniqueIndex,
  uuid,
} from "drizzle-orm/pg-core";

export const rsvpQueueSeq = pgSequence("rsvp_queue_seq", {
  startWith: 1,
  increment: 1,
  minValue: 1,
  cache: 1,
});

export const groups = pgTable(
  "groups",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    name: text("name").notNull(),
    slug: text("slug").notNull().unique("groups_slug_unique"),
    defaultVenue: text("default_venue"),
    createdAt: timestamp("created_at", { withTimezone: true })
      .defaultNow()
      .notNull(),
  },
  (table) => [
    check("groups_name_not_empty", sql`btrim(${table.name}) <> ''`),
    check("groups_slug_not_empty", sql`btrim(${table.slug}) <> ''`),
  ],
);

export const players = pgTable(
  "players",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    groupId: uuid("group_id")
      .notNull()
      .references(() => groups.id, { onDelete: "cascade" }),
    name: text("name").notNull(),
    swishPhone: text("swish_phone"),
    role: text("role")
      .$type<"organiser" | "player">()
      .notNull()
      .default("player"),
    claimLocked: boolean("claim_locked").notNull().default(false),
    isActive: boolean("is_active").notNull().default(true),
    createdAt: timestamp("created_at", { withTimezone: true })
      .defaultNow()
      .notNull(),
  },
  (table) => [
    unique("players_id_group_id_unique").on(table.id, table.groupId),
    uniqueIndex("players_group_name_lower_unique").on(
      table.groupId,
      sql`lower(btrim(${table.name}))`,
    ),
    index("players_group_id_idx").on(table.groupId),
    check("players_name_not_empty", sql`btrim(${table.name}) <> ''`),
    check("players_role_check", sql`${table.role} IN ('organiser', 'player')`),
    check(
      "players_swish_phone_format",
      sql`${table.swishPhone} IS NULL OR ${table.swishPhone} ~ '^07[0-9]{8}$'`,
    ),
  ],
);

export const accessTokens = pgTable(
  "access_tokens",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    groupId: uuid("group_id")
      .notNull()
      .references(() => groups.id, { onDelete: "cascade" }),
    playerId: uuid("player_id").notNull(),
    tokenHash: text("token_hash")
      .notNull()
      .unique("access_tokens_token_hash_unique"),
    revokedAt: timestamp("revoked_at", { withTimezone: true }),
    expiresAt: timestamp("expires_at", { withTimezone: true }),
    lastUsedAt: timestamp("last_used_at", { withTimezone: true }),
    createdAt: timestamp("created_at", { withTimezone: true })
      .defaultNow()
      .notNull(),
  },
  (table) => [
    foreignKey({
      name: "access_tokens_player_group_fk",
      columns: [table.playerId, table.groupId],
      foreignColumns: [players.id, players.groupId],
    }).onDelete("cascade"),
    index("access_tokens_player_group_idx").on(table.playerId, table.groupId),
    check(
      "access_tokens_token_hash_sha256",
      sql`${table.tokenHash} ~ '^[0-9a-f]{64}$'`,
    ),
  ],
);

export const sessions = pgTable(
  "sessions",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    groupId: uuid("group_id")
      .notNull()
      .references(() => groups.id, { onDelete: "cascade" }),
    shortCode: text("short_code")
      .notNull()
      .unique("sessions_short_code_unique"),
    title: text("title").notNull(),
    venue: text("venue").notNull(),
    startsAt: timestamp("starts_at", { withTimezone: true }).notNull(),
    endsAt: timestamp("ends_at", { withTimezone: true }).notNull(),
    capacity: integer("capacity").notNull(),
    freeCancellationDeadlineAt: timestamp("free_cancellation_deadline_at", {
      withTimezone: true,
    }).notNull(),
    lateCancelBillable: boolean("late_cancel_billable").notNull().default(true),
    status: text("status")
      .$type<"open" | "settled" | "cancelled">()
      .notNull()
      .default("open"),
    settledTotalOre: integer("settled_total_ore"),
    settledAt: timestamp("settled_at", { withTimezone: true }),
    createdAt: timestamp("created_at", { withTimezone: true })
      .defaultNow()
      .notNull(),
    updatedAt: timestamp("updated_at", { withTimezone: true })
      .defaultNow()
      .notNull(),
  },
  (table) => [
    unique("sessions_id_group_id_unique").on(table.id, table.groupId),
    index("sessions_group_starts_at_idx").on(table.groupId, table.startsAt),
    check("sessions_short_code_not_empty", sql`btrim(${table.shortCode}) <> ''`),
    check("sessions_title_not_empty", sql`btrim(${table.title}) <> ''`),
    check("sessions_venue_not_empty", sql`btrim(${table.venue}) <> ''`),
    check("sessions_capacity_positive", sql`${table.capacity} > 0`),
    check("sessions_time_range_valid", sql`${table.endsAt} > ${table.startsAt}`),
    check(
      "sessions_status_check",
      sql`${table.status} IN ('open', 'settled', 'cancelled')`,
    ),
    check(
      "sessions_settled_total_ore_non_negative",
      sql`${table.settledTotalOre} IS NULL OR ${table.settledTotalOre} >= 0`,
    ),
  ],
);

export const rsvps = pgTable(
  "rsvps",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    sessionId: uuid("session_id").notNull(),
    groupId: uuid("group_id").notNull(),
    playerId: uuid("player_id").notNull(),
    guestName: text("guest_name"),
    status: text("status")
      .$type<"confirmed" | "waitlisted" | "cancelled">()
      .notNull(),
    queueSeq: integer("queue_seq")
      .notNull()
      .default(sql`nextval('rsvp_queue_seq')`),
    isBillable: boolean("is_billable").notNull().default(false),
    replacedByRsvpId: uuid("replaced_by_rsvp_id"),
    billingOverride: text("billing_override").$type<"billable" | "waived">(),
    billingOverrideReason: text("billing_override_reason"),
    billingOverrideBy: uuid("billing_override_by"),
    billedShareOre: integer("billed_share_ore"),
    cancelledAt: timestamp("cancelled_at", { withTimezone: true }),
    createdAt: timestamp("created_at", { withTimezone: true })
      .defaultNow()
      .notNull(),
    updatedAt: timestamp("updated_at", { withTimezone: true })
      .defaultNow()
      .notNull(),
  },
  (table) => [
    foreignKey({
      name: "rsvps_session_group_fk",
      columns: [table.sessionId, table.groupId],
      foreignColumns: [sessions.id, sessions.groupId],
    }).onDelete("cascade"),
    foreignKey({
      name: "rsvps_player_group_fk",
      columns: [table.playerId, table.groupId],
      foreignColumns: [players.id, players.groupId],
    }).onDelete("restrict"),
    foreignKey({
      name: "rsvps_billing_override_by_group_fk",
      columns: [table.billingOverrideBy, table.groupId],
      foreignColumns: [players.id, players.groupId],
    }).onDelete("restrict"),
    foreignKey({
      name: "rsvps_replaced_by_fk",
      columns: [table.replacedByRsvpId],
      foreignColumns: [table.id],
    }).onDelete("set null"),
    uniqueIndex("rsvps_member_unique_idx")
      .on(table.sessionId, table.playerId)
      .where(sql`${table.guestName} IS NULL`),
    uniqueIndex("rsvps_guest_unique_idx")
      .on(table.sessionId, table.playerId, sql`lower(btrim(${table.guestName}))`)
      .where(sql`${table.guestName} IS NOT NULL`),
    index("rsvps_session_status_queue_idx").on(
      table.sessionId,
      table.status,
      table.queueSeq,
    ),
    index("rsvps_rescue_lookup_idx")
      .on(table.sessionId, table.createdAt)
      .where(
        sql`${table.status} = 'cancelled' AND ${table.isBillable} = true AND ${table.replacedByRsvpId} IS NULL AND ${table.billingOverride} IS NULL`,
      ),
    check(
      "rsvps_status_check",
      sql`${table.status} IN ('confirmed', 'waitlisted', 'cancelled')`,
    ),
    check("rsvps_queue_seq_positive", sql`${table.queueSeq} > 0`),
    check(
      "rsvps_guest_name_not_blank",
      sql`${table.guestName} IS NULL OR btrim(${table.guestName}) <> ''`,
    ),
    check(
      "rsvps_replaced_by_not_self",
      sql`${table.replacedByRsvpId} IS NULL OR ${table.replacedByRsvpId} <> ${table.id}`,
    ),
    check(
      "rsvps_billing_override_check",
      sql`${table.billingOverride} IS NULL OR ${table.billingOverride} IN ('billable', 'waived')`,
    ),
    check(
      "rsvps_billing_override_reason_required",
      sql`${table.billingOverride} IS NULL OR (${table.billingOverrideReason} IS NOT NULL AND btrim(${table.billingOverrideReason}) <> '')`,
    ),
    check(
      "rsvps_billed_share_ore_non_negative",
      sql`${table.billedShareOre} IS NULL OR ${table.billedShareOre} >= 0`,
    ),
  ],
);

export const rsvpEvents = pgTable(
  "rsvp_events",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    rsvpId: uuid("rsvp_id")
      .notNull()
      .references(() => rsvps.id, { onDelete: "cascade" }),
    sessionId: uuid("session_id").notNull(),
    groupId: uuid("group_id").notNull(),
    actorPlayerId: uuid("actor_player_id"),
    eventType: text("event_type")
      .$type<
        | "joined_confirmed"
        | "joined_waitlist"
        | "promoted"
        | "cancelled"
        | "rejoined_confirmed"
        | "rejoined_waitlist"
        | "late_cancel_rescued"
        | "billing_override"
      >()
      .notNull(),
    fromStatus: text("from_status").$type<
      "confirmed" | "waitlisted" | "cancelled"
    >(),
    toStatus: text("to_status")
      .$type<"confirmed" | "waitlisted" | "cancelled">()
      .notNull(),
    isBillable: boolean("is_billable").notNull(),
    metadata: jsonb("metadata").$type<Record<string, unknown>>(),
    createdAt: timestamp("created_at", { withTimezone: true })
      .defaultNow()
      .notNull(),
  },
  (table) => [
    foreignKey({
      name: "rsvp_events_session_group_fk",
      columns: [table.sessionId, table.groupId],
      foreignColumns: [sessions.id, sessions.groupId],
    }).onDelete("cascade"),
    foreignKey({
      name: "rsvp_events_actor_group_fk",
      columns: [table.actorPlayerId, table.groupId],
      foreignColumns: [players.id, players.groupId],
    }).onDelete("restrict"),
    index("rsvp_events_rsvp_created_idx").on(table.rsvpId, table.createdAt),
    index("rsvp_events_session_created_idx").on(table.sessionId, table.createdAt),
    check(
      "rsvp_events_event_type_check",
      sql`${table.eventType} IN ('joined_confirmed', 'joined_waitlist', 'promoted', 'cancelled', 'rejoined_confirmed', 'rejoined_waitlist', 'late_cancel_rescued', 'billing_override')`,
    ),
    check(
      "rsvp_events_from_status_check",
      sql`${table.fromStatus} IS NULL OR ${table.fromStatus} IN ('confirmed', 'waitlisted', 'cancelled')`,
    ),
    check(
      "rsvp_events_to_status_check",
      sql`${table.toStatus} IN ('confirmed', 'waitlisted', 'cancelled')`,
    ),
  ],
);

export const expenses = pgTable(
  "expenses",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    sessionId: uuid("session_id").notNull(),
    groupId: uuid("group_id").notNull(),
    paidByPlayerId: uuid("paid_by_player_id").notNull(),
    description: text("description").notNull(),
    amountOre: integer("amount_ore").notNull(),
    voidedAt: timestamp("voided_at", { withTimezone: true }),
    createdAt: timestamp("created_at", { withTimezone: true })
      .defaultNow()
      .notNull(),
  },
  (table) => [
    foreignKey({
      name: "expenses_session_group_fk",
      columns: [table.sessionId, table.groupId],
      foreignColumns: [sessions.id, sessions.groupId],
    }).onDelete("cascade"),
    foreignKey({
      name: "expenses_paid_by_group_fk",
      columns: [table.paidByPlayerId, table.groupId],
      foreignColumns: [players.id, players.groupId],
    }).onDelete("restrict"),
    index("expenses_session_id_idx").on(table.sessionId),
    check(
      "expenses_description_not_empty",
      sql`btrim(${table.description}) <> ''`,
    ),
    check("expenses_amount_ore_positive", sql`${table.amountOre} > 0`),
  ],
);

export const settlements = pgTable(
  "settlements",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    sessionId: uuid("session_id").notNull(),
    groupId: uuid("group_id").notNull(),
    fromPlayerId: uuid("from_player_id").notNull(),
    toPlayerId: uuid("to_player_id").notNull(),
    amountOre: integer("amount_ore").notNull(),
    status: text("status")
      .$type<"unpaid" | "marked_paid" | "confirmed">()
      .notNull()
      .default("unpaid"),
    markedPaidAt: timestamp("marked_paid_at", { withTimezone: true }),
    confirmedAt: timestamp("confirmed_at", { withTimezone: true }),
    createdAt: timestamp("created_at", { withTimezone: true })
      .defaultNow()
      .notNull(),
    updatedAt: timestamp("updated_at", { withTimezone: true })
      .defaultNow()
      .notNull(),
  },
  (table) => [
    foreignKey({
      name: "settlements_session_group_fk",
      columns: [table.sessionId, table.groupId],
      foreignColumns: [sessions.id, sessions.groupId],
    }).onDelete("cascade"),
    foreignKey({
      name: "settlements_from_player_group_fk",
      columns: [table.fromPlayerId, table.groupId],
      foreignColumns: [players.id, players.groupId],
    }).onDelete("restrict"),
    foreignKey({
      name: "settlements_to_player_group_fk",
      columns: [table.toPlayerId, table.groupId],
      foreignColumns: [players.id, players.groupId],
    }).onDelete("restrict"),
    index("settlements_session_id_idx").on(table.sessionId),
    check(
      "settlements_distinct_players",
      sql`${table.fromPlayerId} <> ${table.toPlayerId}`,
    ),
    check("settlements_amount_ore_positive", sql`${table.amountOre} > 0`),
    check(
      "settlements_status_check",
      sql`${table.status} IN ('unpaid', 'marked_paid', 'confirmed')`,
    ),
  ],
);

export const idempotencyKeys = pgTable(
  "idempotency_keys",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    groupId: uuid("group_id")
      .notNull()
      .references(() => groups.id, { onDelete: "cascade" }),
    playerId: uuid("player_id"),
    key: text("key").notNull(),
    endpoint: text("endpoint").notNull(),
    requestHash: text("request_hash").notNull(),
    responseStatus: integer("response_status").notNull(),
    responseBody: jsonb("response_body").$type<unknown>().notNull(),
    createdAt: timestamp("created_at", { withTimezone: true })
      .defaultNow()
      .notNull(),
    expiresAt: timestamp("expires_at", { withTimezone: true }).notNull(),
  },
  (table) => [
    foreignKey({
      name: "idempotency_keys_player_group_fk",
      columns: [table.playerId, table.groupId],
      foreignColumns: [players.id, players.groupId],
    }).onDelete("cascade"),
    unique("idempotency_keys_group_key_unique").on(table.groupId, table.key),
    index("idempotency_keys_expires_at_idx").on(table.expiresAt),
    check("idempotency_keys_key_not_empty", sql`btrim(${table.key}) <> ''`),
    check(
      "idempotency_keys_endpoint_not_empty",
      sql`btrim(${table.endpoint}) <> ''`,
    ),
    check(
      "idempotency_keys_response_status_range",
      sql`${table.responseStatus} >= 100 AND ${table.responseStatus} <= 599`,
    ),
  ],
);

export type Group = typeof groups.$inferSelect;
export type Player = typeof players.$inferSelect;
export type AccessToken = typeof accessTokens.$inferSelect;
export type Session = typeof sessions.$inferSelect;
export type Rsvp = typeof rsvps.$inferSelect;
export type RsvpEvent = typeof rsvpEvents.$inferSelect;
export type Expense = typeof expenses.$inferSelect;
export type Settlement = typeof settlements.$inferSelect;
export type IdempotencyKey = typeof idempotencyKeys.$inferSelect;
