import { NextResponse } from "next/server";
import { z } from "zod";
import { handleRouteError, requireAuth } from "@/services/api-helpers";
import { requestSwishQrSvg } from "@/services/swish";

const swishQrSchema = z.object({
  payee: z.string().trim().min(1),
  amountOre: z.number().int().positive(),
  message: z.string().max(200).default(""),
});

export async function POST(req: Request) {
  try {
    await requireAuth(req);
    const body = swishQrSchema.parse(await req.json());
    const svg = await requestSwishQrSvg({
      payee: body.payee,
      amountOre: body.amountOre,
      message: body.message,
    });

    return new NextResponse(svg, {
      status: 200,
      headers: {
        "Content-Type": "image/svg+xml; charset=utf-8",
        "Cache-Control": "no-store",
      },
    });
  } catch (err) {
    return handleRouteError(err);
  }
}
