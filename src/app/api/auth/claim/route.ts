import { eq } from "drizzle-orm";
import { NextResponse } from "next/server";
import { z } from "zod";
import { db } from "@/db";
import { groups } from "@/db/schema";
import { handleRouteError } from "@/services/api-helpers";
import {
  ACCESS_TOKEN_COOKIE_NAME,
  claimPlayer,
  redeemClaimToken,
} from "@/services/auth";
import { ServiceError } from "@/services/errors";

const claimSchema = z.union([
  z.object({
    token: z.string().trim().min(1),
  }),
  z.object({
    groupSlug: z.string().trim().min(1),
    playerId: z.string().uuid(),
  }),
]);

export async function POST(req: Request) {
  try {
    const body = claimSchema.parse(await req.json());

    let result;
    if ("token" in body) {
      result = await redeemClaimToken(body.token);
    } else {
      const [group] = await db
        .select({ id: groups.id })
        .from(groups)
        .where(eq(groups.slug, body.groupSlug))
        .limit(1);

      if (!group) {
        throw new ServiceError("GROUP_NOT_FOUND", 404, "Group not found");
      }

      result = await claimPlayer({
        groupId: group.id,
        playerId: body.playerId,
      });
    }

    const res = NextResponse.json({
      player: {
        id: result.player.id,
        groupId: result.player.groupId,
        name: result.player.name,
        role: result.player.role,
        claimLocked: result.player.claimLocked,
      },
    });

    res.cookies.set(
      ACCESS_TOKEN_COOKIE_NAME,
      result.rawToken,
      result.cookieOptions,
    );

    return res;
  } catch (err) {
    return handleRouteError(err);
  }
}
