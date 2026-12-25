import { NextResponse } from "next/server";
import { z } from "zod";
import { db } from "@/db";
import { accessTokens, groups, players } from "@/db/schema";
import { handleRouteError } from "@/services/api-helpers";
import {
  generateAccessToken,
  hashAccessToken,
  verifySetupSecret,
} from "@/services/auth";
import { ServiceError } from "@/services/errors";
import { normalizeSwishPhone } from "@/services/swish";

const createGroupSchema = z.object({
  name: z.string().trim().min(1).max(120),
  slug: z
    .string()
    .trim()
    .min(2)
    .max(64)
    .regex(/^[a-z0-9-]+$/, "Slug must contain lowercase letters, numbers, or hyphens"),
  defaultVenue: z.string().trim().min(1).max(200).optional(),
  organiserName: z.string().trim().min(1).max(120),
  organiserSwishPhone: z.string().trim().optional(),
});

export async function POST(req: Request) {
  try {
    const setupSecret = req.headers.get("x-setup-secret");
    if (!verifySetupSecret(setupSecret)) {
      throw new ServiceError("UNAUTHORIZED", 401, "Invalid or missing setup secret");
    }

    const body = createGroupSchema.parse(await req.json());
    const swishPhone = body.organiserSwishPhone
      ? normalizeSwishPhone(body.organiserSwishPhone)
      : null;

    const rawToken = generateAccessToken();
    const tokenHash = hashAccessToken(rawToken);

    const created = await db.transaction(async (tx) => {
      const [group] = await tx
        .insert(groups)
        .values({
          name: body.name,
          slug: body.slug,
          defaultVenue: body.defaultVenue ?? null,
        })
        .returning();

      const [organiser] = await tx
        .insert(players)
        .values({
          groupId: group.id,
          name: body.organiserName,
          swishPhone,
          role: "organiser",
          claimLocked: false,
          isActive: true,
        })
        .returning();

      await tx.insert(accessTokens).values({
        groupId: group.id,
        playerId: organiser.id,
        tokenHash,
      });

      return { group, organiser };
    });

    const baseUrl = (process.env.APP_URL ?? "http://localhost:3000").replace(
      /\/+$/,
      "",
    );

    return NextResponse.json(
      {
        group: created.group,
        organiser: {
          id: created.organiser.id,
          name: created.organiser.name,
          role: created.organiser.role,
          claimLocked: created.organiser.claimLocked,
        },
        organiserClaimUrl: `${baseUrl}/claim?token=${rawToken}`,
      },
      { status: 201 },
    );
  } catch (err) {
    return handleRouteError(err);
  }
}
