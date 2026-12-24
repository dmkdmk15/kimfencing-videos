import { useEffect, useState } from "react";
import { Check, Loader2, Plus, Trash2, UserCog, X } from "lucide-react";
import { createFencer, deleteFencer, updateFencer } from "../api";
import type { Fencer } from "../types";

interface FencerProfilesModalProps {
  fencers: Fencer[];
  defaultClub?: string;
  defaultWeapon?: "Women's Foil" | "Men's Foil";
  onRefreshFencers: () => Promise<void>;
  onClose: () => void;
}

interface FencerDraft {
  handedness: "Right" | "Left";
  weapon: "Women's Foil" | "Men's Foil";
  club: string;
  age_categories: string;
  focus_areas: string;
}

export function FencerProfilesModal({
  fencers,
  defaultClub = "Maximum Fencing Club",
  defaultWeapon = "Women's Foil",
  onRefreshFencers,
  onClose,
}: FencerProfilesModalProps) {
  const [drafts, setDrafts] = useState<Record<number, FencerDraft>>(() => {
    const initial: Record<number, FencerDraft> = {};
    for (const f of fencers) {
      initial[f.id] = {
        handedness: f.handedness,
        weapon: f.weapon === "Men's Foil" ? "Men's Foil" : "Women's Foil",
        club: f.club || "",
        age_categories: f.age_categories || "",
        focus_areas: f.focus_areas || "",
      };
    }
    return initial;
  });

  useEffect(() => {
    setDrafts((prev) => {
      const next = { ...prev };
      for (const f of fencers) {
        if (!next[f.id]) {
          next[f.id] = {
            handedness: f.handedness,
            weapon: f.weapon === "Men's Foil" ? "Men's Foil" : "Women's Foil",
            club: f.club || "",
            age_categories: f.age_categories || "",
            focus_areas: f.focus_areas || "",
          };
        }
      }
      return next;
    });
  }, [fencers]);

  const [savingId, setSavingId] = useState<number | null>(null);
  const [savedId, setSavedId] = useState<number | null>(null);
  const [deletingId, setDeletingId] = useState<number | null>(null);
  const [error, setError] = useState<string | null>(null);

  const [showAddForm, setShowAddForm] = useState(false);
  const [adding, setAdding] = useState(false);
  const [newName, setNewName] = useState("");
  const [newWeapon, setNewWeapon] = useState<"Women's Foil" | "Men's Foil">(defaultWeapon);
  const [newHand, setNewHand] = useState<"Right" | "Left">("Right");
  const [newClub, setNewClub] = useState(defaultClub);
  const [newAgeCategories, setNewAgeCategories] = useState("");
  const [newFocusAreas, setNewFocusAreas] = useState("");

  useEffect(() => {
    function handleKeyDown(event: KeyboardEvent) {
      if (event.key === "Escape") onClose();
    }
    document.addEventListener("keydown", handleKeyDown);
    return () => document.removeEventListener("keydown", handleKeyDown);
  }, [onClose]);

  function updateDraft(id: number, patch: Partial<FencerDraft>) {
    setDrafts((prev) => ({
      ...prev,
      [id]: { ...prev[id], ...patch },
    }));
  }

  async function handleSave(fencerId: number) {
    const draft = drafts[fencerId];
    if (!draft) return;
    setSavingId(fencerId);
    setError(null);
    try {
      await updateFencer(fencerId, draft);
      await onRefreshFencers();
      setSavedId(fencerId);
      window.setTimeout(() => {
        setSavedId((cur) => (cur === fencerId ? null : cur));
      }, 2500);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Could not save fencer profile.");
    } finally {
      setSavingId(null);
    }
  }

  async function handleAddFencer() {
    const trimmed = newName.trim();
    if (!trimmed) {
      setError("Please enter a fencer name.");
      return;
    }
    setAdding(true);
    setError(null);
    try {
      await createFencer({
        name: trimmed,
        handedness: newHand,
        weapon: newWeapon,
        club: newClub.trim(),
        age_categories: newAgeCategories.trim(),
        focus_areas: newFocusAreas.trim(),
      });
      await onRefreshFencers();
      setNewName("");
      setNewAgeCategories("");
      setNewFocusAreas("");
      setShowAddForm(false);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Could not add fencer.");
    } finally {
      setAdding(false);
    }
  }

  async function handleDeleteFencer(fencer: Fencer) {
    setDeletingId(fencer.id);
    setError(null);
    try {
      await deleteFencer(fencer.id);
      await onRefreshFencers();
    } catch (err) {
      setError(err instanceof Error ? err.message : "Could not remove fencer.");
    } finally {
      setDeletingId(null);
    }
  }

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-slate-900/45 backdrop-blur-[1px] p-4"
      role="dialog"
      aria-modal="true"
      aria-labelledby="fencer-profiles-title"
      onClick={onClose}
    >
      <div
        className="w-full max-w-xl max-h-[85vh] flex flex-col rounded-2xl border border-slate-200 bg-white shadow-xl overflow-hidden"
        onClick={(e) => e.stopPropagation()}
      >
        {/* Header */}
        <div className="flex items-center justify-between gap-3 px-5 py-4 border-b border-slate-200">
          <div className="flex items-center gap-2">
            <span className="inline-flex items-center justify-center w-8 h-8 rounded-xl bg-sky-50 border border-sky-200 text-sky-700">
              <UserCog className="w-4 h-4" />
            </span>
            <div>
              <h2 id="fencer-profiles-title" className="text-sm font-bold text-slate-900">
                Fencer Profiles &amp; Focus Areas
              </h2>
              <p className="text-[11px] text-slate-500">
                Weapon and focus areas are injected into every Gemini bout analysis prompt
              </p>
            </div>
          </div>
          <div className="flex items-center gap-1.5">
            {!showAddForm ? (
              <button
                type="button"
                onClick={() => {
                  setError(null);
                  setShowAddForm(true);
                }}
                className="min-h-[32px] inline-flex items-center gap-1 rounded-lg border border-slate-200 bg-white px-2.5 text-xs font-semibold text-slate-700 hover:bg-slate-50 hover:text-slate-900 transition"
              >
                <Plus className="w-3.5 h-3.5" />
                Add Fencer
              </button>
            ) : null}
            <button
              type="button"
              onClick={onClose}
              aria-label="Close Fencer Profiles"
              className="p-2 rounded-lg text-slate-500 hover:text-slate-900 hover:bg-slate-100 transition"
            >
              <X className="w-4 h-4" />
            </button>
          </div>
        </div>

        {/* Body */}
        <div className="p-5 overflow-y-auto space-y-4">
          {error ? (
            <div className="rounded-xl border border-rose-200 bg-rose-50 px-3.5 py-2.5 text-xs font-medium text-rose-800">
              {error}
            </div>
          ) : null}

          {showAddForm ? (
            <div className="rounded-xl border border-sky-200 bg-sky-50/40 p-4 space-y-3">
              <div className="flex items-center justify-between gap-2">
                <h3 className="text-xs font-bold uppercase tracking-wider text-sky-900">
                  Add New Fencer
                </h3>
                <button
                  type="button"
                  onClick={() => setShowAddForm(false)}
                  className="text-xs font-medium text-slate-500 hover:text-slate-800"
                >
                  Cancel
                </button>
              </div>
              <div className="grid grid-cols-1 sm:grid-cols-12 gap-2.5">
                <div className="sm:col-span-5">
                  <label className="block text-[10px] font-semibold uppercase tracking-wider text-slate-500 mb-1">
                    Full Name
                  </label>
                  <input
                    type="text"
                    value={newName}
                    onChange={(e) => setNewName(e.target.value)}
                    placeholder="e.g., Alex Smith"
                    className="w-full h-9 rounded-lg border border-slate-300 bg-white px-2.5 text-xs text-slate-900 focus:outline-none focus:ring-2 focus:ring-sky-600"
                  />
                </div>
                <div className="sm:col-span-4">
                  <label className="block text-[10px] font-semibold uppercase tracking-wider text-slate-500 mb-1">
                    Weapon
                  </label>
                  <select
                    value={newWeapon}
                    onChange={(e) =>
                      setNewWeapon(e.target.value as "Women's Foil" | "Men's Foil")
                    }
                    className="w-full h-9 rounded-lg border border-slate-300 bg-white px-2 text-xs text-slate-900 focus:outline-none focus:ring-2 focus:ring-sky-600"
                  >
                    <option value="Women's Foil">Women's Foil</option>
                    <option value="Men's Foil">Men's Foil</option>
                  </select>
                </div>
                <div className="sm:col-span-3">
                  <label className="block text-[10px] font-semibold uppercase tracking-wider text-slate-500 mb-1">
                    Hand
                  </label>
                  <select
                    value={newHand}
                    onChange={(e) => setNewHand(e.target.value as "Right" | "Left")}
                    className="w-full h-9 rounded-lg border border-slate-300 bg-white px-2 text-xs text-slate-900 focus:outline-none focus:ring-2 focus:ring-sky-600"
                  >
                    <option value="Right">Right</option>
                    <option value="Left">Left</option>
                  </select>
                </div>
              </div>
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
                <div>
                  <label className="block text-[10px] font-semibold uppercase tracking-wider text-slate-500 mb-1">
                    Age Categories
                  </label>
                  <input
                    type="text"
                    value={newAgeCategories}
                    onChange={(e) => setNewAgeCategories(e.target.value)}
                    placeholder="e.g., Y14 / Cadet"
                    className="w-full h-9 rounded-lg border border-slate-300 bg-white px-2.5 text-xs text-slate-900 focus:outline-none focus:ring-2 focus:ring-sky-600"
                  />
                </div>
                <div>
                  <label className="block text-[10px] font-semibold uppercase tracking-wider text-slate-500 mb-1">
                    Club
                  </label>
                  <input
                    type="text"
                    value={newClub}
                    onChange={(e) => setNewClub(e.target.value)}
                    placeholder="Club name"
                    className="w-full h-9 rounded-lg border border-slate-300 bg-white px-2.5 text-xs text-slate-900 focus:outline-none focus:ring-2 focus:ring-sky-600"
                  />
                </div>
              </div>
              <div>
                <label className="block text-[10px] font-semibold uppercase tracking-wider text-slate-500 mb-1">
                  Current Focus Areas (Optional)
                </label>
                <textarea
                  rows={2}
                  value={newFocusAreas}
                  onChange={(e) => setNewFocusAreas(e.target.value)}
                  placeholder="What technical/tactical habits should Gemini prioritize watching for?"
                  className="w-full rounded-lg border border-slate-300 bg-white px-3 py-2 text-xs leading-relaxed text-slate-900 focus:outline-none focus:ring-2 focus:ring-sky-600"
                />
              </div>
              <div className="flex justify-end">
                <button
                  type="button"
                  disabled={adding || !newName.trim()}
                  onClick={() => void handleAddFencer()}
                  className="min-h-[34px] inline-flex items-center gap-1.5 rounded-lg bg-slate-900 px-3.5 text-xs font-semibold text-white hover:bg-slate-800 disabled:opacity-50 transition"
                >
                  {adding ? (
                    <>
                      <Loader2 className="w-3.5 h-3.5 animate-spin" />
                      Adding...
                    </>
                  ) : (
                    <>
                      <Plus className="w-3.5 h-3.5" />
                      Add Fencer
                    </>
                  )}
                </button>
              </div>
            </div>
          ) : null}

          {fencers.map((fencer) => {
            const fencerWeapon: "Women's Foil" | "Men's Foil" =
              fencer.weapon === "Men's Foil" ? "Men's Foil" : "Women's Foil";
            const draft = drafts[fencer.id] ?? {
              handedness: fencer.handedness,
              weapon: fencerWeapon,
              club: fencer.club || "",
              age_categories: fencer.age_categories || "",
              focus_areas: fencer.focus_areas || "",
            };
            const isSaving = savingId === fencer.id;
            const isSaved = savedId === fencer.id;
            const isDeleting = deletingId === fencer.id;
            const isDirty =
              draft.handedness !== fencer.handedness ||
              draft.weapon !== fencerWeapon ||
              draft.club.trim() !== (fencer.club || "").trim() ||
              draft.age_categories.trim() !== (fencer.age_categories || "").trim() ||
              draft.focus_areas.trim() !== (fencer.focus_areas || "").trim();

            return (
              <div
                key={fencer.id}
                className="rounded-xl border border-slate-200 bg-slate-50/50 p-4 space-y-3"
              >
                <div className="flex items-center justify-between gap-2">
                  <h3 className="text-sm font-bold text-slate-900">{fencer.name}</h3>
                  <div className="flex items-center gap-1.5">
                    {fencers.length > 1 ? (
                      <button
                        type="button"
                        disabled={isDeleting || isSaving}
                        onClick={() => void handleDeleteFencer(fencer)}
                        title="Remove fencer (only allowed if no bouts logged)"
                        aria-label={`Remove ${fencer.name}`}
                        className="p-1.5 rounded-lg text-slate-400 hover:text-rose-600 hover:bg-rose-50 transition disabled:opacity-50"
                      >
                        {isDeleting ? (
                          <Loader2 className="w-3.5 h-3.5 animate-spin" />
                        ) : (
                          <Trash2 className="w-3.5 h-3.5" />
                        )}
                      </button>
                    ) : null}
                    <button
                      type="button"
                      disabled={isSaving || !isDirty}
                      onClick={() => void handleSave(fencer.id)}
                      className={`min-h-[32px] inline-flex items-center gap-1.5 rounded-lg px-3 text-xs font-semibold transition ${
                        isSaved
                          ? "bg-emerald-600 text-white"
                          : isDirty
                          ? "bg-slate-900 text-white hover:bg-slate-800"
                          : "bg-slate-200 text-slate-500 cursor-not-allowed"
                      }`}
                    >
                      {isSaving ? (
                        <>
                          <Loader2 className="w-3.5 h-3.5 animate-spin" />
                          Saving...
                        </>
                      ) : isSaved ? (
                        <>
                          <Check className="w-3.5 h-3.5" />
                          Saved
                        </>
                      ) : (
                        "Save"
                      )}
                    </button>
                  </div>
                </div>

                <div className="grid grid-cols-2 sm:grid-cols-12 gap-2.5">
                  <div className="col-span-2 sm:col-span-4">
                    <label className="block text-[10px] font-semibold uppercase tracking-wider text-slate-500 mb-1">
                      Age Categories
                    </label>
                    <input
                      type="text"
                      value={draft.age_categories}
                      onChange={(e) => updateDraft(fencer.id, { age_categories: e.target.value })}
                      placeholder="e.g., Y14 / Cadet / Junior"
                      className="w-full h-9 rounded-lg border border-slate-300 bg-white px-2.5 text-xs text-slate-900 focus:outline-none focus:ring-2 focus:ring-sky-600"
                    />
                  </div>
                  <div className="col-span-2 sm:col-span-3">
                    <label className="block text-[10px] font-semibold uppercase tracking-wider text-slate-500 mb-1">
                      Club
                    </label>
                    <input
                      type="text"
                      value={draft.club}
                      onChange={(e) => updateDraft(fencer.id, { club: e.target.value })}
                      placeholder="Club name"
                      className="w-full h-9 rounded-lg border border-slate-300 bg-white px-2.5 text-xs text-slate-900 focus:outline-none focus:ring-2 focus:ring-sky-600"
                    />
                  </div>
                  <div className="col-span-1 sm:col-span-3">
                    <label className="block text-[10px] font-semibold uppercase tracking-wider text-slate-500 mb-1">
                      Weapon
                    </label>
                    <select
                      value={draft.weapon}
                      onChange={(e) =>
                        updateDraft(fencer.id, {
                          weapon: e.target.value as "Women's Foil" | "Men's Foil",
                        })
                      }
                      className="w-full h-9 rounded-lg border border-slate-300 bg-white px-2 text-xs text-slate-900 focus:outline-none focus:ring-2 focus:ring-sky-600"
                    >
                      <option value="Women's Foil">Women's Foil</option>
                      <option value="Men's Foil">Men's Foil</option>
                    </select>
                  </div>
                  <div className="col-span-1 sm:col-span-2">
                    <label className="block text-[10px] font-semibold uppercase tracking-wider text-slate-500 mb-1">
                      Hand
                    </label>
                    <select
                      value={draft.handedness}
                      onChange={(e) =>
                        updateDraft(fencer.id, {
                          handedness: e.target.value as "Right" | "Left",
                        })
                      }
                      className="w-full h-9 rounded-lg border border-slate-300 bg-white px-2 text-xs text-slate-900 focus:outline-none focus:ring-2 focus:ring-sky-600"
                    >
                      <option value="Right">Right</option>
                      <option value="Left">Left</option>
                    </select>
                  </div>
                </div>

                <div>
                  <label className="block text-[10px] font-semibold uppercase tracking-wider text-slate-500 mb-1">
                    Current Focus Areas
                  </label>
                  <textarea
                    rows={3}
                    value={draft.focus_areas}
                    onChange={(e) => updateDraft(fencer.id, { focus_areas: e.target.value })}
                    placeholder="What technical/tactical habits should Gemini prioritize watching for?"
                    className="w-full rounded-lg border border-slate-300 bg-white px-3 py-2 text-xs leading-relaxed text-slate-900 focus:outline-none focus:ring-2 focus:ring-sky-600"
                  />
                </div>
              </div>
            );
          })}
        </div>
      </div>
    </div>
  );
}
