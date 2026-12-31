import { LogOut, ShieldAlert } from "lucide-react";

const LAUNCH_LUNGE_VARIANTS = [
  "/loading-lunge-natalie.webp",
  "/loading-lunge-rylie.webp",
] as const;

const LAUNCH_LUNGE_SRC =
  (typeof window !== "undefined" &&
    (window as Window & { __LAUNCH_LUNGE_SRC__?: string }).__LAUNCH_LUNGE_SRC__) ||
  LAUNCH_LUNGE_VARIANTS[Math.floor(Math.random() * LAUNCH_LUNGE_VARIANTS.length)];

interface LoadingScreenProps {
  appName?: string;
}

export function LoadingScreen({ appName = "Bout Analyzer" }: LoadingScreenProps) {
  return (
    <main
      className="min-h-screen overflow-x-hidden flex flex-col items-center justify-center py-12 text-center"
      style={{ backgroundColor: "#131a2d" }}
    >
      <div className="w-full flex flex-col items-center">
        <img
          src={LAUNCH_LUNGE_SRC}
          alt="Foil fencer lunging"
          className="block select-none"
          style={{
            width: "108vw",
            maxWidth: "720px",
            maxHeight: "62vh",
            height: "auto",
            objectFit: "contain",
          }}
        />

        <h1 className="mt-4 text-xl font-bold tracking-tight text-white px-6">
          {appName}
        </h1>

        <div className="mt-3 w-48 h-1 rounded-full bg-slate-800/90 overflow-hidden">
          <div className="animate-lunge-shimmer h-full w-2/5 rounded-full bg-gradient-to-r from-pink-500 via-emerald-400 to-pink-500" />
        </div>

        <p className="mt-2.5 text-xs font-medium tracking-wide text-slate-400">
          En garde…
        </p>
      </div>
    </main>
  );
}

interface LoginScreenProps {
  authError?: string | null;
  appName?: string;
}

export function LoginScreen({
  authError,
  appName = "Bout Analyzer",
}: LoginScreenProps) {
  return (
    <main
      className="min-h-screen flex items-center justify-center px-5 py-10"
      style={{ backgroundColor: "#131a2d" }}
    >
      <section className="w-full max-w-sm rounded-3xl border border-slate-800 bg-[#182138] shadow-2xl px-6 py-8 sm:px-7 sm:py-9 text-center">
        <img
          src={LAUNCH_LUNGE_SRC}
          alt="Foil fencer lunging"
          className="mx-auto w-full max-w-[290px] rounded-2xl select-none"
        />

        <h1 className="mt-4 text-xl font-bold tracking-tight text-white">
          {appName}
        </h1>

        <p className="mt-1.5 text-xs text-slate-400 mb-6">
          Foil Bout Video Analysis &amp; Scouting
        </p>

        {authError ? (
          <div
            role="alert"
            className="mb-5 rounded-xl border border-rose-500/40 bg-rose-950/60 px-4 py-3 text-left text-sm text-rose-200"
          >
            Sign-in returned an error:{" "}
            <span className="font-mono font-semibold">{authError}</span>
          </div>
        ) : null}

        <a
          href="/api/auth/login"
          className="w-full min-h-[46px] inline-flex items-center justify-center gap-3 rounded-xl bg-white px-5 py-2.5 text-sm font-semibold text-slate-800 shadow-md hover:bg-slate-100 active:scale-[0.99] transition"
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
  appName = "Bout Analyzer",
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
