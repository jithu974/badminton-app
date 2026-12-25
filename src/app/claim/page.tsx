"use client";

import { useSearchParams } from "next/navigation";
import { Suspense, useEffect, useState } from "react";

function ClaimTokenContent() {
  const searchParams = useSearchParams();
  const token = searchParams.get("token");
  const [status, setStatus] = useState<"loading" | "success" | "error">(
    token ? "loading" : "error",
  );
  const [message, setMessage] = useState<string>(
    token ? "Signing you in…" : "Missing claim token.",
  );

  useEffect(() => {
    if (!token) return;
    let cancelled = false;

    fetch("/api/auth/claim", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ token }),
    })
      .then(async (res) => {
        const data = await res.json().catch(() => ({}));
        if (cancelled) return;
        if (!res.ok) {
          setStatus("error");
          setMessage(data.error ?? "Invalid or expired claim link.");
          return;
        }
        window.history.replaceState({}, "", "/claim");
        setStatus("success");
        setMessage(
          `Signed in as ${data.player?.name ?? "player"}. You can now open your session link or organiser dashboard.`,
        );
      })
      .catch(() => {
        if (cancelled) return;
        setStatus("error");
        setMessage("Network error while claiming access.");
      });

    return () => {
      cancelled = true;
    };
  }, [token]);

  return (
    <main className="mx-auto flex min-h-screen max-w-md flex-col justify-center px-4 py-12">
      <div className="rounded-2xl border border-slate-200 bg-white p-6 shadow-sm">
        <h1 className="text-xl font-bold text-slate-900">
          {status === "loading"
            ? "Activating Access"
            : status === "success"
              ? "Access Activated"
              : "Could Not Sign In"}
        </h1>
        <p className="mt-2 text-sm text-slate-600">{message}</p>
      </div>
    </main>
  );
}

export default function ClaimPage() {
  return (
    <Suspense
      fallback={
        <main className="mx-auto flex min-h-screen max-w-md items-center justify-center px-4">
          <p className="text-sm text-slate-500">Loading…</p>
        </main>
      }
    >
      <ClaimTokenContent />
    </Suspense>
  );
}
