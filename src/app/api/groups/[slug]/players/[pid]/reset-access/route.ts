import { eq } from "drizzle-orm";
import { NextResponse } from "next/server";
import { z } from "zod";
import { db } from "@/db";
import { groups } from "@/db/schema";
import { handleRouteError, requireOrganiser } from "@/services/api-helpers";
import { resetPlayerAccess } from "@/services/auth";
import { ServiceError } from "@/services/errors";

const paramsSchema = z.object({
  slug: z.string().trim().min(1),
  pid: z.string().uuid(),
});

export async function POST(
  req: Request,
  context: { params: Promise<{ slug: string; pid: string }> },
) {
  try {
    const auth = await requireOrganiser(req);
    const { slug, pid } = paramsSchema.parse(await context.params);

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

    const result = await resetPlayerAccess({
      actor: auth.player,
      targetPlayerId: pid,
    });

    return NextResponse.json(result);
  } catch (err) {
    return handleRouteError(err);
  }
}
