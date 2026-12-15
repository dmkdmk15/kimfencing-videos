import { useCallback, useEffect, useMemo, useState } from "react";
import {
  BarChart3,
  Film,
  LogOut,
  PlusCircle,
  ShieldCheck,
  Swords,
  Users,
} from "lucide-react";
import {
  ApiError,
  getAuthMe,
  listFencers,
  listJobs,
  listOpponents,
  logout,
} from "./api";
import { ForbiddenScreen, LoginScreen } from "./components/AuthScreens";
import { BoutLibraryTab } from "./components/BoutLibraryTab";
import { HabitDashboardTab } from "./components/HabitDashboardTab";
import { OpponentDossiersTab } from "./components/OpponentDossiersTab";
import { SubmitQueueTab } from "./components/SubmitQueueTab";
import type { AnalysisJob, AuthUser, Fencer, OpponentSummary } from "./types";

type ActiveTab = "submit" | "library" | "dashboard" | "dossiers";

export function App() {
  const [authState, setAuthState] = useState<"loading" | "authed" | "unauth" | "forbidden">("loading");
  const [user, setUser] = useState<AuthUser | null>(null);
  const [forbiddenEmail, setForbiddenEmail] = useState<string | null>(null);

  const [activeTab, setActiveTab] = useState<ActiveTab>("submit");
  const [fencers, setFencers] = useState<Fencer[]>([]);
  const [opponents, setOpponents] = useState<OpponentSummary[]>([]);
  const [jobs, setJobs] = useState<AnalysisJob[]>([]);
  const [selectedBoutId, setSelectedBoutId] = useState<string | null>(null);
  const [selectedOpponentId, setSelectedOpponentId] = useState<number | null>(null);

  const authErrorParam = useMemo(() => {
    const params = new URLSearchParams(window.location.search);
    return params.get("auth_error");
  }, []);

  const refreshFencers = useCallback(async () => {
    const rows = await listFencers();
    setFencers(rows);
  }, []);

  const refreshOpponents = useCallback(async () => {
    const rows = await listOpponents();
    setOpponents(rows);
  }, []);

  const refreshJobs = useCallback(async () => {
    const rows = await listJobs();
    setJobs(rows);
  }, []);

  const refreshAll = useCallback(async () => {
    await Promise.all([refreshFencers(), refreshOpponents(), refreshJobs()]);
  }, [refreshFencers, refreshOpponents, refreshJobs]);

  useEffect(() => {
    if (window.location.pathname === "/forbidden") {
      getAuthMe()
        .then(() => {
          setAuthState("forbidden");
        })
        .catch((err) => {
          if (err instanceof ApiError && err.email) {
            setForbiddenEmail(err.email);
          }
          setAuthState("forbidden");
        });
      return;
    }

    getAuthMe()
      .then(async (me) => {
        setUser(me);
        setAuthState("authed");
        await refreshAll();
      })
      .catch((err) => {
        if (err instanceof ApiError && err.status === 403) {
          setForbiddenEmail(err.email ?? null);
          setAuthState("forbidden");
        } else {
          setAuthState("unauth");
        }
      });
  }, [refreshAll]);

  const activeJobsCount = useMemo(
    () =>
      jobs.filter((j) =>
        ["downloading", "downloaded", "compressing", "analyzing", "updating_dossier"].includes(j.status)
      ).length,
    [jobs]
  );

  // Auto-poll live queue every 3s while background jobs are running
  useEffect(() => {
    if (authState !== "authed" || activeJobsCount === 0) return;
    const timer = window.setInterval(() => {
      void refreshJobs().then(() => refreshOpponents());
    }, 3000);
    return () => window.clearInterval(timer);
  }, [authState, activeJobsCount, refreshJobs, refreshOpponents]);

  async function handleLogout() {
    await logout();
    setUser(null);
    setForbiddenEmail(null);
    if (window.location.pathname === "/forbidden") {
      window.history.replaceState({}, "", "/");
    }
    setAuthState("unauth");
  }

  function handleOpenBout(boutId: string) {
    setSelectedBoutId(boutId);
    setActiveTab("library");
  }

  function handleOpenOpponent(opponentId: number) {
    setSelectedOpponentId(opponentId);
    setActiveTab("dossiers");
  }

  if (authState === "loading") {
    return (
      <div className="min-h-screen bg-strip-bg flex items-center justify-center text-sm font-medium text-slate-600">
        Loading Kim Fencing Analyzer...
      </div>
    );
  }

  if (authState === "forbidden") {
    return <ForbiddenScreen email={forbiddenEmail} onResetAccount={handleLogout} />;
  }

  if (authState === "unauth" || !user) {
    return <LoginScreen authError={authErrorParam} />;
  }

  const tabs: { id: ActiveTab; label: string; shortLabel: string; icon: typeof PlusCircle }[] = [
    { id: "submit", label: "Submit & Queue", shortLabel: "Submit", icon: PlusCircle },
    { id: "library", label: "Bout Library", shortLabel: "Bouts", icon: Film },
    { id: "dashboard", label: "Habits & Trends", shortLabel: "Habits", icon: BarChart3 },
    { id: "dossiers", label: "Scouting Cards", shortLabel: "Scouting", icon: Users },
  ];

  return (
    <div className="min-h-screen bg-strip-bg pb-24 md:pb-10">
      {/* Top Bar */}
      <header className="sticky top-0 z-30 bg-white/95 backdrop-blur border-b border-strip-hairline">
        <div className="max-w-6xl mx-auto px-4 sm:px-6 h-16 flex items-center justify-between gap-3">
          <div className="flex items-center gap-2.5 min-w-0">
            <div className="w-9 h-9 rounded-xl bg-slate-900 text-white flex items-center justify-center shrink-0">
              <Swords className="w-4 h-4" />
            </div>
            <div className="min-w-0">
              <h1 className="text-sm sm:text-base font-extrabold tracking-tight text-slate-900 truncate">
                Kim Fencing Analyzer
              </h1>
              <p className="text-[11px] text-slate-500 hidden sm:block">
                Youth Women&apos;s Foil · Habit Tracking &amp; Living Dossiers
              </p>
            </div>
          </div>

          {/* Desktop Tab Switcher */}
          <nav aria-label="Primary navigation" className="hidden md:flex items-center gap-1 bg-slate-100 p-1 rounded-xl">
            {tabs.map((tab) => {
              const Icon = tab.icon;
              const isActive = activeTab === tab.id;
              return (
                <button
                  key={tab.id}
                  type="button"
                  onClick={() => setActiveTab(tab.id)}
                  className={`inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg text-xs font-semibold transition ${
                    isActive
                      ? "bg-white text-slate-900 shadow-sm"
                      : "text-slate-600 hover:text-slate-900"
                  }`}
                >
                  <Icon className="w-3.5 h-3.5" />
                  <span>{tab.label}</span>
                  {tab.id === "submit" && activeJobsCount > 0 ? (
                    <span className="font-mono text-[10px] bg-sky-700 text-white px-1.5 py-0.2 rounded-full">
                      {activeJobsCount}
                    </span>
                  ) : null}
                </button>
              );
            })}
          </nav>

          {/* User Chip & Logout */}
          <div className="flex items-center gap-2 shrink-0">
            <div className="hidden sm:flex items-center gap-1.5 text-xs text-slate-600 bg-slate-50 border border-slate-200 px-2.5 py-1.5 rounded-xl">
              <ShieldCheck className="w-3.5 h-3.5 text-emerald-700" />
              <span className="max-w-[140px] truncate font-medium">{user.email}</span>
            </div>
            <button
              type="button"
              onClick={() => void handleLogout()}
              title="Sign out"
              className="min-h-[38px] inline-flex items-center gap-1.5 rounded-xl border border-slate-200 bg-white px-2.5 text-xs font-semibold text-slate-700 hover:bg-slate-50"
            >
              <LogOut className="w-3.5 h-3.5" />
              <span className="hidden sm:inline">Sign out</span>
            </button>
          </div>
        </div>
      </header>

      {/* Main Content */}
      <main className="max-w-6xl mx-auto px-4 sm:px-6 pt-5 sm:pt-6">
        {activeTab === "submit" ? (
          <SubmitQueueTab
            fencers={fencers}
            opponents={opponents}
            jobs={jobs}
            onRefreshFencers={refreshFencers}
            onRefreshJobs={async () => {
              await refreshJobs();
              await refreshOpponents();
            }}
            onOpenBout={handleOpenBout}
            onOpenOpponent={handleOpenOpponent}
          />
        ) : null}

        {activeTab === "library" ? (
          <BoutLibraryTab
            fencers={fencers}
            selectedBoutId={selectedBoutId}
            onSelectBout={setSelectedBoutId}
            onOpenOpponent={handleOpenOpponent}
            onDataChanged={refreshOpponents}
          />
        ) : null}

        {activeTab === "dashboard" ? <HabitDashboardTab fencers={fencers} /> : null}

        {activeTab === "dossiers" ? (
          <OpponentDossiersTab
            opponents={opponents}
            selectedOpponentId={selectedOpponentId}
            onSelectOpponent={setSelectedOpponentId}
            onOpenBout={handleOpenBout}
            onRefreshOpponents={refreshOpponents}
          />
        ) : null}
      </main>

      {/* Mobile Bottom Navigation */}
      <nav
        aria-label="Mobile navigation"
        className="md:hidden fixed bottom-0 left-0 right-0 z-30 bg-white/95 backdrop-blur border-t border-strip-hairline grid grid-cols-4 px-1 py-1.5"
      >
        {tabs.map((tab) => {
          const Icon = tab.icon;
          const isActive = activeTab === tab.id;
          return (
            <button
              key={tab.id}
              type="button"
              onClick={() => setActiveTab(tab.id)}
              className={`relative min-h-[48px] flex flex-col items-center justify-center gap-0.5 rounded-xl text-[11px] font-semibold transition ${
                isActive ? "text-slate-900 bg-slate-100" : "text-slate-500"
              }`}
            >
              <Icon className="w-4 h-4" />
              <span>{tab.shortLabel}</span>
              {tab.id === "submit" && activeJobsCount > 0 ? (
                <span className="absolute top-1.5 right-4 font-mono text-[10px] bg-sky-700 text-white px-1.5 rounded-full">
                  {activeJobsCount}
                </span>
              ) : null}
            </button>
          );
        })}
      </nav>
    </div>
  );
}
export default App;
