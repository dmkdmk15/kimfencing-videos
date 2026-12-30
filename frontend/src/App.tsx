import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  BarChart3,
  DollarSign,
  Film,
  Home,
  LogOut,
  PlusCircle,
  Settings,
  SlidersHorizontal,
  UserCog,
  Users,
} from "lucide-react";
import {
  ApiError,
  getAuthMe,
  getDashboardMetrics,
  getPublicConfig,
  listBouts,
  listFencers,
  listJobs,
  listOpponents,
  listScoutingReports,
  logout,
} from "./api";
import { AnalysisCostsModal } from "./components/AnalysisCostsModal";
import { AnalysisSettingsModal } from "./components/AnalysisSettingsModal";
import { ForbiddenScreen, LoadingScreen, LoginScreen } from "./components/AuthScreens";
import { BoutLibraryTab } from "./components/BoutLibraryTab";
import { FencerProfilesModal } from "./components/FencerProfilesModal";
import { buildInsightsCacheKey, HabitDashboardTab } from "./components/HabitDashboardTab";
import { HomeTab } from "./components/HomeTab";
import { OpponentDossiersTab } from "./components/OpponentDossiersTab";
import { SubmitQueueTab } from "./components/SubmitQueueTab";
import type {
  AnalysisJob,
  AuthUser,
  BoutSummary,
  DashboardMetrics,
  Fencer,
  OpponentSummary,
  PublicAppConfig,
} from "./types";

type ActiveTab = "home" | "submit" | "library" | "dashboard" | "dossiers";

const VALID_TABS: readonly ActiveTab[] = ["home", "library", "dossiers", "dashboard", "submit"];
const ACTIVE_TAB_STORAGE_KEY = "kf_active_tab";
const PENDING_DEEP_LINK_KEY = "kf_pending_deep_link";
const BOUTS_CACHE_KEY = "kf_cache_bouts_v1";
const SCOUTING_CACHE_KEY = "kf_cache_scouting_v1";
const INSIGHTS_CACHE_KEY = "kf_cache_insights_v1";

interface OpponentDeepLink {
  opponentId: number;
  fencerName: string | null;
}

function readCachedArray<T>(key: string): T[] {
  if (typeof window === "undefined") return [];
  try {
    const raw = window.localStorage.getItem(key);
    if (!raw) return [];
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed) ? (parsed as T[]) : [];
  } catch {
    return [];
  }
}

function writeCachedArray<T>(key: string, rows: T[]): void {
  if (typeof window === "undefined") return;
  try {
    window.localStorage.setItem(key, JSON.stringify(rows));
  } catch {
    // ignore quota / storage errors
  }
}

function readCachedRecord<T>(key: string): Record<string, T> {
  if (typeof window === "undefined") return {};
  try {
    const raw = window.localStorage.getItem(key);
    if (!raw) return {};
    const parsed = JSON.parse(raw);
    return parsed && typeof parsed === "object" && !Array.isArray(parsed)
      ? (parsed as Record<string, T>)
      : {};
  } catch {
    return {};
  }
}

function writeCachedRecord<T>(key: string, record: Record<string, T>): void {
  if (typeof window === "undefined") return;
  try {
    window.localStorage.setItem(key, JSON.stringify(record));
  } catch {
    // ignore quota / storage errors
  }
}

function isActiveTab(value: string | null | undefined): value is ActiveTab {
  return Boolean(value && (VALID_TABS as readonly string[]).includes(value));
}

function parseOpponentDeepLinkFromSearch(search: string): OpponentDeepLink | null {
  try {
    const params = new URLSearchParams(search);
    const rawOpp = params.get("opponent") || params.get("opponentId");
    if (!rawOpp) return null;
    const id = Number.parseInt(rawOpp, 10);
    if (!Number.isFinite(id) || id <= 0) return null;
    const rawFencer = params.get("fencer")?.trim() || "";
    return { opponentId: id, fencerName: rawFencer || null };
  } catch {
    return null;
  }
}

