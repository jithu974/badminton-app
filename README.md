# Badminton Manager

A lightweight, zero-cost, mobile-first web app for managing weekend badminton sessions for small friend groups in Sweden. Built to open smoothly inside WhatsApp's in-app mobile browser with Swish payment splitting.

## Features

- **Passwordless claim-on-first-visit**: Players tap their unlocked name once to receive an `HttpOnly` capability-token cookie (only SHA-256 hashes are stored). Organisers can reset access for lost/switched devices.
- **Transactional RSVPs & FIFO waitlist**: Every join/cancel locks the session row (`SELECT ... FOR UPDATE`), enforces live `free_cancellation_deadline_at` checks inside Postgres, supports `+1` guests, and replays duplicate requests safely via `idempotency_keys`.
- **Two-way late-cancel rescue**: Waitlist promotions relieve the canceller automatically, and late joiners rescue the oldest unreplaced late canceller.
- **Integer-öre Swish settlement**: Splits expenses in whole SEK when divisible by 100 öre (else exact öre), aggregates `+1` guest shares onto the host, asserts zero-sum balances, minimizes transfers greedily, and locks recalculation once any transfer is marked paid or confirmed.
- **Swish deep links & QR proxy**: Generates `swish://payment?data=...` URIs (50-char message cap, `+46` normalization), server-proxied SVG QR codes via `/api/swish-qr`, and a copy-number-and-amount fallback.
- **WhatsApp-friendly sharing**: Static Open Graph metadata (no cached live spot counts) and one-tap invite, waitlist promotion alert, and roster/payment update messages.
- **Privacy by default**: Unauthenticated session views strictly omit Swish phone numbers.

## Tech Stack

- **Framework**: Next.js (App Router), TypeScript, Tailwind CSS v4
- **Database**: Neon PostgreSQL + Drizzle ORM (`drizzle-orm`, `drizzle-kit`, `pg`)
- **Validation**: Zod
- **Testing**: Vitest against real PostgreSQL

## Getting Started

1. **Install dependencies**
   ```bash
   npm install
   ```

2. **Configure environment variables** in `.env.local`:
   ```env
   DATABASE_URL=postgres://...          # Pooled Neon URL (or local Postgres)
   DATABASE_URL_UNPOOLED=postgres://... # Direct URL for migrations
   SETUP_SECRET=your-random-secret      # Gates POST /api/groups
   APP_URL=http://localhost:3000
   ```

3. **Run migrations and seed sample data**
   ```bash
   npm run db:migrate
   npm run db:seed
   ```
   The seed script creates `"Solna Badminton"` with 10 sample players, 1 open Saturday session (`solna-sat1`), and prints the organiser claim URL.

4. **Start the dev server**
   ```bash
   npm run dev
   ```
   - Player session page: `/s/[code]`
   - Organiser dashboard: `/admin/[slug]`

## Scripts

| Command | Description |
| --- | --- |
| `npm run dev` | Start Next.js development server |
| `npm run build` | Build for production |
| `npm run start` | Run production build |
| `npm run typecheck` | Run `tsc --noEmit` |
| `npm test` | Run Vitest unit and integration tests |
| `npm run db:generate` | Generate Drizzle SQL migrations |
| `npm run db:migrate` | Apply Drizzle migrations |
| `npm run db:seed` | Seed sample group, players, and session |

## License

MIT — see [LICENSE](./LICENSE).
