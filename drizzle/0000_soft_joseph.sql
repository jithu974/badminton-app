CREATE SEQUENCE "public"."rsvp_queue_seq" INCREMENT BY 1 MINVALUE 1 MAXVALUE 9223372036854775807 START WITH 1 CACHE 1;--> statement-breakpoint
CREATE TABLE "access_tokens" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"group_id" uuid NOT NULL,
	"player_id" uuid NOT NULL,
	"token_hash" text NOT NULL,
	"revoked_at" timestamp with time zone,
	"expires_at" timestamp with time zone,
	"last_used_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "access_tokens_token_hash_unique" UNIQUE("token_hash"),
	CONSTRAINT "access_tokens_token_hash_sha256" CHECK ("access_tokens"."token_hash" ~ '^[0-9a-f]{64}$')
);
--> statement-breakpoint
CREATE TABLE "expenses" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"session_id" uuid NOT NULL,
	"group_id" uuid NOT NULL,
	"paid_by_player_id" uuid NOT NULL,
	"description" text NOT NULL,
	"amount_ore" integer NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "expenses_description_not_empty" CHECK (btrim("expenses"."description") <> ''),
	CONSTRAINT "expenses_amount_ore_positive" CHECK ("expenses"."amount_ore" > 0)
);
--> statement-breakpoint
CREATE TABLE "groups" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"name" text NOT NULL,
	"slug" text NOT NULL,
	"default_venue" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "groups_slug_unique" UNIQUE("slug"),
	CONSTRAINT "groups_name_not_empty" CHECK (btrim("groups"."name") <> ''),
	CONSTRAINT "groups_slug_not_empty" CHECK (btrim("groups"."slug") <> '')
);
--> statement-breakpoint
CREATE TABLE "idempotency_keys" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"group_id" uuid NOT NULL,
	"player_id" uuid,
	"key" text NOT NULL,
	"endpoint" text NOT NULL,
	"request_hash" text NOT NULL,
	"response_status" integer NOT NULL,
	"response_body" jsonb NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"expires_at" timestamp with time zone NOT NULL,
	CONSTRAINT "idempotency_keys_group_key_unique" UNIQUE("group_id","key"),
	CONSTRAINT "idempotency_keys_key_not_empty" CHECK (btrim("idempotency_keys"."key") <> ''),
	CONSTRAINT "idempotency_keys_endpoint_not_empty" CHECK (btrim("idempotency_keys"."endpoint") <> ''),
	CONSTRAINT "idempotency_keys_response_status_range" CHECK ("idempotency_keys"."response_status" >= 100 AND "idempotency_keys"."response_status" <= 599)
);
--> statement-breakpoint
CREATE TABLE "players" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"group_id" uuid NOT NULL,
	"name" text NOT NULL,
	"swish_phone" text,
	"role" text DEFAULT 'player' NOT NULL,
	"claim_locked" boolean DEFAULT false NOT NULL,
	"is_active" boolean DEFAULT true NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "players_id_group_id_unique" UNIQUE("id","group_id"),
	CONSTRAINT "players_name_not_empty" CHECK (btrim("players"."name") <> ''),
	CONSTRAINT "players_role_check" CHECK ("players"."role" IN ('organiser', 'player')),
	CONSTRAINT "players_swish_phone_format" CHECK ("players"."swish_phone" IS NULL OR "players"."swish_phone" ~ '^07[0-9]{8}$')
);
--> statement-breakpoint
CREATE TABLE "rsvp_events" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"rsvp_id" uuid NOT NULL,
	"session_id" uuid NOT NULL,
	"group_id" uuid NOT NULL,
	"actor_player_id" uuid,
	"event_type" text NOT NULL,
	"from_status" text,
	"to_status" text NOT NULL,
	"is_billable" boolean NOT NULL,
	"metadata" jsonb,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "rsvp_events_event_type_check" CHECK ("rsvp_events"."event_type" IN ('joined_confirmed', 'joined_waitlist', 'promoted', 'cancelled', 'rejoined_confirmed', 'rejoined_waitlist', 'late_cancel_rescued', 'billing_override')),
	CONSTRAINT "rsvp_events_from_status_check" CHECK ("rsvp_events"."from_status" IS NULL OR "rsvp_events"."from_status" IN ('confirmed', 'waitlisted', 'cancelled')),
	CONSTRAINT "rsvp_events_to_status_check" CHECK ("rsvp_events"."to_status" IN ('confirmed', 'waitlisted', 'cancelled'))
);
--> statement-breakpoint
CREATE TABLE "rsvps" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"session_id" uuid NOT NULL,
	"group_id" uuid NOT NULL,
	"player_id" uuid NOT NULL,
	"guest_name" text,
	"status" text NOT NULL,
	"queue_seq" integer DEFAULT nextval('rsvp_queue_seq') NOT NULL,
	"is_billable" boolean DEFAULT false NOT NULL,
	"replaced_by_rsvp_id" uuid,
	"billing_override" text,
	"billing_override_reason" text,
	"billing_override_by" uuid,
	"billed_share_ore" integer,
	"cancelled_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "rsvps_status_check" CHECK ("rsvps"."status" IN ('confirmed', 'waitlisted', 'cancelled')),
	CONSTRAINT "rsvps_queue_seq_positive" CHECK ("rsvps"."queue_seq" > 0),
	CONSTRAINT "rsvps_guest_name_not_blank" CHECK ("rsvps"."guest_name" IS NULL OR btrim("rsvps"."guest_name") <> ''),
	CONSTRAINT "rsvps_replaced_by_not_self" CHECK ("rsvps"."replaced_by_rsvp_id" IS NULL OR "rsvps"."replaced_by_rsvp_id" <> "rsvps"."id"),
	CONSTRAINT "rsvps_billing_override_check" CHECK ("rsvps"."billing_override" IS NULL OR "rsvps"."billing_override" IN ('billable', 'waived')),
	CONSTRAINT "rsvps_billing_override_reason_required" CHECK ("rsvps"."billing_override" IS NULL OR ("rsvps"."billing_override_reason" IS NOT NULL AND btrim("rsvps"."billing_override_reason") <> '')),
	CONSTRAINT "rsvps_billed_share_ore_non_negative" CHECK ("rsvps"."billed_share_ore" IS NULL OR "rsvps"."billed_share_ore" >= 0)
);
--> statement-breakpoint
CREATE TABLE "sessions" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"group_id" uuid NOT NULL,
	"short_code" text NOT NULL,
	"title" text NOT NULL,
	"venue" text NOT NULL,
	"starts_at" timestamp with time zone NOT NULL,
	"ends_at" timestamp with time zone NOT NULL,
	"capacity" integer NOT NULL,
	"free_cancellation_deadline_at" timestamp with time zone NOT NULL,
	"late_cancel_billable" boolean DEFAULT true NOT NULL,
	"status" text DEFAULT 'open' NOT NULL,
	"settled_total_ore" integer,
	"settled_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "sessions_short_code_unique" UNIQUE("short_code"),
	CONSTRAINT "sessions_id_group_id_unique" UNIQUE("id","group_id"),
	CONSTRAINT "sessions_short_code_not_empty" CHECK (btrim("sessions"."short_code") <> ''),
	CONSTRAINT "sessions_title_not_empty" CHECK (btrim("sessions"."title") <> ''),
	CONSTRAINT "sessions_venue_not_empty" CHECK (btrim("sessions"."venue") <> ''),
	CONSTRAINT "sessions_capacity_positive" CHECK ("sessions"."capacity" > 0),
	CONSTRAINT "sessions_time_range_valid" CHECK ("sessions"."ends_at" > "sessions"."starts_at"),
	CONSTRAINT "sessions_status_check" CHECK ("sessions"."status" IN ('open', 'settled', 'cancelled')),
	CONSTRAINT "sessions_settled_total_ore_non_negative" CHECK ("sessions"."settled_total_ore" IS NULL OR "sessions"."settled_total_ore" >= 0)
);
--> statement-breakpoint
CREATE TABLE "settlements" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"session_id" uuid NOT NULL,
	"group_id" uuid NOT NULL,
	"from_player_id" uuid NOT NULL,
	"to_player_id" uuid NOT NULL,
	"amount_ore" integer NOT NULL,
	"status" text DEFAULT 'unpaid' NOT NULL,
	"marked_paid_at" timestamp with time zone,
	"confirmed_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "settlements_distinct_players" CHECK ("settlements"."from_player_id" <> "settlements"."to_player_id"),
	CONSTRAINT "settlements_amount_ore_positive" CHECK ("settlements"."amount_ore" > 0),
	CONSTRAINT "settlements_status_check" CHECK ("settlements"."status" IN ('unpaid', 'marked_paid', 'confirmed'))
);
--> statement-breakpoint
ALTER TABLE "access_tokens" ADD CONSTRAINT "access_tokens_group_id_groups_id_fk" FOREIGN KEY ("group_id") REFERENCES "public"."groups"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "access_tokens" ADD CONSTRAINT "access_tokens_player_group_fk" FOREIGN KEY ("player_id","group_id") REFERENCES "public"."players"("id","group_id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "expenses" ADD CONSTRAINT "expenses_session_group_fk" FOREIGN KEY ("session_id","group_id") REFERENCES "public"."sessions"("id","group_id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "expenses" ADD CONSTRAINT "expenses_paid_by_group_fk" FOREIGN KEY ("paid_by_player_id","group_id") REFERENCES "public"."players"("id","group_id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "idempotency_keys" ADD CONSTRAINT "idempotency_keys_group_id_groups_id_fk" FOREIGN KEY ("group_id") REFERENCES "public"."groups"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "idempotency_keys" ADD CONSTRAINT "idempotency_keys_player_group_fk" FOREIGN KEY ("player_id","group_id") REFERENCES "public"."players"("id","group_id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "players" ADD CONSTRAINT "players_group_id_groups_id_fk" FOREIGN KEY ("group_id") REFERENCES "public"."groups"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "rsvp_events" ADD CONSTRAINT "rsvp_events_rsvp_id_rsvps_id_fk" FOREIGN KEY ("rsvp_id") REFERENCES "public"."rsvps"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "rsvp_events" ADD CONSTRAINT "rsvp_events_session_group_fk" FOREIGN KEY ("session_id","group_id") REFERENCES "public"."sessions"("id","group_id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "rsvp_events" ADD CONSTRAINT "rsvp_events_actor_group_fk" FOREIGN KEY ("actor_player_id","group_id") REFERENCES "public"."players"("id","group_id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "rsvps" ADD CONSTRAINT "rsvps_session_group_fk" FOREIGN KEY ("session_id","group_id") REFERENCES "public"."sessions"("id","group_id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "rsvps" ADD CONSTRAINT "rsvps_player_group_fk" FOREIGN KEY ("player_id","group_id") REFERENCES "public"."players"("id","group_id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "rsvps" ADD CONSTRAINT "rsvps_billing_override_by_group_fk" FOREIGN KEY ("billing_override_by","group_id") REFERENCES "public"."players"("id","group_id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "rsvps" ADD CONSTRAINT "rsvps_replaced_by_fk" FOREIGN KEY ("replaced_by_rsvp_id") REFERENCES "public"."rsvps"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "sessions" ADD CONSTRAINT "sessions_group_id_groups_id_fk" FOREIGN KEY ("group_id") REFERENCES "public"."groups"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "settlements" ADD CONSTRAINT "settlements_session_group_fk" FOREIGN KEY ("session_id","group_id") REFERENCES "public"."sessions"("id","group_id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "settlements" ADD CONSTRAINT "settlements_from_player_group_fk" FOREIGN KEY ("from_player_id","group_id") REFERENCES "public"."players"("id","group_id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "settlements" ADD CONSTRAINT "settlements_to_player_group_fk" FOREIGN KEY ("to_player_id","group_id") REFERENCES "public"."players"("id","group_id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "access_tokens_player_group_idx" ON "access_tokens" USING btree ("player_id","group_id");--> statement-breakpoint
CREATE INDEX "expenses_session_id_idx" ON "expenses" USING btree ("session_id");--> statement-breakpoint
CREATE INDEX "idempotency_keys_expires_at_idx" ON "idempotency_keys" USING btree ("expires_at");--> statement-breakpoint
CREATE UNIQUE INDEX "players_group_name_lower_unique" ON "players" USING btree ("group_id",lower(btrim("name")));--> statement-breakpoint
CREATE INDEX "players_group_id_idx" ON "players" USING btree ("group_id");--> statement-breakpoint
CREATE INDEX "rsvp_events_rsvp_created_idx" ON "rsvp_events" USING btree ("rsvp_id","created_at");--> statement-breakpoint
CREATE INDEX "rsvp_events_session_created_idx" ON "rsvp_events" USING btree ("session_id","created_at");--> statement-breakpoint
CREATE UNIQUE INDEX "rsvps_member_unique_idx" ON "rsvps" USING btree ("session_id","player_id") WHERE "rsvps"."guest_name" IS NULL;--> statement-breakpoint
CREATE UNIQUE INDEX "rsvps_guest_unique_idx" ON "rsvps" USING btree ("session_id","player_id",lower(btrim("guest_name"))) WHERE "rsvps"."guest_name" IS NOT NULL;--> statement-breakpoint
CREATE INDEX "rsvps_session_status_queue_idx" ON "rsvps" USING btree ("session_id","status","queue_seq");--> statement-breakpoint
CREATE INDEX "rsvps_rescue_lookup_idx" ON "rsvps" USING btree ("session_id","created_at") WHERE "rsvps"."status" = 'cancelled' AND "rsvps"."is_billable" = true AND "rsvps"."replaced_by_rsvp_id" IS NULL AND "rsvps"."billing_override" IS NULL;--> statement-breakpoint
CREATE INDEX "sessions_group_starts_at_idx" ON "sessions" USING btree ("group_id","starts_at");--> statement-breakpoint
CREATE INDEX "settlements_session_id_idx" ON "settlements" USING btree ("session_id");