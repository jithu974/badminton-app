import { NextResponse } from "next/server";
import { z } from "zod";
import { handleRouteError, requireAuth } from "@/services/api-helpers";
import { cancelSession, joinSession } from "@/services/rsvp";

const rsvpSchema = z.object({
  action: z.enum(["join", "cancel"]),
  idempotencyKey: z.string().trim().min(1).max(200),
  guestName: z.string().trim().min(1).max(120).nullable().optional(),
  playerId: z.string().uuid().optional(),
  rsvpId: z.string().uuid().optional(),
});

export async function POST(
  req: Request,
  context: { params: Promise<{ code: string }> },
) {
  try {
    const auth = await requireAuth(req);
    const { code } = await context.params;
    const body = rsvpSchema.parse(await req.json());

    const result =
      body.action === "join"
        ? await joinSession({
            shortCode: code,
            actor: auth.player,
            playerId: body.playerId,
            guestName: body.guestName,
            idempotencyKey: body.idempotencyKey,
          })
        : await cancelSession({
            shortCode: code,
            actor: auth.player,
            rsvpId: body.rsvpId,
            playerId: body.playerId,
            guestName: body.guestName,
            idempotencyKey: body.idempotencyKey,
          });

    return NextResponse.json(result);
  } catch (err) {
    return handleRouteError(err);
  }
}
