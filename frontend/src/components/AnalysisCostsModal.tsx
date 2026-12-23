import { useCallback, useEffect, useState } from "react";
import { DollarSign, Loader2, RefreshCw, X } from "lucide-react";
import { getUsageSummary } from "../api";
import type { UsageCallRecord, UsageSummary } from "../types";

interface AnalysisCostsModalProps {
  onClose: () => void;
}

function formatUsd(amount: number): string {
  if (amount > 0 && amount < 0.01) {
    return `$${amount.toFixed(4)}`;
  }
  return `$${amount.toFixed(2)}`;
}

function formatTokens(count: number): string {
  if (count >= 1_000_000) return `${(count / 1_000_000).toFixed(2)}M`;
  if (count >= 1_000) return `${(count / 1_000).toFixed(1)}k`;
  return String(count);
}

function formatCallType(callType: string): { label: string; className: string } {
  switch (callType) {
    case "bout_analysis":
      return {
        label: "Bout Analysis",
        className: "bg-sky-50 text-sky-800 border-sky-200",
      };
    case "scouting_report":
      return {
        label: "Scouting Report",
        className: "bg-indigo-50 text-indigo-800 border-indigo-200",
      };
    case "bout_report_refresh":
      return {
        label: "Report Refresh",
        className: "bg-slate-100 text-slate-700 border-slate-200",
      };
    default:
      return {
        label: callType.replace(/_/g, " "),
        className: "bg-slate-100 text-slate-700 border-slate-200",
      };
  }
}

function formatShortTimestamp(iso: string): string {
  try {
    const dt = new Date(iso);
    if (Number.isNaN(dt.getTime())) return iso;
    return dt.toLocaleString(undefined, {
      month: "short",
      day: "numeric",
      hour: "numeric",
      minute: "2-digit",
    });
  } catch {
    return iso;
  }
}

interface IntegratedUsageRow {
  key: string;
  created_at: string;
  primary_call_type: string;
  label: string;
  model: string;
  mode: string | null;
  fps: number | null;
  clips: number | null;
  input_tokens: number;
  thought_tokens: number;
  tool_use_tokens: number;
  output_tokens: number;
  total_tokens: number;
  estimated_cost_usd: number;
  breakdown: string | null;
}

function groupUsageCalls(calls: UsageCallRecord[]): IntegratedUsageRow[] {
  const rows: IntegratedUsageRow[] = [];
  let i = 0;
  while (i < calls.length) {
    const cur = calls[i];
    const next = i + 1 < calls.length ? calls[i + 1] : null;
    const sameLabel =
      next !== null &&
      cur.label.trim().length > 0 &&
      cur.label.trim().toLowerCase() === next.label.trim().toLowerCase();
    const curMs = Date.parse(cur.created_at);
    const nextMs = next ? Date.parse(next.created_at) : NaN;
    const withinWindow =
      !Number.isNaN(curMs) && !Number.isNaN(nextMs) && Math.abs(curMs - nextMs) <= 10 * 60 * 1000;

    if (
      next &&
      sameLabel &&
      withinWindow &&
      cur.call_type === "scouting_report" &&
      (next.call_type === "bout_analysis" || next.call_type === "bout_report_refresh")
    ) {
      const primaryLabel = next.call_type === "bout_analysis" ? "Bout" : "Refresh";
      rows.push({
        key: `${next.id}-${cur.id}`,
        created_at: cur.created_at,
        primary_call_type: next.call_type,
        label: next.label,
        model: next.model || cur.model,
        mode: next.mode,
        fps: next.fps,
        clips: next.clips,
        input_tokens: next.input_tokens + cur.input_tokens,
        thought_tokens: next.thought_tokens + cur.thought_tokens,
        tool_use_tokens: next.tool_use_tokens + cur.tool_use_tokens,
        output_tokens: next.output_tokens + cur.output_tokens,
        total_tokens: next.total_tokens + cur.total_tokens,
        estimated_cost_usd: next.estimated_cost_usd + cur.estimated_cost_usd,
        breakdown: `${primaryLabel} ${formatUsd(next.estimated_cost_usd)} + Scouting ${formatUsd(cur.estimated_cost_usd)}`,
      });
      i += 2;
      continue;
    }

    rows.push({
      key: String(cur.id),
      created_at: cur.created_at,
      primary_call_type: cur.call_type,
      label: cur.label,
      model: cur.model,
      mode: cur.mode,
      fps: cur.fps,
      clips: cur.clips,
      input_tokens: cur.input_tokens,
      thought_tokens: cur.thought_tokens,
      tool_use_tokens: cur.tool_use_tokens,
      output_tokens: cur.output_tokens,
      total_tokens: cur.total_tokens,
      estimated_cost_usd: cur.estimated_cost_usd,
      breakdown: null,
    });
    i += 1;
  }
  return rows;
}

