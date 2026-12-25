# Badminton Manager MVP — Workspace Rules

## Project Context & Scope Guardrails
- This is a non-commercial, zero-cost ($0/month) hobby web app for 1–2 friend groups (10–20 players) playing weekend badminton in Sweden.
- WhatsApp is strictly the external chat channel (manual link + formatted text sharing). This web app is the single source of truth.
- DO NOT add over-engineered infrastructure:
  - NO notification outbox tables or background cron workers.
  - NO Redis or external queues.
  - NO separate `group_memberships` join table (put `group_id` and `role` directly on `players`).
  - NO multi-version settlement batches or `payment_events` dispute tables.
  - NO user accounts, passwords, OAuth, or Playwright E2E test suites.

## Tech Stack
- Framework: Next.js (App Router) + TypeScript + Tailwind CSS (mobile-first UI).
- Database: Neon PostgreSQL + Drizzle ORM (`drizzle-orm`, `drizzle-kit`).
- Validation: Zod for all API request bodies and params.
- Testing: Vitest running against a real PostgreSQL test database (never mock Postgres transactions with SQLite).

## Architecture & Code Layout
- Keep all business logic inside `src/services/` (`auth.ts`, `rsvp.ts`, `settlement.ts`, `swish.ts`, `whatsapp.ts`).
- Keep `src/app/api/` route handlers thin: validate input with Zod, check auth, call a service function, return JSON.
- Single Drizzle schema file at `src/db/schema.ts`.

## Non-Negotiable Database Rules (9 Tables)
Tables: `groups`, `players`, `access_tokens`, `sessions`, `rsvps`, `rsvp_events`, `expenses`, `settlements`, `idempotency_keys`.
1. Use 32-bit `integer` (NOT `bigint`) for all monetary values in öre (`amount_ore`, `billed_share_ore`, `settled_total_ore`) and `queue_seq` so JSON serialization and JS arithmetic stay clean.
2. Use an explicit Postgres sequence `rsvp_queue_seq` (not `GENERATED ALWAYS AS IDENTITY`) for `rsvps.queue_seq` so rejoin logic can refresh queue position cleanly.
3. Enforce tenant isolation with composite foreign keys `(session_id, group_id)` and `(player_id, group_id)` across `rsvps`, `expenses`, and `settlements`.
4. `sessions` MUST include a unique `short_code` column (used in `/s/[code]`) and only ONE deadline: `free_cancellation_deadline_at` (no separate RSVP deadline).
5. Support `+1` guests via `rsvps.guest_name` (nullable). Enforce partial unique indexes:
   - One member RSVP per `(session_id, player_id) WHERE guest_name IS NULL`.
   - Unique guest name per `(session_id, player_id, lower(btrim(guest_name))) WHERE guest_name IS NOT NULL`.
6. Include self-reference checks: `replaced_by_rsvp_id <> id` on `rsvps` and `from_player_id <> to_player_id` on `settlements`.

## Non-Negotiable RSVP & Waitlist Rules
1. Every RSVP mutation runs in a single Postgres transaction starting with `SELECT ... FROM sessions WHERE short_code = $1 FOR UPDATE`.
2. Evaluate `NOW() >= free_cancellation_deadline_at` live inside the transaction. Do not rely on background jobs to lock sessions.
3. Accept explicit intent (`action: 'join' | 'cancel'`), never a blind toggle.
4. Enforce both state-level idempotency (joining when already confirmed/waitlisted is a no-op that preserves `queue_seq`) and `idempotency_keys` response replay.
5. On rejoin after cancellation, explicitly reset `replaced_by_rsvp_id = NULL`, `billing_override = NULL`, `billing_override_reason = NULL`, `billing_override_by = NULL`, `billed_share_ore = NULL`, and refresh `queue_seq = nextval('rsvp_queue_seq')`.
6. Two-way late-cancel rescue:
   - On `cancel` of a confirmed spot: if a waitlisted RSVP exists, promote lowest `queue_seq`, set canceller `is_billable = false` and `replaced_by_rsvp_id = promoted.id`. Otherwise, if `NOW() >= free_cancellation_deadline_at` and `session.late_cancel_billable` is true, keep canceller `is_billable = true`.
   - On `join` into an open confirmed spot: check for the oldest unreplaced late-cancelled RSVP (`status = 'cancelled' AND is_billable = true AND replaced_by_rsvp_id IS NULL AND billing_override IS NULL`). If found, flip it to `is_billable = false`, set `replaced_by_rsvp_id = newRsvp.id`, and log a `late_cancel_rescued` row in `rsvp_events`.
7. Record every state transition in `rsvp_events` inside the same transaction.

## Non-Negotiable Financial & Swish Rules
1. Never use floating-point math for money. Compute strictly in integer öre.
2. When `totalOre % 100 === 0`, split shares in whole kronor (unit = 100 öre, distributing remainder 1 SEK pieces deterministically by sorted `rsvpId`). Otherwise split in exact öre (unit = 1).
3. Aggregate `+1` guest shares onto their host `player_id` before calculating net balances.
4. Assert `sum(netBalances) === 0` before inserting rows into `settlements`. Throw an error if non-zero.
5. Use greedy debtor-to-creditor matching to minimize Swish transfers.
6. Settlement immutability: settling a session auto-locks it (`status = 'settled'`). Allow recalculating settlements only if zero existing rows have `status !== 'unpaid'`. Once any transfer is `marked_paid` or `confirmed`, reject recalculation with HTTP 409.
7. Swish instructions:
   - Normalize Swedish phone numbers to `07XXXXXXXX`.
   - Generate `swish://payment?data=...` URI (cap message at 50 chars).
   - Proxy Swish QR generation server-side via `POST /api/swish-qr` to `https://mpc.getswish.net/qrg-swish/api/v1/prefilled` (`format: 'svg'`).
   - Always provide a copy-phone-and-amount fallback.

## Security & Privacy Rules
1. Gate `POST /api/groups` behind an `X-Setup-Secret` header matching `process.env.SETUP_SECRET`.
2. Store only SHA-256 hashes of 32-byte random capability tokens in `access_tokens`. Issue them via `HttpOnly`, `Secure` (in production), `SameSite=Lax` cookies.
3. Claim-on-first-visit for players: players pick an unlocked name (`claim_locked = false`), receive a cookie, and set `claim_locked = true`. Provide an organiser endpoint to revoke tokens and reset `claim_locked = false` when a player switches devices or clears WhatsApp's in-app browser.
4. NEVER return `swish_phone` values on unauthenticated `GET /api/sessions/[code]` responses. Only return Swish numbers and payment instructions to authenticated group members.
5. Keep Open Graph metadata static (title, date, venue) — do not put live spot counts in OG tags because WhatsApp aggressively caches previews.
