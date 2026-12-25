export const dynamic = "force-dynamic";

export default function HomePage() {
  return (
    <main className="mx-auto flex min-h-screen max-w-md flex-col justify-center px-4 py-12">
      <div className="rounded-2xl border border-slate-200 bg-white p-6 shadow-sm">
        <div className="mb-3 inline-flex h-12 w-12 items-center justify-center rounded-xl bg-emerald-100 text-2xl">
          🏸
        </div>
        <h1 className="text-2xl font-bold tracking-tight text-slate-900">
          Badminton Manager
        </h1>
        <p className="mt-2 text-sm leading-relaxed text-slate-600">
          Open a session invite link from WhatsApp (<code className="rounded bg-slate-100 px-1.5 py-0.5 text-xs">/s/code</code>) to join, check the waitlist, and settle via Swish.
        </p>
        <p className="mt-4 text-xs text-slate-500">
          Organisers can manage groups and sessions at{" "}
          <code className="rounded bg-slate-100 px-1.5 py-0.5">/admin/slug</code>.
        </p>
      </div>
    </main>
  );
}