function formatModelBadge(row: IntegratedUsageRow): string {
  const shortModel = row.model.replace(/^gemini-/, "");
  const extras: string[] = [];
  if (row.mode === "agentic") {
    extras.push("agentic");
  } else if (row.fps) {
    extras.push(`${row.fps}fps`);
  }
  if (row.clips && row.clips > 1) {
    extras.push(`${row.clips} clips`);
  }
  return extras.length > 0 ? `${shortModel} · ${extras.join(" · ")}` : shortModel;
}

export function AnalysisCostsModal({ onClose }: AnalysisCostsModalProps) {
  const [summary, setSummary] = useState<UsageSummary | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  const loadUsage = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const data = await getUsageSummary();
      setSummary(data);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Could not load usage costs.");
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void loadUsage();
  }, [loadUsage]);

  useEffect(() => {
    function handleKeyDown(event: KeyboardEvent) {
      if (event.key === "Escape") onClose();
    }
    document.addEventListener("keydown", handleKeyDown);
    return () => document.removeEventListener("keydown", handleKeyDown);
  }, [onClose]);

  const integratedRows = summary ? groupUsageCalls(summary.recent_calls) : [];

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-slate-900/45 backdrop-blur-[1px] p-4"
      role="dialog"
      aria-modal="true"
      aria-labelledby="analysis-costs-title"
      onClick={onClose}
    >
      <div
        className="w-full max-w-xl max-h-[85vh] flex flex-col rounded-2xl border border-slate-200 bg-white shadow-xl overflow-hidden"
        onClick={(e) => e.stopPropagation()}
      >
        {/* Modal Header */}
        <div className="flex items-center justify-between gap-3 px-5 py-4 border-b border-slate-200">
          <div className="flex items-center gap-2">
            <span className="inline-flex items-center justify-center w-8 h-8 rounded-xl bg-emerald-50 border border-emerald-200 text-emerald-700">
              <DollarSign className="w-4 h-4" />
            </span>
            <div>
              <h2 id="analysis-costs-title" className="text-sm font-bold text-slate-900">
                Analysis Costs
              </h2>
              <p className="text-[11px] text-slate-500">
                Real-time estimated Gemini API spend (from token usage)
              </p>
            </div>
          </div>
          <div className="flex items-center gap-1.5">
            <button
              type="button"
              disabled={loading}
              onClick={() => void loadUsage()}
              title="Refresh costs"
              className="p-2 rounded-lg text-slate-500 hover:text-slate-900 hover:bg-slate-100 disabled:opacity-50 transition"
            >
              <RefreshCw className={`w-4 h-4 ${loading ? "animate-spin" : ""}`} />
            </button>
            <button
              type="button"
              onClick={onClose}
              aria-label="Close Analysis Costs"
              className="p-2 rounded-lg text-slate-500 hover:text-slate-900 hover:bg-slate-100 transition"
            >
              <X className="w-4 h-4" />
            </button>
          </div>
        </div>

        {/* Modal Body */}
        <div className="p-5 overflow-y-auto space-y-5">
          {error ? (
            <div className="rounded-xl border border-rose-200 bg-rose-50 px-3.5 py-2.5 text-xs font-medium text-rose-800">
              {error}
            </div>
          ) : loading && !summary ? (
            <div className="py-12 flex items-center justify-center gap-2 text-sm text-slate-500">
              <Loader2 className="w-4 h-4 animate-spin" /> Loading analysis costs...
            </div>
          ) : summary ? (
            <>
              {/* Summary Cards */}
              <div className="grid grid-cols-3 gap-2.5">
                {(
                  [
                    { title: "Today", data: summary.today },
                    { title: "This Month", data: summary.this_month },
                    { title: "All Time", data: summary.all_time },
                  ] as const
                ).map((bucket) => (
                  <div
                    key={bucket.title}
                    className="rounded-xl border border-slate-200 bg-slate-50/70 p-3"
                  >
                    <p className="text-[10px] font-semibold uppercase tracking-wider text-slate-500">
                      {bucket.title}
                    </p>
                    <p className="font-mono text-lg sm:text-xl font-bold text-slate-900 mt-1 tabular-nums">
                      {formatUsd(bucket.data.estimated_cost_usd)}
                    </p>
                    <p className="text-[11px] text-slate-500 mt-0.5 tabular-nums">
                      {bucket.data.calls} {bucket.data.calls === 1 ? "call" : "calls"} ·{" "}
                      {formatTokens(bucket.data.total_tokens)} tok
                    </p>
                  </div>
                ))}
              </div>

              {/* Recent Activity List */}
              <div className="space-y-2.5">
                <h3 className="text-xs font-bold uppercase tracking-wider text-slate-500">
                  Recent Analyses
                </h3>
                {integratedRows.length === 0 ? (
                  <div className="rounded-xl border border-dashed border-slate-200 p-6 text-center text-xs text-slate-500">
                    No tracked Gemini calls yet. Costs will appear here automatically as new bouts
                    are analyzed.
                  </div>
                ) : (
                  <ul className="divide-y divide-slate-100 rounded-xl border border-slate-200 overflow-hidden">
                    {integratedRows.map((row) => {
                      const badge = formatCallType(row.primary_call_type);
                      return (
                        <li
                          key={row.key}
                          className="px-3.5 py-2.5 bg-white flex items-start justify-between gap-3"
                        >
                          <div className="min-w-0 space-y-1">
                            <div className="flex flex-wrap items-center gap-1.5">
                              <span
                                className={`inline-flex items-center rounded-md border px-1.5 py-0.5 text-[10px] font-semibold ${badge.className}`}
                              >
                                {badge.label}
                              </span>
                              <span className="text-xs font-semibold text-slate-900 truncate">
                                {row.label || "Untitled"}
                              </span>
                            </div>
                            <p className="font-mono text-[10px] text-slate-500 tabular-nums">
                              {formatShortTimestamp(row.created_at)} · {formatModelBadge(row)} ·{" "}
                              {formatTokens(row.total_tokens)} tok (in{" "}
                              {formatTokens(row.input_tokens + row.tool_use_tokens)} / thk{" "}
                              {formatTokens(row.thought_tokens)} / out{" "}
                              {formatTokens(row.output_tokens)})
                            </p>
                            {row.breakdown ? (
                              <p className="text-[10px] text-slate-400 tabular-nums">
                                {row.breakdown}
                              </p>
                            ) : null}
                          </div>
                          <span className="font-mono text-xs font-bold text-slate-900 tabular-nums shrink-0 pt-0.5">
                            {formatUsd(row.estimated_cost_usd)}
                          </span>
                        </li>
                      );
                    })}
                  </ul>
                )}
              </div>
            </>
          ) : null}
        </div>
      </div>
    </div>
  );
}
