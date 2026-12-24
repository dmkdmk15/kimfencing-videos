import { LogOut, ShieldAlert } from "lucide-react";
import { CrossedFoilsIcon } from "./CrossedFoilsIcon";

interface LoginScreenProps {
  authError?: string | null;
  appName?: string;
}

export function LoginScreen({
  authError,
  appName = "Kim Fencing Video Analyzer",
}: LoginScreenProps) {
  const subtitle =
    appName === "Kim Fencing Video Analyzer"
      ? "Video Analysis Tool for the Kim Sisters"
      : "Foil Bout Video Analysis & Scouting";

  return (
    <main className="min-h-screen bg-strip-bg flex items-center justify-center px-5 py-12">
      <section className="w-full max-w-sm bg-white border border-strip-hairline rounded-2xl shadow-sm px-7 py-9 sm:px-8 sm:py-10 text-center">
        <CrossedFoilsIcon className="mx-auto mb-5 w-14 h-14 text-slate-900" />

        <h1 className="text-xl font-semibold tracking-tight text-slate-900">
          {appName}
        </h1>

        <p className="mt-2 text-sm text-slate-500 mb-7">
          {subtitle}
        </p>

        {authError ? (
          <div
            role="alert"
            className="mb-5 rounded-xl border border-rose-200 bg-rose-50 px-4 py-3 text-left text-sm text-rose-800"
          >
            Sign-in returned an error:{" "}
            <span className="font-mono font-semibold">{authError}</span>
          </div>
        ) : null}

        <a
          href="/api/auth/login"
          className="w-full min-h-[46px] inline-flex items-center justify-center gap-3 rounded-xl bg-white border border-slate-300 px-5 py-2.5 text-sm font-medium text-slate-700 shadow-sm hover:bg-slate-50 hover:border-slate-400 active:scale-[0.99] transition"
        >
          <svg className="w-[18px] h-[18px] shrink-0" viewBox="0 0 24 24" aria-hidden="true">
            <path
              fill="#4285F4"
              d="M23.745 12.27c0-.79-.07-1.54-.19-2.27h-11.3v4.51h6.47c-.29 1.48-1.14 2.73-2.4 3.58v3h3.86c2.26-2.09 3.56-5.17 3.56-8.82Z"
            />
            <path
              fill="#34A853"
              d="M12.255 24c3.24 0 5.95-1.08 7.93-2.91l-3.86-3c-1.08.72-2.45 1.16-4.07 1.16-3.13 0-5.78-2.11-6.73-4.96h-3.98v3.09C3.515 21.3 7.565 24 12.255 24Z"
            />
            <path
              fill="#FBBC05"
              d="M5.525 14.29c-.25-.72-.38-1.49-.38-2.29s.14-1.57.38-2.29V6.62h-3.98a11.86 11.86 0 0 0 0 10.76l3.98-3.09Z"
            />
            <path
              fill="#EA4335"
              d="M12.255 4.75c1.77 0 3.35.61 4.6 1.8l3.42-3.42C18.205 1.19 15.495 0 12.255 0c-4.69 0-8.74 2.7-10.71 6.62l3.98 3.09c.95-2.85 3.6-4.96 6.73-4.96Z"
            />
          </svg>
          Sign in with Google
        </a>
      </section>
    </main>
  );
}

interface ForbiddenScreenProps {
  email?: string | null;
  appName?: string;
  onResetAccount: () => Promise<void>;
}

export function ForbiddenScreen({
  email,
  appName = "Kim Fencing Video Analyzer",
  onResetAccount,
}: ForbiddenScreenProps) {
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
          Access to {appName} is restricted to approved family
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
