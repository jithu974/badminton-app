import crypto from "node:crypto";
import { and, eq, gt, isNull, or, sql } from "drizzle-orm";
import { db as defaultDb, type Database } from "@/db";
import { accessTokens, players, type Player } from "@/db/schema";
import { ServiceError } from "./errors";

export const ACCESS_TOKEN_COOKIE_NAME = "bm_token";
export const TOKEN_BYTES = 32;
export const DEFAULT_TOKEN_MAX_AGE_SECONDS = 60 * 60 * 24 * 180; // 180 days

export interface AuthCookieOptions {
  httpOnly: true;
  secure: boolean;
  sameSite: "lax";
  path: "/";
  maxAge: number;
}

export interface AuthenticatedContext {
  tokenId: string;
  groupId: string;
  player: Player;
}

export function generateAccessToken(): string {
  return crypto.randomBytes(TOKEN_BYTES).toString("hex");
}

export function hashAccessToken(rawToken: string): string {
  return crypto.createHash("sha256").update(rawToken).digest("hex");
}

export function getAuthCookieOptions(
  maxAgeSeconds: number = DEFAULT_TOKEN_MAX_AGE_SECONDS,
): AuthCookieOptions {
  return {
    httpOnly: true,
    secure: process.env.NODE_ENV === "production",
    sameSite: "lax",
    path: "/",
    maxAge: maxAgeSeconds,
  };
}

export function buildSetCookieHeader(
  rawToken: string,
  maxAgeSeconds: number = DEFAULT_TOKEN_MAX_AGE_SECONDS,
): string {
  const opts = getAuthCookieOptions(maxAgeSeconds);
  const parts = [
    `${ACCESS_TOKEN_COOKIE_NAME}=${encodeURIComponent(rawToken)}`,
    `Path=${opts.path}`,
    `Max-Age=${opts.maxAge}`,
    "HttpOnly",
    "SameSite=Lax",
  ];
  if (opts.secure) {
    parts.push("Secure");
  }
  return parts.join("; ");
}

export function buildClearCookieHeader(): string {
  const opts = getAuthCookieOptions(0);
  const parts = [
    `${ACCESS_TOKEN_COOKIE_NAME}=`,
    `Path=${opts.path}`,
    "Max-Age=0",
    "HttpOnly",
    "SameSite=Lax",
  ];
  if (opts.secure) {
    parts.push("Secure");
  }
  return parts.join("; ");
}

export function extractTokenFromCookieHeader(
  cookieHeader: string | null | undefined,
): string | null {
  if (!cookieHeader) {
    return null;
  }
  const pairs = cookieHeader.split(";");
  for (const pair of pairs) {
    const eqIdx = pair.indexOf("=");
    if (eqIdx === -1) continue;
    const name = pair.slice(0, eqIdx).trim();
    if (name === ACCESS_TOKEN_COOKIE_NAME) {
      const value = pair.slice(eqIdx + 1).trim();
      return value ? decodeURIComponent(value) : null;
    }
  }
  return null;
}

export function verifySetupSecret(
  providedSecret: string | null | undefined,
): boolean {
  const expected = process.env.SETUP_SECRET;
  if (!expected || !providedSecret) {
    return false;
  }
  const expectedBuf = Buffer.from(expected, "utf8");
  const providedBuf = Buffer.from(providedSecret, "utf8");
  if (expectedBuf.length !== providedBuf.length) {
    return false;
  }
  return crypto.timingSafeEqual(expectedBuf, providedBuf);
}

export async function claimPlayer(
  input: {
    groupId: string;
    playerId: string;
    expiresInSeconds?: number;
  },
  db: Database = defaultDb,
): Promise<{
  player: Player;
  rawToken: string;
  cookieOptions: AuthCookieOptions;
}> {
  const maxAgeSeconds = input.expiresInSeconds ?? DEFAULT_TOKEN_MAX_AGE_SECONDS;

  return db.transaction(async (tx) => {
    const lockResult = await tx.execute<{
      id: string;
      group_id: string;
      is_active: boolean;
      claim_locked: boolean;
    }>(
      sql`SELECT id, group_id, is_active, claim_locked FROM players WHERE id = ${input.playerId} AND group_id = ${input.groupId} FOR UPDATE`,
    );

    const locked = lockResult.rows[0];
    if (!locked) {
      throw new ServiceError("PLAYER_NOT_FOUND", 404, "Player not found");
    }
    if (!locked.is_active) {
      throw new ServiceError("PLAYER_INACTIVE", 403, "Player is inactive");
    }
    if (locked.claim_locked) {
      throw new ServiceError(
        "PLAYER_ALREADY_CLAIMED",
        409,
        "This name has already been claimed. Ask the organiser to reset access.",
      );
    }

    const rawToken = generateAccessToken();
    const tokenHash = hashAccessToken(rawToken);
    const expiresAt = new Date(Date.now() + maxAgeSeconds * 1000);

    await tx.insert(accessTokens).values({
      groupId: input.groupId,
      playerId: input.playerId,
      tokenHash,
      expiresAt,
    });

    const [updatedPlayer] = await tx
      .update(players)
      .set({ claimLocked: true })
      .where(
        and(eq(players.id, input.playerId), eq(players.groupId, input.groupId)),
      )
      .returning();

    if (!updatedPlayer) {
      throw new ServiceError("PLAYER_NOT_FOUND", 404, "Player not found");
    }

    return {
      player: updatedPlayer,
      rawToken,
      cookieOptions: getAuthCookieOptions(maxAgeSeconds),
    };
  });
}

