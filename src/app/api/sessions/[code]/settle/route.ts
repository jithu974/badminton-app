import { NextResponse } from "next/server";
import { handleRouteError, requireOrganiser } from "@/services/api-helpers";
import { settleSession } from "@/services/settlement";

export async function POST(
  req: Request,
  context: { params: Promise<{ code: string }> },
) {
  try {
    const auth = await requireOrganiser(req);
    const { code } = await context.params;
    const result = await settleSession({
      shortCode: code,
      actor: auth.player,
    });
    return NextResponse.json(result);
  } catch (err) {
    return handleRouteError(err);
  }
}
