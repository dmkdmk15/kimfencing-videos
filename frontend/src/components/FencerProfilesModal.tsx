import { useEffect, useRef, useState } from "react";
import {
  Check,
  ChevronDown,
  ChevronUp,
  ExternalLink,
  FileText,
  Loader2,
  Pencil,
  Plus,
  RefreshCw,
  Trash2,
  Upload,
  UserCog,
  X,
} from "lucide-react";
import {
  ApiError,
  createFencer,
  deleteFencerNote,
  ingestFencerNotes,
  listFencerNotes,
  syncFencerGoogleDoc,
  updateFencer,
} from "../api";
import type { Fencer, FencerNote } from "../types";

interface FencerProfilesModalProps {
  fencers: Fencer[];
  defaultClub?: string;
  defaultWeapon?: "Women's Foil" | "Men's Foil";
  hasDocsScope?: boolean;
  onRefreshFencers: () => Promise<void>;
  onClose: () => void;
}

interface FencerDraft {
  handedness: "Right" | "Left";
  weapon: "Women's Foil" | "Men's Foil";
  club: string;
  age_categories: string;
  focus_areas: string;
  development_profile: string;
  notes_doc_url: string;
}

function buildDraftFromFencer(f: Fencer): FencerDraft {
  return {
    handedness: f.handedness,
    weapon: f.weapon === "Men's Foil" ? "Men's Foil" : "Women's Foil",
    club: f.club || "",
    age_categories: f.age_categories || "",
    focus_areas: f.focus_areas || "",
    development_profile: f.development_profile || "",
    notes_doc_url: f.notes_doc_url || "",
  };
}

