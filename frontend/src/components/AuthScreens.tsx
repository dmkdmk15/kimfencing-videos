import { LogOut, ShieldAlert, Swords } from "lucide-react";

interface LoginScreenProps {
  authError?: string | null;
}

export function LoginScreen({ authError }: LoginScreenProps) {
  return (
    <main className="min-h-screen bg-strip-bg flex items-center justify-center px-4 py-10">
      <section className="w-full max-w-md bg-white border border-strip-hairline rounded-2xl shadow-sm p-7 sm:p-8">
        <div className="flex items-center gap-3 mb-5">
          <div className="w-11 h-11 rounded-xl bg-slate-900 text-white flex items-center justify-center shrink-0">
            <Swords className="w-5 h-5" />
          </div>
          <div>
            <p className="text-xs font-semibold uppercase tracking-wider text-slate-500">
              Maximum Fencing Club · Foil
            </p>
            <h1 className="text-xl font-bold tracking-tight text-slate-900">
              Kim Fencing Video Analyzer
            </h1>
          </div>
        </div>

        <p className="text-sm leading-relaxed text-slate-600 mb-6">
          Set-and-forget bout video analysis, recurring habit tracking, and 1-page
          tournament scouting cards for Rylie &amp; Natalie Kim. Sign in with an
          allowlisted family Google account to pick bout videos from Google Photos.
        </p>

        {authError ? (
          <div
            role="alert"
            className="mb-5 rounded-xl border border-rose-200 bg-rose-50 px-4 py-3 text-sm text-rose-800"
          >
            Sign-in returned an error: <span className="font-mono font-semibold">{authError}</span>
          </div>
        ) : null}

        <a
          href="/api/auth/login"
          className="w-full min-h-[48px] inline-flex items-center justify-center gap-3 rounded-xl bg-slate-900 px-5 py-3 text-sm font-semibold text-white hover:bg-slate-800 active:scale-[0.99] transition"
        >
          <svg className="w-4 h-4" viewBox="0 0 24 24" aria-hidden="true">
            <path
              fill="currentColor"
              d="M21.35 11.1h-9.17v2.73h6.51c-.33 3.81-3.5 5.44-6.5 5.44C8.36 19.27 5 16.25 5 12c0-4.1 3.2-7.27 7.2-7.27 3.09 0 4.9 1.97 4.9 1.97L19 4.72S16.56 2 12.1 2C6.42 2 2.03 6.8 2.03 12c0 5.05 4.13 10 10.22 10 5.35 0 9.25-3.67 9.25-9.09 0-1.15-.15-1.81-.15-1.81Z"
            />
          </svg>
          Sign in with Google
        </a>

        <p className="mt-4 text-xs text-slate-500 text-center">
          Requests read-only Google Photos Picker access (`photospicker.mediaitems.readonly`).
        </p>
      </section>
    </main>
  );
}

interface ForbiddenScreenProps {
  email?: string | null;
  onResetAccount: () => Promise<void>;
}

export function ForbiddenScreen({ email, onResetAccount }: ForbiddenScreenProps) {
  return (
    <main className="min-h-screen bg-strip-bg flex items-center justify-center px-4 py-10">
      <section className="w-full max-w-md bg-white border border-rose-200 rounded-2xl shadow-sm p-7 sm:p-8">
        <div className="flex items-center gap-3 mb-4">
          <div className="w-11 h-11 rounded-xl bg-rose-50 border border-rose-200 text-rose-700 flex items-center justify-center shrink-0">
            <ShieldAlert className="w-5 h-5" />
          </div>
          <div>
            <p className="font-mono text-xs font-semibold uppercase tracking-wider text-rose-700">
              HTTP 403 Forbidden
            </p>
            <h1 className="text-xl font-bold tracking-tight text-slate-900">
              Family Allowlist Required
            </h1>
          </div>
        </div>

        <p className="text-sm leading-relaxed text-slate-600 mb-4">
          Access to the Kim Fencing Video Analyzer is restricted to approved family
          emails configured in <code className="font-mono text-xs bg-slate-100 px-1.5 py-0.5 rounded">ALLOWED_EMAILS</code>.
        </p>

        {email ? (
          <div className="mb-5 rounded-xl border border-slate-200 bg-slate-50 px-4 py-3 text-sm text-slate-700">
            Signed-in account:{" "}
            <span className="font-mono font-semibold text-slate-900">{email}</span>
          </div>
        ) : null}

        <button
          type="button"
          onClick={() => void onResetAccount()}
          className="w-full min-h-[48px] inline-flex items-center justify-center gap-2 rounded-xl bg-slate-900 px-5 py-3 text-sm font-semibold text-white hover:bg-slate-800 transition"
        >
          <LogOut className="w-4 h-4" />
          Sign out &amp; try another Google account
        </button>
      </section>
    </main>
  );
}
