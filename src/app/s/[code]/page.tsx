import { eq } from "drizzle-orm";
import type { Metadata } from "next";
import { cookies } from "next/headers";
import { notFound } from "next/navigation";
import { SessionClient } from "@/components/SessionClient";
import { db } from "@/db";
import { sessions } from "@/db/schema";
import { formatStockholmDateTime, formatStockholmTime } from "@/lib/format";
import {
  ACCESS_TOKEN_COOKIE_NAME,
  authenticateToken,
} from "@/services/auth";
import { ServiceError } from "@/services/errors";
import { getSessionViewByCode } from "@/services/session-view";

export const dynamic = "force-dynamic";

export async function generateMetadata(context: {
  params: Promise<{ code: string }>;
}): Promise<Metadata> {
  const { code } = await context.params;

  const [session] = await db
    .select({
      title: sessions.title,
      venue: sessions.venue,
      startsAt: sessions.startsAt,
      endsAt: sessions.endsAt,
    })
    .from(sessions)
    .where(eq(sessions.shortCode, code))
    .limit(1);

  if (!session) {
    return {
      title: "Session Not Found — Badminton Manager",
    };
  }

  // Strictly static metadata (no live spot counts or player names for WhatsApp OG cache).
  const description = `${formatStockholmDateTime(session.startsAt)}–${formatStockholmTime(session.endsAt)} · ${session.venue}`;

  return {
    title: `${session.title} — Badminton Manager`,
    description,
    openGraph: {
      title: session.title,
      description,
      type: "website",
    },
  };
}

export default async function SessionPage(context: {
  params: Promise<{ code: string }>;
  searchParams: Promise<{ claim?: string }>;
}) {
  const { code } = await context.params;
  const { claim } = await context.searchParams;

  const cookieStore = await cookies();
  const rawToken = cookieStore.get(ACCESS_TOKEN_COOKIE_NAME)?.value;
  const auth = rawToken ? await authenticateToken(rawToken) : null;

  let initialData;
  try {
    initialData = await getSessionViewByCode(code, auth?.player ?? null);
  } catch (err) {
    if (err instanceof ServiceError && err.statusCode === 404) {
      notFound();
    }
    throw err;
  }

  return (
    <SessionClient
      shortCode={code}
      initialData={initialData}
      claimToken={claim ?? null}
    />
  );
}
