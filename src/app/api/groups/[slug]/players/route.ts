import { eq } from "drizzle-orm";
import { NextResponse } from "next/server";
import { z } from "zod";
import { db } from "@/db";
import { groups, players } from "@/db/schema";
import { handleRouteError, requireOrganiser } from "@/services/api-helpers";
import { ServiceError } from "@/services/errors";
import { normalizeSwishPhone } from "@/services/swish";

const createPlayerSchema = z.object({
  name: z.string().trim().min(1).max(120),
  swishPhone: z.string().trim().optional(),
  role: z.enum(["organiser", "player"]).optional().default("player"),
});

export async function POST(
  req: Request,
  context: { params: Promise<{ slug: string }> },
) {
  try {
    const auth = await requireOrganiser(req);
    const { slug } = await context.params;

    const [group] = await db
      .select({ id: groups.id })
      .from(groups)
      .where(eq(groups.slug, slug))
      .limit(1);

    if (!group) {
      throw new ServiceError("GROUP_NOT_FOUND", 404, "Group not found");
    }
    if (group.id !== auth.groupId) {
      throw new ServiceError("FORBIDDEN", 403, "Forbidden for this group");
    }

    const body = createPlayerSchema.parse(await req.json());
    const swishPhone = body.swishPhone
      ? normalizeSwishPhone(body.swishPhone)
      : null;

    const [player] = await db
      .insert(players)
      .values({
        groupId: group.id,
        name: body.name,
        swishPhone,
        role: body.role,
        claimLocked: false,
        isActive: true,
      })
      .returning();

    return NextResponse.json({ player }, { status: 201 });
  } catch (err) {
    return handleRouteError(err);
  }
}