export async function authenticateToken(
  rawToken: string | null | undefined,
  db: Database = defaultDb,
): Promise<AuthenticatedContext | null> {
  const token = rawToken?.trim();
  if (!token) {
    return null;
  }

  const tokenHash = hashAccessToken(token);

  const [row] = await db
    .select({
      tokenId: accessTokens.id,
      groupId: accessTokens.groupId,
      player: players,
    })
    .from(accessTokens)
    .innerJoin(
      players,
      and(
        eq(players.id, accessTokens.playerId),
        eq(players.groupId, accessTokens.groupId),
      ),
    )
    .where(
      and(
        eq(accessTokens.tokenHash, tokenHash),
        isNull(accessTokens.revokedAt),
        or(isNull(accessTokens.expiresAt), gt(accessTokens.expiresAt, sql`NOW()`)),
        eq(players.isActive, true),
      ),
    )
    .limit(1);

  if (!row) {
    return null;
  }

  await db
    .update(accessTokens)
    .set({ lastUsedAt: sql`NOW()` })
    .where(eq(accessTokens.id, row.tokenId));

  return {
    tokenId: row.tokenId,
    groupId: row.groupId,
    player: row.player,
  };
}

export async function redeemClaimToken(
  rawToken: string,
  db: Database = defaultDb,
): Promise<{
  player: Player;
  rawToken: string;
  cookieOptions: AuthCookieOptions;
}> {
  const token = rawToken.trim();
  if (!token) {
    throw new ServiceError("INVALID_TOKEN", 401, "Invalid claim token");
  }

  const tokenHash = hashAccessToken(token);

  return db.transaction(async (tx) => {
    const [row] = await tx
      .select({
        tokenId: accessTokens.id,
        groupId: accessTokens.groupId,
        playerId: accessTokens.playerId,
        player: players,
      })
      .from(accessTokens)
      .innerJoin(
        players,
        and(
          eq(players.id, accessTokens.playerId),
          eq(players.groupId, accessTokens.groupId),
        ),
      )
      .where(
        and(
          eq(accessTokens.tokenHash, tokenHash),
          isNull(accessTokens.revokedAt),
          or(
            isNull(accessTokens.expiresAt),
            gt(accessTokens.expiresAt, sql`NOW()`),
          ),
          eq(players.isActive, true),
        ),
      )
      .limit(1);

    if (!row) {
      throw new ServiceError(
        "INVALID_TOKEN",
        401,
        "Claim token is invalid, expired, or revoked",
      );
    }

    await tx
      .update(accessTokens)
      .set({ lastUsedAt: sql`NOW()` })
      .where(eq(accessTokens.id, row.tokenId));

    let player = row.player;
    if (!player.claimLocked) {
      const [updated] = await tx
        .update(players)
        .set({ claimLocked: true })
        .where(
          and(eq(players.id, row.playerId), eq(players.groupId, row.groupId)),
        )
        .returning();
      if (updated) {
        player = updated;
      }
    }

    return {
      player,
      rawToken: token,
      cookieOptions: getAuthCookieOptions(),
    };
  });
}

export async function resetPlayerAccess(
  input: {
    actor: Player;
    targetPlayerId: string;
  },
  db: Database = defaultDb,
): Promise<{ playerId: string; revokedCount: number }> {
  if (input.actor.role !== "organiser") {
    throw new ServiceError(
      "FORBIDDEN",
      403,
      "Only an organiser can reset player access",
    );
  }

  return db.transaction(async (tx) => {
    const lockResult = await tx.execute<{ id: string }>(
      sql`SELECT id FROM players WHERE id = ${input.targetPlayerId} AND group_id = ${input.actor.groupId} FOR UPDATE`,
    );

    if (!lockResult.rows[0]) {
      throw new ServiceError("PLAYER_NOT_FOUND", 404, "Player not found");
    }

    const revoked = await tx
      .update(accessTokens)
      .set({ revokedAt: sql`NOW()` })
      .where(
        and(
          eq(accessTokens.playerId, input.targetPlayerId),
          eq(accessTokens.groupId, input.actor.groupId),
          isNull(accessTokens.revokedAt),
        ),
      )
      .returning({ id: accessTokens.id });

    await tx
      .update(players)
      .set({ claimLocked: false })
      .where(
        and(
          eq(players.id, input.targetPlayerId),
          eq(players.groupId, input.actor.groupId),
        ),
      );

    return {
      playerId: input.targetPlayerId,
      revokedCount: revoked.length,
    };
  });
}
