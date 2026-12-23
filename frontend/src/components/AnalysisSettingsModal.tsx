import { useEffect, useState } from "react";
import { Check, Loader2, SlidersHorizontal, X } from "lucide-react";
import { getAnalysisSettings, updateAnalysisSettings } from "../api";
import type { AnalysisSettings } from "../types";

interface AnalysisSettingsModalProps {
  onClose: () => void;
}

const FPS_OPTIONS = [
  { value: 1.0, label: "1.0 fps", sub: "Lowest cost (~33% less video tokens)" },
  { value: 1.5, label: "1.5 fps", sub: "Recommended balance" },
  { value: 2.0, label: "2.0 fps", sub: "Highest frame density" },
] as const;

const MODEL_OPTIONS = [
  {
    value: "gemini-4-hydrogen" as const,
    label: "Gemini 4 Hydrogen",
    sub: "$1.50 / $7.50 per 1M · Recommended (~$0.18 Pool / ~$0.40 DE)",
  },
  {
    value: "gemini-4-neon" as const,
    label: "Gemini 4 Neon",
    sub: "$3.00 / $15.00 per 1M · 2× cost, deeper reasoning",
  },
] as const;

export function AnalysisSettingsModal({ onClose }: AnalysisSettingsModalProps) {
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [saved, setSaved] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const [fps, setFps] = useState<number>(1.5);
  const [model, setModel] = useState<AnalysisSettings["gemini_model"]>("gemini-4-hydrogen");

  useEffect(() => {
    let active = true;
    setLoading(true);
    getAnalysisSettings()
      .then((data) => {
        if (!active) return;
        setFps(data.gemini_video_fps);
        setModel(data.gemini_model);
      })
      .catch((err) => {
        if (active) setError(err instanceof Error ? err.message : "Could not load settings.");
      })
      .finally(() => {
        if (active) setLoading(false);
      });
    return () => {
      active = false;
    };
  }, []);

  useEffect(() => {
    function handleKeyDown(event: KeyboardEvent) {
      if (event.key === "Escape") onClose();
    }
    document.addEventListener("keydown", handleKeyDown);
    return () => document.removeEventListener("keydown", handleKeyDown);
  }, [onClose]);

  async function handleSave() {
    setSaving(true);
    setError(null);
    setSaved(false);

    try {
      const updated = await updateAnalysisSettings({
        gemini_video_fps: fps,
        gemini_model: model,
      });
      setFps(updated.gemini_video_fps);
      setModel(updated.gemini_model);
      setSaved(true);
      window.setTimeout(() => setSaved(false), 2500);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Could not save analysis settings.");
    } finally {
      setSaving(false);
    }
  }

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-slate-900/45 backdrop-blur-[1px] p-4"
      role="dialog"
      aria-modal="true"
      aria-labelledby="analysis-settings-title"
      onClick={onClose}
    >
      <div
        className="w-full max-w-lg max-h-[85vh] flex flex-col rounded-2xl border border-slate-200 bg-white shadow-xl overflow-hidden"
        onClick={(e) => e.stopPropagation()}
      >
        {/* Header */}
        <div className="flex items-center justify-between gap-3 px-5 py-4 border-b border-slate-200">
          <div className="flex items-center gap-2">
            <span className="inline-flex items-center justify-center w-8 h-8 rounded-xl bg-slate-100 border border-slate-200 text-slate-700">
              <SlidersHorizontal className="w-4 h-4" />
            </span>
            <div>
              <h2 id="analysis-settings-title" className="text-sm font-bold text-slate-900">
                Analysis Settings
              </h2>
              <p className="text-[11px] text-slate-500">
                Applies immediately to the next bout — no server restart needed
              </p>
            </div>
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label="Close Analysis Settings"
            className="p-2 rounded-lg text-slate-500 hover:text-slate-900 hover:bg-slate-100 transition"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        {/* Body */}
        <div className="p-5 overflow-y-auto space-y-5">
          {error ? (
            <div className="rounded-xl border border-rose-200 bg-rose-50 px-3.5 py-2.5 text-xs font-medium text-rose-800">
              {error}
            </div>
          ) : null}

          {loading ? (
            <div className="py-10 flex items-center justify-center gap-2 text-sm text-slate-500">
              <Loader2 className="w-4 h-4 animate-spin" /> Loading settings...
            </div>
          ) : (
            <>
              {/* Video FPS */}
              <div className="space-y-2">
                <label className="block text-xs font-bold uppercase tracking-wider text-slate-600">
                  Video Sampling Rate (FPS)
                </label>
                <div className="grid grid-cols-3 gap-2">
                  {FPS_OPTIONS.map((opt) => {
                    const active = Math.abs(fps - opt.value) < 0.01;
                    return (
                      <button
                        key={opt.value}
                        type="button"
                        onClick={() => setFps(opt.value)}
                        className={`rounded-xl border p-3 text-left transition ${
                          active
                            ? "border-sky-600 bg-sky-50/70 ring-1 ring-sky-600"
                            : "border-slate-200 bg-white hover:bg-slate-50"
                        }`}
                      >
                        <p className="font-mono text-sm font-bold text-slate-900">{opt.label}</p>
                        <p className="text-[10px] text-slate-500 mt-0.5 leading-snug">{opt.sub}</p>
                      </button>
                    );
                  })}
                </div>
              </div>

              {/* Gemini Model */}
              <div className="space-y-2">
                <label className="block text-xs font-bold uppercase tracking-wider text-slate-600">
                  AI Model
                </label>
                <div className="space-y-2">
                  {MODEL_OPTIONS.map((opt) => {
                    const active = model === opt.value;
                    return (
                      <button
                        key={opt.value}
                        type="button"
                        onClick={() => setModel(opt.value)}
                        className={`w-full rounded-xl border px-3.5 py-3 text-left transition ${
                          active
                            ? "border-sky-600 bg-sky-50/70 ring-1 ring-sky-600"
                            : "border-slate-200 bg-white hover:bg-slate-50"
                        }`}
                      >
                        <p className="text-xs font-bold text-slate-900">{opt.label}</p>
                        <p className="text-[11px] text-slate-500 mt-0.5">{opt.sub}</p>
                      </button>
                    );
                  })}
                </div>
              </div>
            </>
          )}
        </div>

        {/* Footer */}
        <div className="flex items-center justify-end gap-2 px-5 py-3.5 border-t border-slate-200 bg-slate-50/70">
          <button
            type="button"
            onClick={onClose}
            className="min-h-[38px] rounded-xl border border-slate-200 bg-white px-4 text-xs font-semibold text-slate-700 hover:bg-slate-50 transition"
          >
            Close
          </button>
          <button
            type="button"
            disabled={loading || saving}
            onClick={() => void handleSave()}
            className={`min-h-[38px] inline-flex items-center gap-1.5 rounded-xl px-4 text-xs font-semibold text-white transition disabled:opacity-60 ${
              saved ? "bg-emerald-600" : "bg-slate-900 hover:bg-slate-800"
            }`}
          >
            {saving ? (
              <>
                <Loader2 className="w-3.5 h-3.5 animate-spin" />
                Saving...
              </>
            ) : saved ? (
              <>
                <Check className="w-3.5 h-3.5" />
                Saved!
              </>
            ) : (
              "Save Settings"
            )}
          </button>
        </div>
      </div>
    </div>
  );
}