function getInitialDeepLink(): OpponentDeepLink | null {
  if (typeof window === "undefined") return null;
  const fromUrl = parseOpponentDeepLinkFromSearch(window.location.search);
  if (fromUrl) {
    try {
      window.sessionStorage.setItem(PENDING_DEEP_LINK_KEY, JSON.stringify(fromUrl));
    } catch {
      // ignore storage errors
    }
    return fromUrl;
  }
  try {
    const raw = window.sessionStorage.getItem(PENDING_DEEP_LINK_KEY);
    if (raw) {
      const parsed = JSON.parse(raw) as Partial<OpponentDeepLink>;
      if (typeof parsed.opponentId === "number" && parsed.opponentId > 0) {
        return {
          opponentId: parsed.opponentId,
          fencerName: typeof parsed.fencerName === "string" && parsed.fencerName.trim() ? parsed.fencerName.trim() : null,
        };
      }
    }
  } catch {
    // ignore storage errors
  }
  return null;
}

function getInitialActiveTab(initialDeepLink: OpponentDeepLink | null): ActiveTab {
  if (initialDeepLink) return "dossiers";
  if (typeof window !== "undefined") {
    const hashTab = window.location.hash.replace(/^#/, "");
    if (isActiveTab(hashTab)) return hashTab;
    try {
      const stored = window.sessionStorage.getItem(ACTIVE_TAB_STORAGE_KEY);
      if (isActiveTab(stored)) return stored;
    } catch {
      // ignore storage errors
    }
  }
  return "home";
}

export function App() {
  const initialDeepLink = useMemo(() => getInitialDeepLink(), []);
  const [authState, setAuthState] = useState<"loading" | "authed" | "unauth" | "forbidden">("loading");
  const [user, setUser] = useState<AuthUser | null>(null);
  const [forbiddenEmail, setForbiddenEmail] = useState<string | null>(null);

  const [activeTab, setActiveTab] = useState<ActiveTab>(() => getInitialActiveTab(initialDeepLink));
  const [fencers, setFencers] = useState<Fencer[]>([]);
  const [opponents, setOpponents] = useState<OpponentSummary[]>([]);
  const [bouts, setBouts] = useState<BoutSummary[]>(() => readCachedArray<BoutSummary>(BOUTS_CACHE_KEY));
  const [boutsLoaded, setBoutsLoaded] = useState<boolean>(
    () => readCachedArray<BoutSummary>(BOUTS_CACHE_KEY).length > 0
  );
  const [scoutingReports, setScoutingReports] = useState<OpponentSummary[]>(() =>
    readCachedArray<OpponentSummary>(SCOUTING_CACHE_KEY)
  );
  const [scoutingReportsLoaded, setScoutingReportsLoaded] = useState<boolean>(
    () => readCachedArray<OpponentSummary>(SCOUTING_CACHE_KEY).length > 0
  );
  const [insightsCache, setInsightsCache] = useState<Record<string, DashboardMetrics>>(() =>
    readCachedRecord<DashboardMetrics>(INSIGHTS_CACHE_KEY)
  );
  const [jobs, setJobs] = useState<AnalysisJob[]>([]);
  const [selectedBoutId, setSelectedBoutId] = useState<string | null>(null);
  const [selectedOpponentId, setSelectedOpponentId] = useState<number | null>(
    () => initialDeepLink?.opponentId ?? null
  );
  const [selectedOpponentFencer, setSelectedOpponentFencer] = useState<string | null>(
    () => initialDeepLink?.fencerName ?? null
  );
  const [settingsOpen, setSettingsOpen] = useState(false);
  const [activeSettingsModal, setActiveSettingsModal] = useState<
    "costs" | "fencers" | "analysis" | null
  >(null);
  const [appConfig, setAppConfig] = useState<PublicAppConfig>({
    app_name: "Bout Analyzer",
    default_club: "Maximum Fencing Club",
    default_weapon: "Women's Foil",
  });
  const [minSplashDone, setMinSplashDone] = useState(
    () =>
      typeof window !== "undefined" &&
      (window.location.pathname === "/forbidden" || initialDeepLink !== null)
  );
  const settingsMenuRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    if (authState === "authed") {
      try {
        window.sessionStorage.removeItem(PENDING_DEEP_LINK_KEY);
      } catch {
        // ignore storage errors
      }
    }
  }, [authState]);

  useEffect(() => {
    if (minSplashDone) return;
    const timer = window.setTimeout(() => setMinSplashDone(true), 2000);
    return () => window.clearTimeout(timer);
  }, [minSplashDone]);

  useEffect(() => {
    let active = true;
    getPublicConfig()
      .then((cfg) => {
        if (!active) return;
        setAppConfig(cfg);
        if (cfg.app_name) {
          document.title = cfg.app_name;
        }
      })
      .catch(() => {
        // fallback to default branding
      });
    return () => {
      active = false;
    };
  }, []);

  useEffect(() => {
    if (!settingsOpen) return;
    function handleOutsideClick(event: MouseEvent) {
      if (
        settingsMenuRef.current &&
        !settingsMenuRef.current.contains(event.target as Node)
      ) {
        setSettingsOpen(false);
      }
    }
    document.addEventListener("mousedown", handleOutsideClick);
    return () => document.removeEventListener("mousedown", handleOutsideClick);
  }, [settingsOpen]);

  useEffect(() => {
    try {
      window.sessionStorage.setItem(ACTIVE_TAB_STORAGE_KEY, activeTab);
    } catch {
      // ignore storage errors
    }
    if (window.location.pathname !== "/forbidden") {
      const params = new URLSearchParams(window.location.search);
      params.delete("opponentId");
      if (activeTab === "dossiers" && selectedOpponentId !== null) {
        params.set("opponent", String(selectedOpponentId));
        if (selectedOpponentFencer) {
          params.set("fencer", selectedOpponentFencer);
        } else {
          params.delete("fencer");
        }
      } else {
        params.delete("opponent");
        params.delete("fencer");
      }
      const queryStr = params.toString();
      const nextUrl = `${window.location.pathname}${queryStr ? `?${queryStr}` : ""}#${activeTab}`;
      if (`${window.location.pathname}${window.location.search}${window.location.hash}` !== nextUrl) {
        window.history.replaceState(null, "", nextUrl);
      }
    }
  }, [activeTab, selectedOpponentId, selectedOpponentFencer]);

  useEffect(() => {
    function handleNavigationChange() {
      const deepLink = parseOpponentDeepLinkFromSearch(window.location.search);
      if (deepLink) {
        setSelectedOpponentId(deepLink.opponentId);
        setSelectedOpponentFencer(deepLink.fencerName);
        setActiveTab("dossiers");
        return;
      }
      const hashTab = window.location.hash.replace(/^#/, "");
      if (isActiveTab(hashTab)) {
        setActiveTab(hashTab);
      }
    }
    window.addEventListener("hashchange", handleNavigationChange);
    window.addEventListener("popstate", handleNavigationChange);
    return () => {
      window.removeEventListener("hashchange", handleNavigationChange);
      window.removeEventListener("popstate", handleNavigationChange);
    };
  }, []);

  // Lock vertical scrolling on the Home Dashboard so it stays fixed to a single screen
  useEffect(() => {
    const lockScroll = authState === "authed" && activeTab === "home";
    if (lockScroll) {
      window.scrollTo(0, 0);
      document.documentElement.style.overflow = "hidden";
      document.body.style.overflow = "hidden";
      document.body.style.overscrollBehavior = "none";
    } else {
      document.documentElement.style.overflow = "";
      document.body.style.overflow = "";
      document.body.style.overscrollBehavior = "";
    }
    return () => {
      document.documentElement.style.overflow = "";
      document.body.style.overflow = "";
      document.body.style.overscrollBehavior = "";
    };
  }, [authState, activeTab]);

  const authErrorParam = useMemo(() => {
    const params = new URLSearchParams(window.location.search);
    return params.get("auth_error");
  }, []);

  const updateInsightsCache = useCallback((key: string, data: DashboardMetrics) => {
    setInsightsCache((prev) => {
      const next = { ...prev, [key]: data };
      writeCachedRecord(INSIGHTS_CACHE_KEY, next);
      return next;
    });
  }, []);

  const refreshInsights = useCallback(async (fencerNames?: string[]) => {
    const names =
      fencerNames && fencerNames.length > 0 ? fencerNames : ["Natalie Kim", "Rylie Kim"];
    const results = await Promise.all(
      names.map(async (name) => {
        try {
          const data = await getDashboardMetrics(name, "recent", "all", undefined, "all", "all");
          return [buildInsightsCacheKey(name, "recent", "all", "", "all", "all"), data] as const;
        } catch {
          return null;
        }
      })
    );
    const validEntries = results.filter(
      (entry): entry is readonly [string, DashboardMetrics] => entry !== null
    );
    if (validEntries.length > 0) {
      setInsightsCache((prev) => {
        const next = { ...prev };
        for (const [k, v] of validEntries) {
          next[k] = v;
        }
        writeCachedRecord(INSIGHTS_CACHE_KEY, next);
        return next;
      });
    }
  }, []);

  const refreshFencers = useCallback(async (): Promise<Fencer[]> => {
    const rows = await listFencers();
    setFencers(rows);
    return rows;
  }, []);

  const refreshOpponents = useCallback(async () => {
    const rows = await listOpponents();
    setOpponents(rows);
  }, []);

  const refreshBouts = useCallback(async () => {
    const rows = await listBouts({ fencer: "all" });
    setBouts(rows);
    setBoutsLoaded(true);
    writeCachedArray(BOUTS_CACHE_KEY, rows);
  }, []);

  const refreshScoutingReports = useCallback(async () => {
    const rows = await listScoutingReports("all");
    setScoutingReports(rows);
    setScoutingReportsLoaded(true);
    writeCachedArray(SCOUTING_CACHE_KEY, rows);
  }, []);

  const refreshJobs = useCallback(async () => {
    const rows = await listJobs();
    setJobs(rows);
  }, []);

  const refreshAll = useCallback(async () => {
    const [fencerRows] = await Promise.all([
      refreshFencers(),
      refreshOpponents(),
      refreshJobs(),
      refreshBouts(),
      refreshScoutingReports(),
      refreshInsights(),
    ]);
    const extraNames = fencerRows
      .map((f) => f.name)
      .filter((n) => n !== "Natalie Kim" && n !== "Rylie Kim");
    if (extraNames.length > 0) {
      void refreshInsights(extraNames);
    }
  }, [refreshFencers, refreshOpponents, refreshJobs, refreshBouts, refreshScoutingReports, refreshInsights]);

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
      .then((me) => {
        setUser(me);
        setAuthState("authed");
        void refreshAll().catch((err) => {
          console.error("Initial data refresh failed after authentication:", err);
        });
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

  const completedJobsCount = useMemo(
    () => jobs.filter((j) => j.status === "complete").length,
    [jobs]
  );

  // Auto-poll live queue every 3s while background jobs are running
  useEffect(() => {
    if (authState !== "authed" || activeJobsCount === 0) return;
    const timer = window.setInterval(() => {
      void refreshJobs();
    }, 3000);
    return () => window.clearInterval(timer);
  }, [authState, activeJobsCount, refreshJobs]);

  // Refresh bouts, opponents, scouting reports, and insights when a background job completes
  useEffect(() => {
    if (authState !== "authed" || completedJobsCount === 0) return;
    void Promise.all([
      refreshOpponents(),
      refreshBouts(),
      refreshScoutingReports(),
      refreshInsights(fencers.length > 0 ? fencers.map((f) => f.name) : undefined),
    ]);
  }, [authState, completedJobsCount, fencers, refreshOpponents, refreshBouts, refreshScoutingReports, refreshInsights]);

  async function handleLogout() {
    await logout();
    try {
      window.localStorage.removeItem(BOUTS_CACHE_KEY);
      window.localStorage.removeItem(SCOUTING_CACHE_KEY);
      window.localStorage.removeItem(INSIGHTS_CACHE_KEY);
    } catch {
      // ignore storage errors
    }
    setBouts([]);
    setBoutsLoaded(false);
    setScoutingReports([]);
    setScoutingReportsLoaded(false);
    setInsightsCache({});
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

  function handleOpenOpponent(opponentId: number, fencerName?: string) {
    setSelectedOpponentId(opponentId);
    setSelectedOpponentFencer(fencerName ?? null);
    setActiveTab("dossiers");
  }

  if (authState === "loading" || (!minSplashDone && authState !== "forbidden")) {
    return <LoadingScreen appName={appConfig.app_name} />;
  }

  if (authState === "forbidden") {
    return (
      <ForbiddenScreen
        email={forbiddenEmail}
        appName={appConfig.app_name}
        onResetAccount={handleLogout}
      />
    );
  }

  if (authState === "unauth" || !user) {
    return <LoginScreen authError={authErrorParam} appName={appConfig.app_name} />;
  }

  const tabs: { id: ActiveTab; label: string; shortLabel: string; icon: typeof PlusCircle }[] = [
    { id: "home", label: "Home", shortLabel: "Home", icon: Home },
    { id: "library", label: "Bout Library", shortLabel: "Bouts", icon: Film },
    { id: "dossiers", label: "Scouting Reports", shortLabel: "Scouting", icon: Users },
    { id: "dashboard", label: "Fencing Insights", shortLabel: "Insights", icon: BarChart3 },
    { id: "submit", label: "Add Bouts", shortLabel: "Add", icon: PlusCircle },
  ];

  return (
    <div
      className={`bg-strip-bg ${
        activeTab === "home"
          ? "h-[100dvh] overflow-hidden overscroll-none"
          : "min-h-screen pb-24 md:pb-10"
      }`}
    >
      {/* Top Bar — Clean 5-Tab Selector */}
      <header className="sticky top-0 z-30 bg-white/95 backdrop-blur border-b border-strip-hairline">
        <div className="max-w-6xl mx-auto px-4 sm:px-6 h-14 flex items-center justify-between gap-3">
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
                  className={`inline-flex items-center gap-1.5 px-3.5 py-1.5 rounded-lg text-xs font-semibold transition ${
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

          {/* Mobile active tab title */}
          <span className="md:hidden text-sm font-semibold text-slate-900">
            {activeTab === "home"
              ? appConfig.app_name
              : tabs.find((t) => t.id === activeTab)?.label}
          </span>

          {/* Signed-in email, Settings menu & Logout */}
          <div className="flex items-center gap-1.5 sm:gap-2 min-w-0 shrink-0">
            <span
              title={`Signed in as ${user.email}`}
              className="text-xs font-medium text-slate-500 bg-slate-50 border border-slate-200 px-2.5 py-1.5 rounded-xl max-w-[120px] sm:max-w-[210px] truncate"
            >
              {user.email}
            </span>
            <div ref={settingsMenuRef} className="relative shrink-0">
              <button
                type="button"
                aria-label="Settings"
                aria-haspopup="menu"
                aria-expanded={settingsOpen}
                title="Settings"
                onClick={() => setSettingsOpen((prev) => !prev)}
                className={`min-h-[36px] min-w-[36px] inline-flex items-center justify-center rounded-xl border px-2 text-xs font-semibold transition ${
                  settingsOpen
                    ? "border-slate-300 bg-slate-100 text-slate-900"
                    : "border-slate-200 bg-white text-slate-600 hover:text-slate-900 hover:bg-slate-50"
                }`}
              >
                <Settings className="w-3.5 h-3.5" />
              </button>
              {settingsOpen ? (
                <div
                  role="menu"
                  aria-label="Settings menu"
                  className="absolute right-0 mt-1.5 w-52 rounded-xl border border-slate-200 bg-white py-1 shadow-lg z-40"
                >
                  <button
                    type="button"
                    role="menuitem"
                    onClick={() => {
                      setSettingsOpen(false);
                      setActiveSettingsModal("costs");
                    }}
                    className="w-full px-3.5 py-2 text-left text-xs font-semibold text-slate-700 hover:bg-slate-50 hover:text-slate-900 flex items-center gap-2 transition"
                  >
                    <DollarSign className="w-3.5 h-3.5 text-emerald-600" />
                    Analysis Costs
                  </button>
                  <button
                    type="button"
                    role="menuitem"
                    onClick={() => {
                      setSettingsOpen(false);
                      setActiveSettingsModal("analysis");
                    }}
                    className="w-full px-3.5 py-2 text-left text-xs font-semibold text-slate-700 hover:bg-slate-50 hover:text-slate-900 flex items-center gap-2 transition"
                  >
                    <SlidersHorizontal className="w-3.5 h-3.5 text-slate-600" />
                    Analysis Settings
                  </button>
                  <button
                    type="button"
                    role="menuitem"
                    onClick={() => {
                      setSettingsOpen(false);
                      setActiveSettingsModal("fencers");
                    }}
                    className="w-full px-3.5 py-2 text-left text-xs font-semibold text-slate-700 hover:bg-slate-50 hover:text-slate-900 flex items-center gap-2 transition"
                  >
                    <UserCog className="w-3.5 h-3.5 text-sky-600" />
                    Fencer Profiles
                  </button>
                </div>
              ) : null}
            </div>
            <button
              type="button"
              onClick={() => void handleLogout()}
              title={`Sign out (${user.email})`}
              className="min-h-[36px] inline-flex items-center gap-1.5 rounded-xl border border-slate-200 bg-white px-2.5 text-xs font-semibold text-slate-600 hover:text-slate-900 hover:bg-slate-50 transition shrink-0"
            >
              <LogOut className="w-3.5 h-3.5" />
              <span className="hidden sm:inline">Sign out</span>
            </button>
          </div>
        </div>
      </header>

      {activeSettingsModal === "costs" ? (
        <AnalysisCostsModal onClose={() => setActiveSettingsModal(null)} />
      ) : null}
      {activeSettingsModal === "fencers" ? (
        <FencerProfilesModal
          fencers={fencers}
          defaultClub={appConfig.default_club}
          defaultWeapon={appConfig.default_weapon}
          hasDocsScope={Boolean(user.has_docs_scope)}
          onRefreshFencers={async () => {
            await refreshFencers();
          }}
          onClose={() => setActiveSettingsModal(null)}
        />
      ) : null}
      {activeSettingsModal === "analysis" ? (
        <AnalysisSettingsModal onClose={() => setActiveSettingsModal(null)} />
      ) : null}

      {/* Main Content */}
      <main className="max-w-6xl mx-auto px-4 sm:px-6 pt-5 sm:pt-6">
        {activeTab === "home" ? (
          <HomeTab
            fencers={fencers}
            opponents={opponents}
            bouts={bouts}
            boutsLoaded={boutsLoaded}
            scoutingReports={scoutingReports}
            jobs={jobs}
            onNavigateTab={setActiveTab}
            onOpenOpponent={handleOpenOpponent}
          />
        ) : null}

        <div className={activeTab === "submit" ? "" : "hidden"}>
          <SubmitQueueTab
            fencers={fencers}
            opponents={opponents}
            jobs={jobs}
            onRefreshFencers={async () => {
              await refreshFencers();
            }}
            onRefreshOpponents={refreshOpponents}
            onRefreshJobs={async () => {
              await Promise.all([
                refreshJobs(),
                refreshOpponents(),
                refreshBouts(),
                refreshScoutingReports(),
              ]);
            }}
            onOpenBout={handleOpenBout}
            onOpenOpponent={handleOpenOpponent}
          />
        </div>

        {activeTab === "library" ? (
          <BoutLibraryTab
            fencers={fencers}
            opponents={opponents}
            bouts={bouts}
            boutsLoaded={boutsLoaded}
            userEmail={user.email}
            selectedBoutId={selectedBoutId}
            onSelectBout={setSelectedBoutId}
            onOpenOpponent={handleOpenOpponent}
            onDataChanged={async () => {
              await Promise.all([
                refreshOpponents(),
                refreshBouts(),
                refreshScoutingReports(),
                refreshInsights(fencers.length > 0 ? fencers.map((f) => f.name) : undefined),
              ]);
            }}
          />
        ) : null}

        {activeTab === "dashboard" ? (
          <HabitDashboardTab
            fencers={fencers}
            insightsCache={insightsCache}
            onUpdateInsightsCache={updateInsightsCache}
          />
        ) : null}

        {activeTab === "dossiers" ? (
          <OpponentDossiersTab
            fencers={fencers}
            opponents={opponents}
            scoutingReports={scoutingReports}
            scoutingReportsLoaded={scoutingReportsLoaded}
            userEmail={user.email}
            selectedOpponentId={selectedOpponentId}
            selectedOpponentFencer={selectedOpponentFencer}
            onSelectOpponent={(id, fencerName) => {
              setSelectedOpponentId(id);
              setSelectedOpponentFencer(fencerName ?? null);
            }}
            onOpenBout={handleOpenBout}
            onRefreshOpponents={async () => {
              await Promise.all([refreshOpponents(), refreshScoutingReports()]);
            }}
          />
        ) : null}
      </main>

      {/* Mobile Bottom Navigation */}
      <nav
        aria-label="Mobile navigation"
        className="md:hidden fixed bottom-0 left-0 right-0 z-30 bg-white/95 backdrop-blur border-t border-strip-hairline grid grid-cols-5 gap-1 px-1.5 py-1.5"
      >
        {tabs.map((tab) => {
          const Icon = tab.icon;
          const isActive = activeTab === tab.id;
          return (
            <button
              key={tab.id}
              type="button"
              onClick={() => setActiveTab(tab.id)}
              aria-current={isActive ? "page" : undefined}
              className={`relative min-h-[48px] flex flex-col items-center justify-center gap-0.5 rounded-xl text-[10px] sm:text-[11px] transition ${
                isActive
                  ? "bg-[#131A2D] text-white font-bold shadow-sm ring-2 ring-pink-500/45"
                  : "text-slate-500 font-semibold hover:text-slate-800"
              }`}
            >
              <Icon className={`w-4 h-4 ${isActive ? "text-pink-300" : ""}`} />
              <span>{tab.shortLabel}</span>
              {tab.id === "submit" && activeJobsCount > 0 ? (
                <span className="absolute top-1 right-2.5 font-mono text-[10px] bg-pink-600 text-white px-1.5 rounded-full">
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
