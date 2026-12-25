import { config } from "dotenv";
import crypto from "node:crypto";
import { eq } from "drizzle-orm";

config({ path: ".env.local" });

const GROUP_SLUG = "solna-badminton";
const GROUP_NAME = "Solna Badminton";
const DEFAULT_VENUE = "Sundbybergs Rackethall";
const SESSION_SHORT_CODE = "solna-sat1";

const SAMPLE_PLAYERS: Array<{
  name: string;
  swishPhone: string;
  role: "organiser" | "player";
}> = [
  { name: "Erik Lindqvist", swishPhone: "0701234567", role: "organiser" },
  { name: "Anna Bergström", swishPhone: "0702345678", role: "player" },
  { name: "Johan Ekström", swishPhone: "0703456789", role: "player" },
  { name: "Maja Holm", swishPhone: "0704567890", role: "player" },
  { name: "Oskar Nyström", swishPhone: "0731234567", role: "player" },
  { name: "Sara Wikström", swishPhone: "0732345678", role: "player" },
  { name: "Lukas Forsberg", swishPhone: "0721234567", role: "player" },
  { name: "Elin Sjöberg", swishPhone: "0722345678", role: "player" },
  { name: "Henrik Lund", swishPhone: "0761234567", role: "player" },
  { name: "Klara Åström", swishPhone: "0762345678", role: "player" },
];

function getNextSaturdayWindow(): {
  startsAt: Date;
  endsAt: Date;
  freeCancellationDeadlineAt: Date;
} {
  const now = new Date();
  const startsAt = new Date(now);
  const daysUntilSaturday = (6 - now.getDay() + 7) % 7 || 7;
  startsAt.setDate(now.getDate() + daysUntilSaturday);
  startsAt.setHours(10, 0, 0, 0);

  const endsAt = new Date(startsAt.getTime() + 2 * 60 * 60 * 1000);
  const freeCancellationDeadlineAt = new Date(
    startsAt.getTime() - 24 * 60 * 60 * 1000,
  );

  return { startsAt, endsAt, freeCancellationDeadlineAt };
}

async function seed() {
  const { db, pool } = await import("./index");
  const { groups, players, accessTokens, sessions } = await import("./schema");

  try {
    // 1. Group (idempotent by slug)
    const [insertedGroup] = await db
      .insert(groups)
      .values({
        name: GROUP_NAME,
        slug: GROUP_SLUG,
        defaultVenue: DEFAULT_VENUE,
      })
      .onConflictDoNothing({ target: groups.slug })
      .returning();

    const group =
      insertedGroup ??
      (await db.query.groups.findFirst({
        where: eq(groups.slug, GROUP_SLUG),
      }));

    if (!group) {
      throw new Error("Failed to create or load Solna Badminton group");
    }

    // 2. Players (1 organiser + 9 players with sample Swedish Swish numbers)
    for (const p of SAMPLE_PLAYERS) {
      await db
        .insert(players)
        .values({
          groupId: group.id,
          name: p.name,
          swishPhone: p.swishPhone,
          role: p.role,
          claimLocked: false,
          isActive: true,
        })
        .onConflictDoNothing();
    }

    const groupPlayers = await db.query.players.findMany({
      where: eq(players.groupId, group.id),
    });

    const organiser = groupPlayers.find((p) => p.role === "organiser");
    if (!organiser) {
      throw new Error("Organiser player not found after seeding");
    }

    // 3. Open upcoming Saturday session (idempotent by short_code)
    const { startsAt, endsAt, freeCancellationDeadlineAt } =
      getNextSaturdayWindow();

    const [insertedSession] = await db
      .insert(sessions)
      .values({
        groupId: group.id,
        shortCode: SESSION_SHORT_CODE,
        title: "Saturday Badminton",
        venue: DEFAULT_VENUE,
        startsAt,
        endsAt,
        capacity: 8,
        freeCancellationDeadlineAt,
        lateCancelBillable: true,
        status: "open",
      })
      .onConflictDoNothing({ target: sessions.shortCode })
      .returning();

    const session =
      insertedSession ??
      (await db.query.sessions.findFirst({
        where: eq(sessions.shortCode, SESSION_SHORT_CODE),
      }));

    if (!session) {
      throw new Error("Failed to create or load Saturday session");
    }

    // 4. Generate a fresh 32-byte capability token for the organiser (store SHA-256 hash only)
    const rawToken = crypto.randomBytes(32).toString("hex");
    const tokenHash = crypto
      .createHash("sha256")
      .update(rawToken)
      .digest("hex");

    await db.insert(accessTokens).values({
      groupId: group.id,
      playerId: organiser.id,
      tokenHash,
    });

    const baseUrl = (process.env.APP_URL ?? "http://localhost:3000").replace(
      /\/+$/,
      "",
    );
    const organiserClaimUrl = `${baseUrl}/s/${session.shortCode}?claim=${rawToken}`;

    console.log("Seed complete.");
    console.log(`Group:     ${group.name} (${group.id})`);
    console.log(`Players:   ${groupPlayers.length} (organiser: ${organiser.name})`);
    console.log(
      `Session:   ${session.title} — ${session.startsAt.toISOString()} (${baseUrl}/s/${session.shortCode})`,
    );
    console.log(`Organiser claim URL: ${organiserClaimUrl}`);
  } finally {
    await pool.end();
  }
}

seed().catch((err) => {
  console.error("Seed failed:", err);
  process.exit(1);
});
