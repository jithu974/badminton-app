import { NextResponse } from "next/server";
import { z } from "zod";
import { handleRouteError, requireOrganiser } from "@/services/api-helpers";
import { overrideBilling } from "@/services/rsvp";

const paramsSchema = z.object({
  code: z.string().trim().min(1),
  rsvpId: z.string().uuid(),
});

const billingOverrideSchema = z.object({
  override: z.enum(["billable", "waived"]),
  reason: z.string().trim().min(1).max(500),
});

export async function PATCH(
  req: Request,
  context: { params: Promise<{ code: string; rsvpId: string }> },
) {
  try {
    const auth = await requireOrganiser(req);
    const { code, rsvpId } = paramsSchema.parse(await context.params);
    const body = billingOverrideSchema.parse(await req.json());

    const rsvp = await overrideBilling({
      shortCode: code,
      actor: auth.player,
      rsvpId,
      override: body.override,
      reason: body.reason,
    });

    return NextResponse.json({ rsvp });
  } catch (err) {
    return handleRouteError(err);
  }
}
