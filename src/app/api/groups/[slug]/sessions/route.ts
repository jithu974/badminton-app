import crypto from "node:crypto";
import { eq } from "drizzle-orm";
import { NextResponse } from "next/server";
import { z } from "zod";
import { db } from "@/db";
import { groups, sessions } from "@/db/schema";
import { handleRouteError, requireOrganiser } from "@/services/api-helpers";
import { ServiceError } from "@/services/errors";

const createSessionSchema = z
  .object({
    shortCode: z
      .string()
      .trim()
      .min(3)
      .max(32)
      .regex(
        /^[a-zA-Z0-9_-]+$/,
        "shortCode must contain only letters, numbers, underscores, or hyphens",
      )
      .optional(),
    title: z.string().trim().min(1).max(120),
    venue: z.string().trim().min(1).max(200),
    startsAt: z.string().datetime({ offset: true }),
    endsAt: z.string().datetime({ offset: true }),
    capacity: z.number().int().positive().max(100),
    freeCancellationDeadlineAt: z.string().datetime({ offset: true }),
    lateCancelBillable: z.boolean().optional().default(true),
  })
  .refine((d) => new Date(d.endsAt) > new Date(d.startsAt), {
    message: "endsAt must be after startsAt",
    path: ["endsAt"],
  });

function generateShortCode(slug: string): string {
  const prefix = slug.replace(/[^a-z0-9]/gi, "").slice(0, 6).toLowerCase();
  const suffix = crypto.randomBytes(3).toString("hex");
  return `${prefix || "bm"}-${suffix}`;
}

export async function POST(
  req: Request,
  context: { params: Promise<{ slug: string }> },
) {
  try {
    const auth = await requireOrganiser(req);
    const { slug } = await context.params;

    const [group] = await db
      .select({ id: groups.id, slug: groups.slug })
      .from(groups)
      .where(eq(groups.slug, slug))
      .limit(1);

    if (!group) {
      throw new ServiceError("GROUP_NOT_FOUND", 404, "Group not found");
    }
    if (group.id !== auth.groupId) {
      throw new ServiceError("FORBIDDEN", 403, "Forbidden for this group");
    }

    const body = createSessionSchema.parse(await req.json());
    const shortCode = body.shortCode ?? generateShortCode(group.slug);

    const [session] = await db
      .insert(sessions)
      .values({
        groupId: group.id,
        shortCode,
        title: body.title,
        venue: body.venue,
        startsAt: new Date(body.startsAt),
        endsAt: new Date(body.endsAt),
        capacity: body.capacity,
        freeCancellationDeadlineAt: new Date(body.freeCancellationDeadlineAt),
        lateCancelBillable: body.lateCancelBillable,
        status: "open",
      })
      .returning();

    return NextResponse.json({ session }, { status: 201 });
  } catch (err) {
    return handleRouteError(err);
  }
}