function renderInlineRichText(text: string) {
  // Render **bold** segments cleanly; if no ** markers, bold a short leading "Label:" prefix.
  if (text.includes("**")) {
    const parts = text.split(/(\*\*[^*]+\*\*)/g);
    return parts.map((part, idx) => {
      if (part.startsWith("**") && part.endsWith("**") && part.length > 4) {
        return (
          <strong key={idx} className="font-semibold text-slate-900">
            {part.slice(2, -2)}
          </strong>
        );
      }
      return <span key={idx}>{part}</span>;
    });
  }
  const colonMatch = text.match(/^([A-Za-z0-9 &/'-]{2,36}:)\s+(.*)$/);
  if (colonMatch) {
    return (
      <>
        <strong className="font-semibold text-slate-900">{colonMatch[1]}</strong>{" "}
        <span>{colonMatch[2]}</span>
      </>
    );
  }
  return text;
}

function FormattedNotesBlock({
  text,
  emptyText,
  compact = false,
}: {
  text?: string | null;
  emptyText: string;
  compact?: boolean;
}) {
  const cleaned = (text || "").trim();
  if (!cleaned) {
    return <p className="italic text-slate-400 text-xs">{emptyText}</p>;
  }

  const rawLines = cleaned
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter(Boolean);

  const textSize = compact ? "text-[11px]" : "text-xs";

  // Group consecutive bullets so lists have crisp spacing
  type Block =
    | { kind: "heading"; text: string }
    | { kind: "bullets"; items: string[] }
    | { kind: "paragraph"; text: string };

  const blocks: Block[] = [];
  for (const line of rawLines) {
    const headingMatch = line.match(/^#{1,4}\s+(.+)$/);
    if (headingMatch) {
      blocks.push({ kind: "heading", text: headingMatch[1].replace(/\*\*/g, "").trim() });
      continue;
    }
    const bulletMatch = line.match(/^(?:[-*•]|\d+[.)])\s+(.+)$/);
    if (bulletMatch) {
      const last = blocks[blocks.length - 1];
      if (last && last.kind === "bullets") {
        last.items.push(bulletMatch[1].trim());
      } else {
        blocks.push({ kind: "bullets", items: [bulletMatch[1].trim()] });
      }
      continue;
    }
    blocks.push({ kind: "paragraph", text: line });
  }

  return (
    <div className={`space-y-1.5 ${textSize} leading-relaxed text-slate-700`}>
      {blocks.map((block, bIdx) => {
        if (block.kind === "heading") {
          return (
            <p
              key={bIdx}
              className="text-[10px] font-bold uppercase tracking-wider text-slate-500 pt-1 first:pt-0"
            >
              {block.text}
            </p>
          );
        }
        if (block.kind === "bullets") {
          return (
            <ul key={bIdx} className="space-y-1.5">
              {block.items.map((item, iIdx) => (
                <li key={iIdx} className="flex items-start gap-2">
                  <span
                    className={`w-1.5 h-1.5 rounded-full bg-sky-600 shrink-0 ${
                      compact ? "mt-[6px]" : "mt-[7px]"
                    }`}
                  />
                  <span className="min-w-0 flex-1">{renderInlineRichText(item)}</span>
                </li>
              ))}
            </ul>
          );
        }
        return <p key={bIdx}>{renderInlineRichText(block.text)}</p>;
      })}
    </div>
  );
}

export function FencerProfilesModal({
  fencers,
  defaultClub = "Maximum Fencing Club",
  defaultWeapon = "Women's Foil",
  hasDocsScope = false,
  onRefreshFencers,
  onClose,
}: FencerProfilesModalProps) {
  const [drafts, setDrafts] = useState<Record<number, FencerDraft>>(() => {
    const initial: Record<number, FencerDraft> = {};
    for (const f of fencers) {
      initial[f.id] = buildDraftFromFencer(f);
    }
    return initial;
  });

  useEffect(() => {
    setDrafts((prev) => {
      const next = { ...prev };
      for (const f of fencers) {
        if (!next[f.id]) {
          next[f.id] = buildDraftFromFencer(f);
        }
      }
      return next;
    });
  }, [fencers]);

  const [editingId, setEditingId] = useState<number | null>(null);
  const [savingId, setSavingId] = useState<number | null>(null);
  const [savedId, setSavedId] = useState<number | null>(null);
  const [ingestingId, setIngestingId] = useState<number | null>(null);
  const [syncingDocId, setSyncingDocId] = useState<number | null>(null);
  const [notesByFencer, setNotesByFencer] = useState<Record<number, FencerNote[]>>({});
  const [expandedNotesId, setExpandedNotesId] = useState<number | null>(null);
  const [statusByFencer, setStatusByFencer] = useState<
    Record<number, { tone: "success" | "info"; text: string }>
  >({});
  const [docsReauthNeeded, setDocsReauthNeeded] = useState<boolean>(!hasDocsScope);
  const [error, setError] = useState<string | null>(null);
  const fileInputRefs = useRef<Record<number, HTMLInputElement | null>>({});
  const autoSyncedRef = useRef<boolean>(false);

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

  // Load ingested note logs for all fencers when modal opens
  useEffect(() => {
    let active = true;
    void Promise.all(
      fencers.map(async (f) => {
        try {
          const notes = await listFencerNotes(f.id);
          return [f.id, notes] as const;
        } catch {
          return [f.id, [] as FencerNote[]] as const;
        }
      })
    ).then((entries) => {
      if (!active) return;
      const next: Record<number, FencerNote[]> = {};
      for (const [id, notes] of entries) {
        next[id] = notes;
      }
      setNotesByFencer(next);
    });
    return () => {
      active = false;
    };
  }, [fencers]);

  // Quietly pull for Google Doc updates once when opening the modal if Docs scope is authorized
  useEffect(() => {
    if (!hasDocsScope || autoSyncedRef.current || fencers.length === 0) return;
    autoSyncedRef.current = true;
    const withDocs = fencers.filter((f) => (f.notes_doc_url || "").trim().length > 0);
    if (withDocs.length === 0) return;

    void Promise.all(
      withDocs.map(async (f) => {
        try {
          const res = await syncFencerGoogleDoc(f.id);
          if (res.synced && res.fencer) {
            setDrafts((prev) => ({
              ...prev,
              [f.id]: buildDraftFromFencer(res.fencer),
            }));
            if (res.note) {
              setNotesByFencer((prev) => ({
                ...prev,
                [f.id]: [
                  res.note!,
                  ...(prev[f.id] ?? []).filter(
                    (n) => n.id !== res.note!.id && n.source_type !== "google_doc"
                  ),
                ],
              }));
            }
            setStatusByFencer((prev) => ({
              ...prev,
              [f.id]: {
                tone: "success",
                text: res.change_summary || "Pulled latest updates from Google Doc.",
              },
            }));
            await onRefreshFencers();
          }
        } catch (err) {
          if (err instanceof ApiError && err.reauthRequired) {
            setDocsReauthNeeded(true);
          }
        }
      })
    );
  }, [hasDocsScope, fencers, onRefreshFencers]);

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
      setEditingId((cur) => (cur === fencerId ? null : cur));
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

  async function handleUploadNotes(fencerId: number, fileList: FileList | null) {
    if (!fileList || fileList.length === 0) return;
    const files = Array.from(fileList);
    setIngestingId(fencerId);
    setError(null);
    try {
      const res = await ingestFencerNotes(fencerId, files);
      setDrafts((prev) => ({
        ...prev,
        [fencerId]: buildDraftFromFencer(res.fencer),
      }));
      setNotesByFencer((prev) => ({
        ...prev,
        [fencerId]: [res.note, ...(prev[fencerId] ?? [])],
      }));
      setStatusByFencer((prev) => ({
        ...prev,
        [fencerId]: {
          tone: "success",
          text: res.change_summary || "Notes incorporated into development profile & focus areas.",
        },
      }));
      await onRefreshFencers();
    } catch (err) {
      setError(err instanceof Error ? err.message : "Could not ingest uploaded notes.");
    } finally {
      setIngestingId(null);
      const input = fileInputRefs.current[fencerId];
      if (input) input.value = "";
    }
  }

  async function handleSyncGoogleDoc(fencerId: number) {
    const draft = drafts[fencerId];
    const docUrl = (draft?.notes_doc_url || "").trim();
    if (!docUrl) {
      setError("Paste a Google Doc URL first before syncing.");
      return;
    }
    setSyncingDocId(fencerId);
    setError(null);
    try {
      const res = await syncFencerGoogleDoc(fencerId, { doc_url: docUrl });
      setDocsReauthNeeded(false);
      if (res.fencer) {
        setDrafts((prev) => ({
          ...prev,
          [fencerId]: buildDraftFromFencer(res.fencer),
        }));
      }
      if (res.note) {
        setNotesByFencer((prev) => ({
          ...prev,
          [fencerId]: [
            res.note!,
            ...(prev[fencerId] ?? []).filter(
              (n) => n.id !== res.note!.id && n.source_type !== "google_doc"
            ),
          ],
        }));
      }
      setStatusByFencer((prev) => ({
        ...prev,
        [fencerId]: {
          tone: res.synced ? "success" : "info",
          text:
            res.change_summary ||
            res.message ||
            (res.synced ? "Synced updates from Google Doc." : "Google Doc checked."),
        },
      }));
      await onRefreshFencers();
    } catch (err) {
      if (err instanceof ApiError && err.reauthRequired) {
        setDocsReauthNeeded(true);
      }
      setError(err instanceof Error ? err.message : "Could not sync Google Doc.");
    } finally {
      setSyncingDocId(null);
    }
  }

  async function handleDeleteNote(fencerId: number, noteId: number) {
    setError(null);
    try {
      await deleteFencerNote(fencerId, noteId);
      setNotesByFencer((prev) => ({
        ...prev,
        [fencerId]: (prev[fencerId] ?? []).filter((n) => n.id !== noteId),
      }));
    } catch (err) {
      setError(err instanceof Error ? err.message : "Could not delete note.");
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

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-slate-900/45 backdrop-blur-[1px] p-4"
      role="dialog"
      aria-modal="true"
      aria-labelledby="fencer-profiles-title"
      onClick={onClose}
    >
      <div
        className="w-full max-w-2xl max-h-[88vh] flex flex-col rounded-2xl border border-slate-200 bg-white shadow-xl overflow-hidden"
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
                Included in every Gemini bout analysis prompt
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

          {[...fencers]
            .sort((a, b) => a.name.localeCompare(b.name))
            .map((fencer) => {
            const fencerWeapon: "Women's Foil" | "Men's Foil" =
              fencer.weapon === "Men's Foil" ? "Men's Foil" : "Women's Foil";
            const draft = drafts[fencer.id] ?? {
              handedness: fencer.handedness,
              weapon: fencerWeapon,
              club: fencer.club || "",
              age_categories: fencer.age_categories || "",
              focus_areas: fencer.focus_areas || "",
              development_profile: fencer.development_profile || "",
              notes_doc_url: fencer.notes_doc_url || "",
            };
            const isEditing = editingId === fencer.id;
            const isSaving = savingId === fencer.id;
            const isSaved = savedId === fencer.id;
            const isIngesting = ingestingId === fencer.id;
            const isSyncingDoc = syncingDocId === fencer.id;
            const fencerNotes = notesByFencer[fencer.id] ?? [];
            const isNotesExpanded = expandedNotesId === fencer.id;
            const statusBanner = statusByFencer[fencer.id];
            const isDirty =
              draft.handedness !== fencer.handedness ||
              draft.weapon !== fencerWeapon ||
              draft.club.trim() !== (fencer.club || "").trim() ||
              draft.age_categories.trim() !== (fencer.age_categories || "").trim() ||
              draft.focus_areas.trim() !== (fencer.focus_areas || "").trim() ||
              draft.development_profile.trim() !== (fencer.development_profile || "").trim() ||
              draft.notes_doc_url.trim() !== (fencer.notes_doc_url || "").trim();

            return (
              <div
                key={fencer.id}
                className="rounded-xl border border-slate-200 bg-slate-50/50 p-4 space-y-3"
              >
                <div className="flex items-center justify-between gap-2">
                  <div className="flex items-center gap-2 min-w-0">
                    <h3 className="text-sm font-bold text-slate-900 truncate">{fencer.name}</h3>
                    {isSaved && !isEditing ? (
                      <span className="inline-flex items-center gap-1 rounded-full bg-emerald-100 px-2 py-0.5 text-[10px] font-semibold text-emerald-800">
                        <Check className="w-3 h-3" />
                        Saved
                      </span>
                    ) : null}
                  </div>
                  <div className="flex items-center gap-1.5 shrink-0">
                    {isEditing ? (
                      <>
                        <button
                          type="button"
                          disabled={isSaving}
                          onClick={() => {
                            setDrafts((prev) => ({
                              ...prev,
                              [fencer.id]: buildDraftFromFencer(fencer),
                            }));
                            setEditingId(null);
                            setError(null);
                          }}
                          className="min-h-[30px] inline-flex items-center rounded-lg border border-slate-200 bg-white px-2.5 text-xs font-semibold text-slate-600 hover:bg-slate-50 hover:text-slate-900 transition disabled:opacity-50"
                        >
                          Cancel
                        </button>
                        <button
                          type="button"
                          disabled={isSaving || !isDirty}
                          onClick={() => void handleSave(fencer.id)}
                          className={`min-h-[30px] inline-flex items-center gap-1.5 rounded-lg px-3 text-xs font-semibold transition ${
                            isDirty
                              ? "bg-slate-900 text-white hover:bg-slate-800"
                              : "bg-slate-200 text-slate-500 cursor-not-allowed"
                          }`}
                        >
                          {isSaving ? (
                            <>
                              <Loader2 className="w-3.5 h-3.5 animate-spin" />
                              Saving...
                            </>
                          ) : (
                            "Save"
                          )}
                        </button>
                      </>
                    ) : (
                      <button
                        type="button"
                        onClick={() => {
                          setError(null);
                          setDrafts((prev) => ({
                            ...prev,
                            [fencer.id]: buildDraftFromFencer(fencer),
                          }));
                          setEditingId(fencer.id);
                        }}
                        title={`Edit ${fencer.name}'s profile`}
                        aria-label={`Edit ${fencer.name}'s profile`}
                        className="p-1.5 rounded-lg border border-slate-200 bg-white text-slate-500 hover:text-slate-900 hover:bg-slate-100 transition"
                      >
                        <Pencil className="w-3.5 h-3.5" />
                      </button>
                    )}
                  </div>
                </div>

                {isEditing ? (
                  <>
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

                    <div>
                      <label className="block text-[10px] font-semibold uppercase tracking-wider text-slate-500 mb-1">
                        Development Profile (Long-Term Notes &amp; Practice Priorities)
                      </label>
                      <textarea
                        rows={4}
                        value={draft.development_profile}
                        onChange={(e) =>
                          updateDraft(fencer.id, { development_profile: e.target.value })
                        }
                        placeholder="Auto-synthesized from uploaded lesson/tournament notes and Google Docs..."
                        className="w-full rounded-lg border border-slate-300 bg-white px-3 py-2 text-xs leading-relaxed text-slate-900 focus:outline-none focus:ring-2 focus:ring-sky-600"
                      />
                    </div>
                  </>
                ) : (
                  <>
                    <div className="flex flex-wrap items-center gap-1.5 text-[11px] text-slate-600">
                      <span className="rounded-md bg-white border border-slate-200 px-2 py-0.5 font-medium text-slate-700">
                        {fencerWeapon}
                      </span>
                      <span className="rounded-md bg-white border border-slate-200 px-2 py-0.5 font-medium text-slate-700">
                        {fencer.handedness}-handed
                      </span>
                      {fencer.club ? (
                        <span className="rounded-md bg-white border border-slate-200 px-2 py-0.5">
                          {fencer.club}
                        </span>
                      ) : null}
                      {fencer.age_categories ? (
                        <span className="rounded-md bg-white border border-slate-200 px-2 py-0.5">
                          {fencer.age_categories}
                        </span>
                      ) : null}
                    </div>

                    <div className="space-y-1">
                      <p className="text-[10px] font-semibold uppercase tracking-wider text-slate-500">
                        Current Focus Areas
                      </p>
                      <div className="rounded-lg border border-slate-200/80 bg-white px-3 py-2.5">
                        <FormattedNotesBlock
                          text={fencer.focus_areas}
                          emptyText="No focus areas added yet. Click edit or upload notes to populate."
                        />
                      </div>
                    </div>

                    <div className="space-y-1">
                      <p className="text-[10px] font-semibold uppercase tracking-wider text-slate-500">
                        Development Profile
                      </p>
                      <div className="rounded-lg border border-slate-200/80 bg-white px-3 py-2.5">
                        <FormattedNotesBlock
                          text={fencer.development_profile}
                          emptyText="No long-term notes synthesized yet. Upload lesson/tournament photos or sync Google Doc below."
                        />
                      </div>
                    </div>
                  </>
                )}

                {/* Notes Upload & Google Doc Sync */}
                <div className="rounded-xl border border-slate-200 bg-white p-3 space-y-2.5">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <div className="flex items-center gap-1.5 min-w-0">
                      <FileText className="w-3.5 h-3.5 text-sky-700 shrink-0" />
                      <span className="text-[11px] font-bold text-slate-800 truncate">
                        Add Lesson &amp; Tournament Notes
                      </span>
                    </div>
                    <div className="flex items-center gap-1.5 shrink-0">
                      <input
                        ref={(el) => {
                          fileInputRefs.current[fencer.id] = el;
                        }}
                        type="file"
                        multiple
                        accept="image/*,.pdf,.docx,.txt,.md"
                        className="hidden"
                        onChange={(e) => void handleUploadNotes(fencer.id, e.target.files)}
                      />
                      <button
                        type="button"
                        disabled={isIngesting || isSyncingDoc}
                        onClick={() => fileInputRefs.current[fencer.id]?.click()}
                        className="h-8 inline-flex items-center gap-1.5 rounded-lg bg-[#131A2D] px-2.5 text-[11px] font-semibold text-white hover:bg-slate-800 transition disabled:opacity-60"
                      >
                        {isIngesting ? (
                          <>
                            <Loader2 className="w-3 h-3 animate-spin" />
                            Reading...
                          </>
                        ) : (
                          <>
                            <Upload className="w-3 h-3" />
                            Upload
                          </>
                        )}
                      </button>
                      {draft.notes_doc_url.trim() ? (
                        <a
                          href={draft.notes_doc_url.trim()}
                          target="_blank"
                          rel="noopener noreferrer"
                          title={`Open ${fencer.name}'s Google Doc`}
                          aria-label={`Open ${fencer.name}'s Google Doc`}
                          className="h-8 w-8 shrink-0 inline-flex items-center justify-center rounded-lg border border-slate-200 bg-white text-slate-500 hover:text-slate-900 hover:bg-slate-50 transition"
                        >
                          <ExternalLink className="w-3.5 h-3.5" />
                        </a>
                      ) : null}
                      {docsReauthNeeded ? (
                        <a
                          href="/api/auth/login"
                          className="h-8 shrink-0 inline-flex items-center gap-1 rounded-lg border border-amber-300 bg-amber-50 px-2.5 text-[11px] font-semibold text-amber-900 hover:bg-amber-100 transition"
                        >
                          Connect Docs
                        </a>
                      ) : (
                        <button
                          type="button"
                          disabled={isSyncingDoc || isIngesting || !draft.notes_doc_url.trim()}
                          onClick={() => void handleSyncGoogleDoc(fencer.id)}
                          className="h-8 shrink-0 inline-flex items-center gap-1 rounded-lg border border-slate-200 bg-white px-2.5 text-[11px] font-semibold text-slate-700 hover:bg-slate-50 hover:text-slate-900 transition disabled:opacity-50"
                        >
                          <RefreshCw className={`w-3 h-3 ${isSyncingDoc ? "animate-spin" : ""}`} />
                          {isSyncingDoc ? "Syncing..." : "Sync Doc"}
                        </button>
                      )}
                    </div>
                  </div>

                  {isEditing ? (
                    <input
                      type="url"
                      value={draft.notes_doc_url}
                      onChange={(e) => updateDraft(fencer.id, { notes_doc_url: e.target.value })}
                      placeholder="Google Doc link for electronic notes"
                      className="w-full h-8 rounded-lg border border-slate-200 bg-slate-50 px-2.5 text-[11px] text-slate-700 focus:bg-white focus:outline-none focus:ring-2 focus:ring-sky-600"
                    />
                  ) : null}

                  {fencer.notes_doc_synced_at ? (
                    <p className="text-[10px] text-slate-400">
                      Last Google Doc check:{" "}
                      {new Date(fencer.notes_doc_synced_at).toLocaleString(undefined, {
                        month: "short",
                        day: "numeric",
                        hour: "numeric",
                        minute: "2-digit",
                      })}
                    </p>
                  ) : null}

                  {statusBanner ? (
                    <div
                      className={`rounded-lg px-2.5 py-1.5 text-[11px] font-medium ${
                        statusBanner.tone === "success"
                          ? "bg-emerald-50 text-emerald-800 border border-emerald-200"
                          : "bg-slate-100 text-slate-700 border border-slate-200"
                      }`}
                    >
                      {statusBanner.text}
                    </div>
                  ) : null}

                  {fencerNotes.length > 0 ? (
                    <div className="pt-1 border-t border-slate-100">
                      <button
                        type="button"
                        onClick={() =>
                          setExpandedNotesId((cur) => (cur === fencer.id ? null : fencer.id))
                        }
                        className="w-full flex items-center justify-between text-[11px] font-semibold text-slate-600 hover:text-slate-900 py-0.5"
                      >
                        <span>
                          Ingested Notes ({fencerNotes.length})
                        </span>
                        {isNotesExpanded ? (
                          <ChevronUp className="w-3.5 h-3.5" />
                        ) : (
                          <ChevronDown className="w-3.5 h-3.5" />
                        )}
                      </button>
                      {isNotesExpanded ? (
                        <div className="mt-2 space-y-2 max-h-48 overflow-y-auto pr-0.5">
                          {fencerNotes.map((note) => (
                            <div
                              key={note.id}
                              className="rounded-lg border border-slate-200 bg-slate-50/70 px-2.5 py-2 space-y-1"
                            >
                              <div className="flex items-center justify-between gap-2">
                                <div className="flex items-center gap-1.5 min-w-0">
                                  <span className="text-[10px] font-semibold uppercase tracking-wider px-1.5 py-0.5 rounded bg-sky-100 text-sky-800 shrink-0">
                                    {note.source_type === "google_doc"
                                      ? "Google Doc"
                                      : note.source_type === "photo"
                                      ? "Photo"
                                      : "Doc"}
                                  </span>
                                  <span className="text-[11px] font-medium text-slate-700 truncate">
                                    {note.source_label}
                                  </span>
                                </div>
                                <div className="flex items-center gap-1.5 shrink-0">
                                  <span className="text-[10px] text-slate-400">
                                    {note.created_at.slice(0, 10)}
                                  </span>
                                  <button
                                    type="button"
                                    onClick={() => void handleDeleteNote(fencer.id, note.id)}
                                    title="Remove note entry"
                                    aria-label="Remove note entry"
                                    className="p-0.5 text-slate-400 hover:text-rose-600 transition"
                                  >
                                    <Trash2 className="w-3 h-3" />
                                  </button>
                                </div>
                              </div>
                              <FormattedNotesBlock
                                text={note.extracted_notes}
                                emptyText="No summary extracted."
                                compact
                              />
                            </div>
                          ))}
                        </div>
                      ) : null}
                    </div>
                  ) : null}
                </div>
              </div>
            );
          })}
        </div>
      </div>
    </div>
  );
}
