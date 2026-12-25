import { NextResponse } from "next/server";
import { ZodError } from "zod";
import {
  authenticateToken,
  extractTokenFromCookieHeader,
  type AuthenticatedContext,
} from "./auth";
import { ServiceError } from "./errors";

export async function getAuthContextFromRequest(
  req: Request,
): Promise<AuthenticatedContext | null> {
  const token = extractTokenFromCookieHeader(req.headers.get("cookie"));
  if (!token) {
    return null;
  }
  return authenticateToken(token);
}

export async function requireAuth(req: Request): Promise<AuthenticatedContext> {
  const ctx = await getAuthContextFromRequest(req);
  if (!ctx) {
    throw new ServiceError("UNAUTHORIZED", 401, "Authentication required");
  }
  return ctx;
}

export async function requireOrganiser(
  req: Request,
): Promise<AuthenticatedContext> {
  const ctx = await requireAuth(req);
  if (ctx.player.role !== "organiser") {
    throw new ServiceError("FORBIDDEN", 403, "Organiser role required");
  }
  return ctx;
}

export function handleRouteError(err: unknown): NextResponse {
  if (err instanceof ServiceError) {
    return NextResponse.json(
      { error: err.message, code: err.code },
      { status: err.statusCode },
    );
  }

  if (err instanceof ZodError) {
    return NextResponse.json(
      {
        error: "Validation failed",
        code: "VALIDATION_ERROR",
        issues: err.issues,
      },
      { status: 400 },
    );
  }

  if (typeof err === "object" && err !== null && "code" in err) {
    const pgCode = String((err as { code?: unknown }).code);
    if (pgCode === "23505") {
      return NextResponse.json(
        { error: "Resource already exists", code: "CONFLICT" },
        { status: 409 },
      );
    }
    if (pgCode === "23514" || pgCode === "22P02") {
      return NextResponse.json(
        { error: "Invalid input value", code: "INVALID_INPUT" },
        { status: 400 },
      );
    }
    if (pgCode === "23503") {
      return NextResponse.json(
        { error: "Referenced resource not found", code: "NOT_FOUND" },
        { status: 404 },
      );
    }
  }

  console.error("Unhandled API error:", err);
  return NextResponse.json(
    { error: "Internal server error", code: "INTERNAL_ERROR" },
    { status: 500 },
  );
}
