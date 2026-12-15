import { useDialogFocus } from "../hooks/useDialogFocus.ts";
import React, { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import type {
  EpisodeSummary,
  PatientHeaderResponse,
  PresetDetailResponse,
  PresetListItem,
  PresetRenderResponse,
  RenderedDiaryEntry,
  RenderedPresetDocument,
  RenderedPresetField,
  TextHighlightSegment,
} from "@1c-to-1r/shared";
import {
  PresetApiError,
  fetchPresetDetail,
  fetchPresets,
  renderPresetApi,
} from "../api/client.ts";

interface PresetFillerModalProps {
  patient: PatientHeaderResponse;
  episode: EpisodeSummary;
  onClose: () => void;
}

interface DosesSplitState {
  Реквизит1: string;
  Реквизит2: string;
  XrayTime: string;
  Contrast: string;
}

interface StoredPresetDraft {
  presetId: string;
  scenario: string;
  values: Record<string, string>;
  saCobiManual: boolean;
  dosesSplit: DosesSplitState;
  manualEdits: Record<string, string>;
  updatedAt: string;
}

const DRAFT_PREFIX = "1c-1r:preset-draft:v1:";

function toInputDateIso(rawIsoOrEmpty: string | null | undefined): string {
  if (!rawIsoOrEmpty) return "";
  const trimmed = rawIsoOrEmpty.trim();
  if (!trimmed || trimmed.startsWith("0001-01-01")) return "";
  const m = trimmed.match(/^(\d{4})-(\d{2})-(\d{2})/);
  if (m) return `${m[1]}-${m[2]}-${m[3]}`;
  return "";
}

function todayIsoDate(): string {
  const now = new Date();
  const y = now.getFullYear();
  const m = String(now.getMonth() + 1).padStart(2, "0");
  const d = String(now.getDate()).padStart(2, "0");
  return `${y}-${m}-${d}`;
}

function addDaysIso(isoDate: string, days: number): string {
  const m = isoDate.match(/^(\d{4})-(\d{2})-(\d{2})$/);
  if (!m) return todayIsoDate();
  const dt = new Date(Number(m[1]), Number(m[2]) - 1, Number(m[3]));
  dt.setDate(dt.getDate() + days);
  const y = dt.getFullYear();
  const mo = String(dt.getMonth() + 1).padStart(2, "0");
  const d = String(dt.getDate()).padStart(2, "0");
  return `${y}-${mo}-${d}`;
}

function formatIsoToGeLabel(isoDate: string): string {
  const m = isoDate.trim().match(/^(\d{4})-(\d{2})-(\d{2})$/);
  if (!m) return isoDate;
  return `${m[3]}.${m[2]}.${m[1]}`;
}

function syncExecCommandCopy(text: string): boolean {
  try {
    const ta = document.createElement("textarea");
    ta.value = text;
    ta.setAttribute("readonly", "true");
    ta.style.position = "fixed";
    ta.style.top = "-9999px";
    ta.style.left = "-9999px";
    document.body.appendChild(ta);
    ta.focus();
    ta.select();
    ta.setSelectionRange(0, text.length);
    const ok = document.execCommand("copy");
    document.body.removeChild(ta);
    return ok;
  } catch {
    return false;
  }
}

/**
 * Clipboard helper that works both in Secure Contexts (`localhost` / HTTPS)
 * and over plain HTTP inside the clinic LAN (§1), preserving synchronous user
 * activation for `execCommand("copy")` when not in a Secure Context.
 */
async function copyTextToClipboard(text: string): Promise<boolean> {
  const canAsyncClipboard =
    typeof window !== "undefined" &&
    window.isSecureContext &&
    typeof navigator !== "undefined" &&
    Boolean(navigator.clipboard?.writeText);

  if (!canAsyncClipboard) {
    return syncExecCommandCopy(text);
  }

  try {
    await navigator.clipboard.writeText(text);
    return true;
  } catch {
    return syncExecCommandCopy(text);
  }
}

function makeFieldEditKey(docKey: string, fieldName: string, subIdx?: number): string {
  return subIdx !== undefined
    ? `${docKey}:${fieldName}:${subIdx}`
    : `${docKey}:${fieldName}`;
}

function HighlightedSegmentsText({
  segments,
  fallbackText,
}: {
  segments?: TextHighlightSegment[];
  fallbackText: string;
}) {
  if (!segments || segments.length === 0) {
    return <>{fallbackText}</>;
  }
  return (
    <>
      {segments.map((seg, i) =>
        seg.isVar ? (
          <mark
            key={i}
            className="preset-var-mark"
            title={seg.varName ? `ცვლადი: {{${seg.varName}}}` : "ჩასმული ცვლადი"}
          >
            {seg.text}
          </mark>
        ) : (
          <React.Fragment key={i}>{seg.text}</React.Fragment>
        )
      )}
    </>
  );
}

export function PresetFillerModal({
  patient,
  episode,
  onClose,
}: PresetFillerModalProps) {
  const draftStorageKey = `${DRAFT_PREFIX}${episode.id}`;

  const suggestedDates = useMemo(() => {
    const opIso =
      toInputDateIso(episode.admissionDate) ||
      toInputDateIso(episode.openedDate) ||
      todayIsoDate();
    const disIso =
      toInputDateIso(episode.dischargeDate) ||
      toInputDateIso(episode.closedDate) ||
      addDaysIso(opIso, 1);
    return {
      ოპერაციის_თარიღი: opIso,
      დიალიზის_თარიღი: opIso,
      გაწერის_თარიღი: disIso,
    };
  }, [
    episode.admissionDate,
    episode.openedDate,
    episode.dischargeDate,
    episode.closedDate,
  ]);

  const [presetList, setPresetList] = useState<PresetListItem[]>([]);
  const [selectedPresetId, setSelectedPresetId] = useState<string>("quinton_jugular");
  const [detail, setDetail] = useState<PresetDetailResponse | null>(null);
  const [loadingSchema, setLoadingSchema] = useState<boolean>(true);
  const [schemaError, setSchemaError] = useState<string | null>(null);

  const [step, setStep] = useState<"form" | "preview">("form");
  const [scenario, setScenario] = useState<string>("T82.4");
  const [values, setValues] = useState<Record<string, string>>(() => ({
    მხარე: "მარჯვენა",
    კათეტერი: "Medcomp",
    სიგრძე: "28",
    საცობი: "2.0–2.0",
    ოპერაციის_თარიღი: suggestedDates.ოპერაციის_თარიღი,
    დიალიზის_თარიღი: suggestedDates.დიალიზის_თარიღი,
    გაწერის_თარიღი: suggestedDates.გაწერის_თარიღი,
    AD: "",
    P: "",
    t: "",
    R: "",
    დოზები: "",
    დანიშნულება: "",
  }));
  const [saCobiManual, setSaCobiManual] = useState<boolean>(false);
  const [dosesSplit, setDosesSplit] = useState<DosesSplitState>({
    Реквизит1: "",
    Реквизит2: "",
    XrayTime: "",
    Contrast: "",
  });

  // Doctor manual edits in Screen 2 (`docKey:fieldName` or `diary:ТаблицаЗаписей_ТЧ:0/1`)
  const [manualEdits, setManualEdits] = useState<Record<string, string>>({});
  const [editingKey, setEditingKey] = useState<string | null>(null);
  const [draftEditingValue, setDraftEditingValue] = useState<string>("");

  const modalRef = useDialogFocus(true);
  const [copyError, setCopyError] = useState(false);
  const [rendered, setRendered] = useState<PresetRenderResponse | null>(null);
  const [rendering, setRendering] = useState<boolean>(false);
  const [renderError, setRenderError] = useState<string | null>(null);
  const [missingFields, setMissingFields] = useState<string[]>([]);
  const [copiedKey, setCopiedKey] = useState<string | null>(null);
  const [draftRestoredAt, setDraftRestoredAt] = useState<string | null>(null);

  const copyTimerRef = useRef<number | null>(null);
  const draftLoadedRef = useRef<boolean>(false);

  // Restore draft from localStorage for this stationary card if present
  useEffect(() => {
    draftLoadedRef.current = false;
    try {
      const raw = localStorage.getItem(draftStorageKey);
      if (raw) {
        const parsed = JSON.parse(raw) as Partial<StoredPresetDraft>;
        if (parsed.presetId) setSelectedPresetId(parsed.presetId);
        if (parsed.scenario) setScenario(parsed.scenario);
        if (parsed.values && typeof parsed.values === "object") {
          setValues(prev => ({ ...prev, ...parsed.values }));
        }
        if (typeof parsed.saCobiManual === "boolean") {
          setSaCobiManual(parsed.saCobiManual);
        }
        if (parsed.dosesSplit && typeof parsed.dosesSplit === "object") {
          setDosesSplit(prev => ({ ...prev, ...parsed.dosesSplit }));
        }
        if (parsed.manualEdits && typeof parsed.manualEdits === "object") {
          setManualEdits(parsed.manualEdits);
        }
        if (parsed.updatedAt) {
          setDraftRestoredAt(parsed.updatedAt);
        }
      }
    } catch {
      // ignore invalid localStorage draft
    } finally {
      draftLoadedRef.current = true;
    }
  }, [draftStorageKey]);

  // Persist draft to localStorage keyed by cardId (never to 1C!)
  useEffect(() => {
    if (!draftLoadedRef.current) return;
    const payload: StoredPresetDraft = {
      presetId: selectedPresetId,
      scenario,
      values,
      saCobiManual,
      dosesSplit,
      manualEdits,
      updatedAt: new Date().toISOString(),
    };
    try {
      localStorage.setItem(draftStorageKey, JSON.stringify(payload));
    } catch {
      // ignore storage quota errors
    }
  }, [
    draftStorageKey,
    selectedPresetId,
    scenario,
    values,
    saCobiManual,
    dosesSplit,
    manualEdits,
  ]);

  // Load presets list
  useEffect(() => {
    const ctrl = new AbortController();
    fetchPresets(undefined, ctrl.signal)
      .then(res => {
        if (ctrl.signal.aborted) return;
        setPresetList(res.items);
        if (res.items.length > 0 && !res.items.some(i => i.id === selectedPresetId)) {
          setSelectedPresetId(res.items[0]!.id);
        }
      })
      .catch(err => {
        if (err instanceof DOMException && err.name === "AbortError") return;
        setSchemaError(
          err instanceof Error ? err.message : "პრესეტების სიის ჩატვირთვის შეცდომა"
        );
      });
    return () => ctrl.abort();
  }, []);

  // Load selected preset schema
  useEffect(() => {
    if (!selectedPresetId) return;
    const ctrl = new AbortController();
    setLoadingSchema(true);
    setSchemaError(null);

    fetchPresetDetail(selectedPresetId, ctrl.signal)
      .then(det => {
        if (ctrl.signal.aborted) return;
        setDetail(det);
        if (
          det.scenarios.length > 0 &&
          !det.scenarios.some(s => s.code === scenario)
        ) {
          setScenario(det.scenarios[0]!.code);
        }
      })
      .catch(err => {
        if (err instanceof DOMException && err.name === "AbortError") return;
        setSchemaError(
          err instanceof Error ? err.message : "პრესეტის სქემის ჩატვირთვის შეცდომა"
        );
      })
      .finally(() => {
        if (!ctrl.signal.aborted) setLoadingSchema(false);
      });

    return () => ctrl.abort();
  }, [selectedPresetId]);

  // Lookup schema metadata for `საცობი`
  const saCobiSchema = useMemo(
    () => detail?.variables.find(v => v.name === "საცობი") ?? null,
    [detail]
  );

  const catheterLengthKey = `${values["კათეტერი"] ?? "Medcomp"}|${values["სიგრძე"] ?? "28"}`;
  const autoSaCobi = saCobiSchema?.table?.[catheterLengthKey] ?? "2.0–2.0";
  const saCobiEvidenceCount = saCobiSchema?.evidence?.[catheterLengthKey] ?? null;

  // Keep `საცობი` synchronized with catheter|length table unless doctor manually overrode it
  useEffect(() => {
    if (!saCobiManual && autoSaCobi) {
      setValues(prev =>
        prev["საცობი"] === autoSaCobi ? prev : { ...prev, საცობი: autoSaCobi }
      );
    }
  }, [autoSaCobi, saCobiManual]);

  // Escape key closes modal (unless editing a field textarea)
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        if (editingKey) {
          setEditingKey(null);
          return;
        }
        onClose();
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [editingKey, onClose]);

  useEffect(() => {
    return () => {
      if (copyTimerRef.current) window.clearTimeout(copyTimerRef.current);
    };
  }, []);

  const buildRequestValues = useCallback((): Record<string, string> => {
    return {
      ...values,
      საცობი: saCobiManual ? values["საცობი"] || autoSaCobi : autoSaCobi,
      Реквизит1: dosesSplit.Реквизит1,
      Реквизит2: dosesSplit.Реквизит2,
      XrayTime: dosesSplit.XrayTime,
      Contrast: dosesSplit.Contrast,
    };
  }, [values, saCobiManual, autoSaCobi, dosesSplit]);

  // A new input object invalidates the preview synchronously, even during debounce.
  const input = useMemo(() => ({
    preset: selectedPresetId,
    payload: { cardId: episode.id, scenario, values: buildRequestValues() },
  }), [selectedPresetId, episode.id, scenario, buildRequestValues]);
  const [renderedFor, setRenderedFor] = useState<typeof input | null>(null);
  const inFlight = useRef<AbortController | null>(null);
  const current = renderedFor === input && !rendering && !renderError;
  const canCopy = current && !editingKey;
  const docCount = (current && rendered ? rendered.documents : detail?.documents)?.length ?? 0;

  useLayoutEffect(() => {
    setRendering(false);
    setCopiedKey(null);
    setCopyError(false);
    setRenderError(null);
    return () => inFlight.current?.abort();
  }, [input, step]);

  const executeRender = useCallback(async (switchToPreview: boolean) => {
    if (!input.preset) return;
    inFlight.current?.abort();
    const ctrl = new AbortController();
    inFlight.current = ctrl;
    setRendering(true);
    setCopyError(false);
    setRenderError(null);
    setCopiedKey(null);
    try {
      const res = await renderPresetApi(input.preset, input.payload, ctrl.signal);
      if (ctrl.signal.aborted) return;
      if (res.presetId !== input.preset || res.cardId !== input.payload.cardId || res.scenario !== input.payload.scenario) {
        throw new Error("გადახედვის მონაცემები არ ემთხვევა არჩეულ ისტორიას ან შაბლონს.");
      }
      setRendered(res);
      setRenderedFor(input);
      setMissingFields([]);
      if (switchToPreview) setStep("preview");
    } catch (err) {
      if (ctrl.signal.aborted) return;
      setRenderError(err instanceof Error ? err.message : "ტექსტის მომზადება ვერ მოხერხდა");
      setMissingFields(err instanceof PresetApiError ? err.missingFields ?? [] : []);
    } finally {
      if (!ctrl.signal.aborted) setRendering(false);
    }
  }, [input]);

  useEffect(() => {
    if (step !== "preview" || renderedFor === input) return;
    const timer = window.setTimeout(() => void executeRender(false), 120);
    return () => window.clearTimeout(timer);
  }, [step, input, renderedFor, executeRender]);

  const updateValue = (key: string, val: string) => {
    setValues(prev => ({ ...prev, [key]: val }));
    if (missingFields.includes(key) && val.trim().length > 0) {
      setMissingFields(prev => prev.filter(f => f !== key));
    }
  };

  const flashCopied = (key: string) => {
    setCopiedKey(key);
    if (copyTimerRef.current) window.clearTimeout(copyTimerRef.current);
    copyTimerRef.current = window.setTimeout(() => {
      setCopiedKey(prev => (prev === key ? null : prev));
    }, 1800);
  };

  const handleCopyText = async (key: string, text: string) => {
    if (!canCopy) return;
    const ok = text.trim().length > 0 && await copyTextToClipboard(text);
    setCopyError(!ok);
    if (ok) flashCopied(key);
  };

  const getEffectiveFieldText = (
    docKey: string,
    field: RenderedPresetField
  ): string => {
    const editKey = makeFieldEditKey(docKey, field.name);
    if (Object.prototype.hasOwnProperty.call(manualEdits, editKey)) {
      return manualEdits[editKey]!;
    }
    return field.copyText || field.displayText;
  };

  const getEffectiveDiaryEntryText = (
    entry: RenderedDiaryEntry,
    idx: number
  ): string => {
    const editKey = makeFieldEditKey("diary", "ТаблицаЗаписей_ТЧ", idx);
    if (Object.prototype.hasOwnProperty.call(manualEdits, editKey)) {
      return manualEdits[editKey]!;
    }
    return entry.text;
  };

  const buildFullDocumentCopyText = (doc: RenderedPresetDocument): string => {
    const blocks: string[] = [];
    for (const f of doc.fields) {
      if (!f.copyable) continue;
      if (doc.key === "diary" && f.diaryEntries && f.diaryEntries.length > 0) {
        const diaryBlocks = f.diaryEntries.map((entry, idx) => {
          const text = getEffectiveDiaryEntryText(entry, idx);
          return `[${entry.dateTime}] ${entry.titleGe}\n${text}`;
        });
        blocks.push(`${f.label}:\n${diaryBlocks.join("\n\n")}`);
      } else {
        const val = getEffectiveFieldText(doc.key, f).trim();
        if (!val) continue;
        blocks.push(`${f.label}:\n${val}`);
      }
    }
    return blocks.join("\n\n");
  };

  const beginInlineEdit = (editKey: string, initialText: string) => {
    setEditingKey(editKey);
    setDraftEditingValue(initialText);
  };

  const commitInlineEdit = (editKey: string, templateText: string) => {
    if (draftEditingValue !== templateText) {
      setManualEdits(prev => ({ ...prev, [editKey]: draftEditingValue }));
    }
    setEditingKey(prev => (prev === editKey ? null : prev));
  };

  const revertFieldToTemplate = (editKey: string) => {
    setManualEdits(prev => {
      const next = { ...prev };
      delete next[editKey];
      return next;
    });
    if (editingKey === editKey) {
      setEditingKey(null);
    }
  };

  const handleResetDraft = () => {
    try {
      localStorage.removeItem(draftStorageKey);
    } catch {
      // ignore
    }
    setScenario("T82.4");
    setSaCobiManual(false);
    setValues({
      მხარე: "მარჯვენა",
      კათეტერი: "Medcomp",
      სიგრძე: "28",
      საცობი: "2.0–2.0",
      ოპერაციის_თარიღი: suggestedDates.ოპერაციის_თარიღი,
      დიალიზის_თარიღი: suggestedDates.დიალიზის_თარიღი,
      გაწერის_თარიღი: suggestedDates.გაწერის_თარიღი,
      AD: "",
      P: "",
      t: "",
      R: "",
      დოზები: "",
      დანიშნულება: "",
    });
    setDosesSplit({
      Реквизит1: "",
      Реквизит2: "",
      XrayTime: "",
      Contrast: "",
    });
    setManualEdits({});
    setEditingKey(null);
    setRenderError(null);
    setMissingFields([]);
    setDraftRestoredAt(null);
    setStep("form");
  };

  const manualEditCount = Object.keys(manualEdits).length;

  return (
    <div
      ref={modalRef} tabIndex={-1}
      className="preset-modal-backdrop"
      role="dialog"
      aria-modal="true"
      aria-label="ტექსტის მომზადება"
      onClick={e => {
        if (e.target === e.currentTarget) onClose();
      }}
    >
      <div className="preset-modal-window">
        {/* Modal Header */}
        <header className="preset-modal-header">
          <div className="preset-modal-title-group">
            <div className="preset-modal-topline">
              <span className="preset-stage-badge">
                მხოლოდ კოპირება · 1C-ში არ იწერება
              </span>
              {draftRestoredAt && (
                <span className="preset-draft-chip">
                  მონახაზი შენახულია ამ ბარათისთვის
                </span>
              )}
            </div>
            <h2 className="preset-modal-heading">
              {detail?.title ?? "ტექსტის მომზადება"}
              {detail?.version && (
                <span className="preset-version-tag">v{detail.version}</span>
              )}
            </h2>
            <div className="preset-patient-context">
              <b>{patient.fullName}</b>
              {patient.ageYears !== null ? ` · ${patient.ageYears} წ` : ""}
              {patient.sex ? ` · ${patient.sex}` : ""}
              {" · "}
              <span className="preset-context-card">
                ისტ. {episode.number} ({episode.type})
              </span>
              {(episode.admissionDateFormatted || episode.openedDateFormatted) && (
                <span>
                  {" · "}შემოსვლა:{" "}
                  <b>
                    {episode.admissionDateFormatted || episode.openedDateFormatted}
                  </b>
                </span>
              )}
            </div>
          </div>

          <div className="preset-modal-header-actions">
            <div className="preset-step-switcher" role="tablist">
              <button
                type="button"
                className={`preset-step-tab ${step === "form" ? "is-active" : ""}`}
                onClick={() => setStep("form")}
              >
                1. პარამეტრები
              </button>
              <button
                type="button"
                className={`preset-step-tab ${step === "preview" ? "is-active" : ""}`}
                onClick={() => void executeRender(true)}
                disabled={loadingSchema || !detail || rendering}
              >
                2. გადახედვა {detail && `(${docCount} დოკუმენტი)`}
              </button>
            </div>

            <button
              type="button"
              className="btn-preset-reset-draft"
              onClick={handleResetDraft}
              title="ამ ბარათის ლოკალური მონახაზის გასუფთავება"
            >
              გასუფთავება
            </button>

            <button
              type="button"
              data-initial-focus
              className="btn-preset-close"
              onClick={onClose}
              aria-label="დახურვა"
            >
              ✕ დახურვა
            </button>
          </div>
        </header>

        {copyError && <div className="read-error" role="alert">კოპირება ვერ მოხერხდა. სცადეთ ხელახლა.</div>}
        {step === "preview" && !current && (
          <div className="preview-stale" role="status">
            {renderError ? "ვერ განახლდა. კოპირება შეჩერებულია." : "ტექსტი ახლდება…"}
          </div>
        )}
        {/* Body */}
        <div className="preset-modal-body">
          {loadingSchema ? (
            <div className="preset-loading-box">
              იტვირთება პრესეტის სქემა...
            </div>
          ) : schemaError || !detail ? (
            <div className="alert-error" role="alert">
              <strong>პრესეტი ვერ ჩაიტვირთა:</strong> {schemaError ?? "უცნობი შეცდომა"}
            </div>
          ) : step === "form" ? (
            /* ==================== ეკრანი 1: ერთი ფორმა ==================== */
            <form
              className="preset-form-screen"
              onSubmit={e => {
                e.preventDefault();
                void executeRender(true);
              }}
            >
              {presetList.length > 1 && (
                <div className="preset-field-block">
                  <label className="preset-block-label" htmlFor="preset-select">
                    აირჩიეთ პრესეტი
                  </label>
                  <select
                    id="preset-select"
                    className="preset-text-input"
                    value={selectedPresetId}
                    onChange={e => setSelectedPresetId(e.target.value)}
                  >
                    {presetList.map(p => (
                      <option key={p.id} value={p.id}>
                        {p.title} ({p.version})
                      </option>
                    ))}
                  </select>
                </div>
              )}

              {renderError && (
                <div className="preset-validation-banner" role="alert">
                  <strong>შეავსეთ სავალდებულო ველები გადახედვამდე:</strong>{" "}
                  {renderError}
                </div>
              )}

              {/* 1. ძირითადი დიაგნოზი — 5 ღილაკი 12-თვიანი რაოდენობით */}
              <fieldset className="preset-fieldset">
                <legend className="preset-legend">
                  1. ძირითადი დიაგნოზი (ბოლო 12 თვის შემთხვევები)
                </legend>
                <div className="preset-scenario-grid">
                  {detail.scenarios.map(sc => {
                    const active = scenario === sc.code;
                    return (
                      <button
                        key={sc.code}
                        type="button"
                        className={`preset-scenario-btn ${active ? "is-selected" : ""}`}
                        onClick={() => setScenario(sc.code)}
                        aria-pressed={active}
                      >
                        <div className="preset-scenario-top">
                          <span className="icd10-badge">{sc.code}</span>
                          <span className="preset-scenario-count">
                            ({sc.cases12m})
                          </span>
                        </div>
                        <div className="preset-scenario-label">{sc.label}</div>
                      </button>
                    );
                  })}
                </div>
              </fieldset>

              {/* 2. მხარე, კათეტერი, სიგრძე, საცობი */}
              <div className="preset-row-grid-4">
                <div className="preset-field-block">
                  <span className="preset-block-label">2. მხარე *</span>
                  <div className="preset-segmented">
                    {(["მარჯვენა", "მარცხენა"] as const).map(opt => {
                      const active = values["მხარე"] === opt;
                      return (
                        <button
                          key={opt}
                          type="button"
                          className={`preset-seg-btn ${active ? "is-active" : ""}`}
                          onClick={() => updateValue("მხარე", opt)}
                          aria-pressed={active}
                        >
                          <span>{opt}</span>
                          <small className="preset-seg-sub">
                            {opt === "მარჯვენა" ? "dextra · O1" : "sinistra · P1"}
                          </small>
                        </button>
                      );
                    })}
                  </div>
                </div>

                <div className="preset-field-block">
                  <span className="preset-block-label">3. კათეტერი *</span>
                  <div className="preset-segmented">
                    {(["Medcomp", "Merit"] as const).map(opt => {
                      const active = values["კათეტერი"] === opt;
                      return (
                        <button
                          key={opt}
                          type="button"
                          className={`preset-seg-btn ${active ? "is-active" : ""}`}
                          onClick={() => updateValue("კათეტერი", opt)}
                          aria-pressed={active}
                        >
                          {opt}
                        </button>
                      );
                    })}
                  </div>
                </div>

                <div className="preset-field-block">
                  <span className="preset-block-label">4. სიგრძე (სმ) *</span>
                  <div className="preset-segmented">
                    {(["24", "28", "32"] as const).map(opt => {
                      const active = values["სიგრძე"] === opt;
                      return (
                        <button
                          key={opt}
                          type="button"
                          className={`preset-seg-btn ${active ? "is-active" : ""}`}
                          onClick={() => updateValue("სიგრძე", opt)}
                          aria-pressed={active}
                        >
                          {opt} სმ
                        </button>
                      );
                    })}
                  </div>
                </div>

                <div className="preset-field-block">
                  <label className="preset-block-label" htmlFor="preset-sacobi">
                    <span>5. საცობი (მლ)</span>
                    {saCobiEvidenceCount === 1 && (
                      <span
                        className="preset-merit24-badge"
                        title="ბოლო 12 თვის ოქმებში Merit 24 სმ მხოლოდ 1 შემთხვევაა — გადაამოწმეთ მწარმოებლის მარკირებით"
                      >
                        ⚠ 1 შემთხვევა
                      </span>
                    )}
                  </label>
                  <div className="preset-sacobi-wrap">
                    <input
                      id="preset-sacobi"
                      type="text"
                      className={`preset-text-input ${
                        saCobiManual ? "is-manual-input" : ""
                      }`}
                      value={saCobiManual ? values["საცობი"] ?? "" : autoSaCobi}
                      onChange={e => {
                        setSaCobiManual(true);
                        updateValue("საცობი", e.target.value);
                      }}
                    />
                    {saCobiManual && (
                      <button
                        type="button"
                        className="btn-sacobi-auto"
                        onClick={() => {
                          setSaCobiManual(false);
                          updateValue("საცობი", autoSaCobi);
                        }}
                        title={`ცხრილის მნიშვნელობაზე დაბრუნება (${autoSaCobi})`}
                      >
                        ↺ ავტო ({autoSaCobi})
                      </button>
                    )}
                  </div>
                  <div className="preset-input-hint">
                    ავტომატურად ({catheterLengthKey.replace("|", " ")} სმ → {autoSaCobi} მლ
                    {saCobiEvidenceCount !== null
                      ? `, n=${saCobiEvidenceCount}`
                      : ""}
                    )
                  </div>
                </div>
              </div>

              {/* 3. თარიღები: ოპერაცია, დიალიზი, გაწერა */}
              <fieldset className="preset-fieldset">
                <legend className="preset-legend">
                  6. თარიღები (შემოთავაზებულია ბარათიდან, ფორმატი დდ.თთ.წწწწ)
                </legend>
                <div className="preset-row-grid-3">
                  <div className="preset-field-block">
                    <label
                      className="preset-block-label"
                      htmlFor="date-operation"
                    >
                      ოპერაციის თარიღი *
                    </label>
                    <input
                      id="date-operation"
                      type="date"
                      className={`preset-text-input ${
                        missingFields.includes("ოპერაციის_თარიღი")
                          ? "is-invalid"
                          : ""
                      }`}
                      value={values["ოპერაციის_თარიღი"] ?? ""}
                      onChange={e =>
                        updateValue("ოპერაციის_თარიღი", e.target.value)
                      }
                    />
                    <div className="preset-input-hint">
                      ჩაისმება: <b>{formatIsoToGeLabel(values["ოპერაციის_თარიღი"] ?? "") || "—"}</b>
                    </div>
                  </div>

                  <div className="preset-field-block">
                    <label className="preset-block-label" htmlFor="date-dialysis">
                      დიალიზის თარიღი *
                    </label>
                    <input
                      id="date-dialysis"
                      type="date"
                      className={`preset-text-input ${
                        missingFields.includes("დიალიზის_თარიღი")
                          ? "is-invalid"
                          : ""
                      }`}
                      value={values["დიალიზის_თარიღი"] ?? ""}
                      onChange={e =>
                        updateValue("დიალიზის_თარიღი", e.target.value)
                      }
                    />
                    <div className="preset-input-hint">
                      ჩაისმება: <b>{formatIsoToGeLabel(values["დიალიზის_თარიღი"] ?? "") || "—"}</b>
                    </div>
                  </div>

                  <div className="preset-field-block">
                    <label
                      className="preset-block-label"
                      htmlFor="date-discharge"
                    >
                      გაწერის თარიღი *
                    </label>
                    <input
                      id="date-discharge"
                      type="date"
                      className={`preset-text-input ${
                        missingFields.includes("გაწერის_თარიღი")
                          ? "is-invalid"
                          : ""
                      }`}
                      value={values["გაწერის_თარიღი"] ?? ""}
                      onChange={e =>
                        updateValue("გაწერის_თარიღი", e.target.value)
                      }
                    />
                    <div className="preset-input-hint">
                      ჩაისმება: <b>{formatIsoToGeLabel(values["გაწერის_თარიღი"] ?? "") || "—"}</b>
                    </div>
                  </div>
                </div>
              </fieldset>

              {/* 4. სასიცოცხლო მაჩვენებლები (AD, P, t°, R) — სავალდებულო, ნაგულისხმევი მნიშვნელობის გარეშე */}
              <fieldset className="preset-fieldset is-vitals-fieldset">
                <legend className="preset-legend">
                  7. სასიცოცხლო მაჩვენებლები * (სავალდებულოა, ნაგულისხმევი მნიშვნელობის გარეშე)
                </legend>
                <div className="preset-row-grid-4">
                  <div className="preset-field-block">
                    <label className="preset-block-label" htmlFor="vital-ad">
                      AD (არტერიული წნევა, mmHg) *
                    </label>
                    <input
                      id="vital-ad"
                      type="text"
                      placeholder="მაგ. 130/80"
                      className={`preset-text-input ${
                        missingFields.includes("AD") ? "is-invalid" : ""
                      }`}
                      value={values["AD"] ?? ""}
                      onChange={e => updateValue("AD", e.target.value)}
                    />
                  </div>

                  <div className="preset-field-block">
                    <label className="preset-block-label" htmlFor="vital-p">
                      P (პულსი, /წთ) *
                    </label>
                    <input
                      id="vital-p"
                      type="text"
                      placeholder="მაგ. 76"
                      className={`preset-text-input ${
                        missingFields.includes("P") ? "is-invalid" : ""
                      }`}
                      value={values["P"] ?? ""}
                      onChange={e => updateValue("P", e.target.value)}
                    />
                  </div>

                  <div className="preset-field-block">
                    <label className="preset-block-label" htmlFor="vital-t">
                      t° (ტემპერატურა, °C) *
                    </label>
                    <input
                      id="vital-t"
                      type="text"
                      placeholder="მაგ. 36.6"
                      className={`preset-text-input ${
                        missingFields.includes("t") ? "is-invalid" : ""
                      }`}
                      value={values["t"] ?? ""}
                      onChange={e => updateValue("t", e.target.value)}
                    />
                  </div>

                  <div className="preset-field-block">
                    <label className="preset-block-label" htmlFor="vital-r">
                      R (სუნთქვის სიხშირე, /წთ) *
                    </label>
                    <input
                      id="vital-r"
                      type="text"
                      placeholder="მაგ. 17"
                      className={`preset-text-input ${
                        missingFields.includes("R") ? "is-invalid" : ""
                      }`}
                      value={values["R"] ?? ""}
                      onChange={e => updateValue("R", e.target.value)}
                    />
                  </div>
                </div>
              </fieldset>

              {/* 5. დოზები (კატლაბი 2) */}
              <fieldset className="preset-fieldset">
                <legend className="preset-legend">
                  8. დოზები და კონტრასტი (ოპერაციის ოქმი კატლაბი 2 — არასავალდებულო)
                </legend>
                <div className="preset-row-grid-4">
                  <div className="preset-field-block">
                    <label className="preset-block-label" htmlFor="dose-req1">
                      შთანთქმული დოზა
                    </label>
                    <input
                      id="dose-req1"
                      type="text"
                      placeholder="მაგ. 12.4 მგრ"
                      className="preset-text-input"
                      value={dosesSplit.Реквизит1}
                      onChange={e =>
                        setDosesSplit(prev => ({
                          ...prev,
                          Реквизит1: e.target.value,
                        }))
                      }
                    />
                  </div>
                  <div className="preset-field-block">
                    <label className="preset-block-label" htmlFor="dose-req2">
                      DAP (დოზა ფართობზე)
                    </label>
                    <input
                      id="dose-req2"
                      type="text"
                      placeholder="მაგ. 1.85 გრ·სმ²"
                      className="preset-text-input"
                      value={dosesSplit.Реквизит2}
                      onChange={e =>
                        setDosesSplit(prev => ({
                          ...prev,
                          Реквизит2: e.target.value,
                        }))
                      }
                    />
                  </div>
                  <div className="preset-field-block">
                    <label className="preset-block-label" htmlFor="dose-xray">
                      ექსპოზიციის დრო
                    </label>
                    <input
                      id="dose-xray"
                      type="text"
                      placeholder="მაგ. 00:42"
                      className="preset-text-input"
                      value={dosesSplit.XrayTime}
                      onChange={e =>
                        setDosesSplit(prev => ({
                          ...prev,
                          XrayTime: e.target.value,
                        }))
                      }
                    />
                  </div>
                  <div className="preset-field-block">
                    <label className="preset-block-label" htmlFor="dose-contrast">
                      კონტრასტი
                    </label>
                    <input
                      id="dose-contrast"
                      type="text"
                      placeholder="მაგ. 15 მლ"
                      className="preset-text-input"
                      value={dosesSplit.Contrast}
                      onChange={e =>
                        setDosesSplit(prev => ({
                          ...prev,
                          Contrast: e.target.value,
                        }))
                      }
                    />
                  </div>
                </div>
              </fieldset>

              {/* 6. დანიშნულება */}
              <fieldset className="preset-fieldset">
                <legend className="preset-legend">
                  9. გაწერისას დანიშნულება (თავისუფალი ტექსტი — არასავალდებულო)
                </legend>
                <textarea
                  id="preset-danishnuleba"
                  rows={3}
                  className="preset-textarea"
                  placeholder="ჩაწერეთ ბინაზე გასაგრძელებელი მედიკამენტები ტექსტად..."
                  value={values["დანიშნულება"] ?? ""}
                  onChange={e => updateValue("დანიშნულება", e.target.value)}
                />
                <div className="preset-input-hint">
                  უსაფრთხოება: 1C-ის <code>ЛекарственныеНазначения</code> მედიკამენტების
                  ცხრილი ყველა დოკუმენტში ცარიელი (<code>[]</code>) რჩება — სამინისტროში
                  ელ. რეცეპტი არ იგზავნება.
                </div>
              </fieldset>

              <div className="preset-form-footer">
                <button
                  type="button"
                  className="btn-secondary-modal"
                  onClick={onClose}
                >
                  გაუქმება
                </button>
                <button
                  type="submit"
                  className="btn-primary-generate"
                  disabled={rendering}
                >
                  {rendering
                    ? `მზადდება ${docCount} დოკუმენტი…`
                    : `გადახედვა (${docCount} დოკუმენტი) →`}
                </button>
              </div>
            </form>
          ) : (
            /* ==================== ეკრანი 2: დოკუმენტების გადახედვა ==================== */
            <div className="preset-preview-screen">
              {/* Quick live-recompute bar on Screen 2 */}
              <div className="preset-live-toolbar">
                <div className="preset-live-controls">
                  <button
                    type="button"
                    className="btn-back-to-form"
                    onClick={() => setStep("form")}
                  >
                    ← სრული პარამეტრები
                  </button>

                  <label className="preset-quick-ctrl">
                    <span>დიაგნოზი:</span>
                    <select
                      value={scenario}
                      onChange={e => setScenario(e.target.value)}
                      aria-label="სწრაფი სცენარის შეცვლა"
                    >
                      {detail.scenarios.map(s => (
                        <option key={s.code} value={s.code}>
                          {s.code} ({s.cases12m})
                        </option>
                      ))}
                    </select>
                  </label>

                  <label className="preset-quick-ctrl">
                    <span>მხარე:</span>
                    <select
                      value={values["მხარე"] ?? "მარჯვენა"}
                      onChange={e => updateValue("მხარე", e.target.value)}
                      aria-label="სწრაფი მხარის შეცვლა"
                    >
                      <option value="მარჯვენა">მარჯვენა</option>
                      <option value="მარცხენა">მარცხენა</option>
                    </select>
                  </label>

                  <label className="preset-quick-ctrl">
                    <span>კათეტერი:</span>
                    <select
                      value={values["კათეტერი"] ?? "Medcomp"}
                      onChange={e => updateValue("კათეტერი", e.target.value)}
                      aria-label="სწრაფი კათეტერის შეცვლა"
                    >
                      <option value="Medcomp">Medcomp</option>
                      <option value="Merit">Merit</option>
                    </select>
                  </label>

                  <label className="preset-quick-ctrl">
                    <span>სიგრძე:</span>
                    <select
                      value={values["სიგრძე"] ?? "28"}
                      onChange={e => updateValue("სიგრძე", e.target.value)}
                      aria-label="სწრაფი სიგრძის შეცვლა"
                    >
                      <option value="24">24 სმ</option>
                      <option value="28">28 სმ</option>
                      <option value="32">32 სმ</option>
                    </select>
                  </label>

                  <span className="preset-quick-lock-pill">
                    საცობი:{" "}
                    <b>
                      {saCobiManual ? values["საცობი"] : autoSaCobi} მლ
                    </b>
                    {saCobiEvidenceCount === 1 && (
                      <span className="preset-merit24-badge">⚠ 1 შემთხვევა</span>
                    )}
                  </span>
                </div>

                <div className="preset-live-legend">
                  <span className="preset-legend-sample">
                    <mark className="preset-var-mark">ცვლადით ჩასმული</mark>
                  </span>
                  {manualEditCount > 0 && (
                    <span className="preset-edited-count-chip">
                      ხელით შესწორებული: {manualEditCount} ველი
                    </span>
                  )}
                </div>
              </div>

              {renderError && (
                <div className="preset-validation-banner" role="alert">
                  <strong>განახლების შეცდომა:</strong> {renderError}
                </div>
              )}

              {rendered && rendered.warnings.length > 0 && (
                <div className="preset-validation-banner" role="alert">
                  <strong>გაფრთხილება ჩაუნაცვლებელ ცვლადზე:</strong>{" "}
                  {rendered.warnings.join(" · ")}
                </div>
              )}

              {/* Quick document jump pills (clinical order) */}
              {rendered && (
                <nav
                  className="preset-doc-jump-bar"
                  aria-label="დოკუმენტებზე გადასვლა"
                >
                  {rendered.documents.map((doc, idx) => (
                    <a
                      key={doc.key}
                      href={`#preset-doc-${doc.key}`}
                      onClick={e => {
                        e.preventDefault();
                        document.getElementById(`preset-doc-${doc.key}`)?.scrollIntoView({ block: "start" });
                      }}
                      className="preset-doc-jump-pill"
                    >
                      <span className="preset-doc-num">{idx + 1}</span>
                      <span>{doc.templateName}</span>
                    </a>
                  ))}
                </nav>
              )}

              {/* Document cards */}
              {rendered && (
                <div className="preset-docs-stack" aria-busy={!current}>
                  {rendered.documents.map((doc, docIdx) => {
                    const docCopyId = `doc-all:${doc.key}`;
                    return (
                      <article
                        key={doc.key}
                        id={`preset-doc-${doc.key}`}
                        className="preset-doc-card"
                      >
                        <header className="preset-doc-card-header">
                          <div className="preset-doc-card-title-wrap">
                            <span className="preset-doc-order-badge">
                              {docIdx + 1} / {rendered.documents.length}
                            </span>
                            <div>
                              <h3 className="preset-doc-card-title">
                                {doc.templateName}
                              </h3>
                              <details className="preset-doc-card-sub">
                                <summary>ტექნიკური ინფორმაცია</summary>
                                <code>{doc.template}</code>
                                {doc.templateId ? " · 1C Ref_Key ნაპოვნია" : ""}
                                {" · "}დრაფტი (<code>Posted=false</code>)
                              </details>
                            </div>
                          </div>

                          <button
                            type="button"
                            disabled={!canCopy}
                            className={`btn-copy-doc-all ${
                              copiedKey === docCopyId ? "is-copied" : ""
                            }`}
                            onClick={() =>
                              void handleCopyText(
                                docCopyId,
                                buildFullDocumentCopyText(doc)
                              )
                            }
                          >
                            {copiedKey === docCopyId
                              ? "✓ დოკუმენტი დაკოპირდა"
                              : "ამ დოკუმენტის კოპირება"}
                          </button>
                        </header>

                        <div className="preset-doc-fields-list">
                          {doc.fields.map(field => {
                            // Special rendering for `diary.ТаблицаЗаписей_ТЧ` (2 dated entries)
                            if (
                              doc.key === "diary" &&
                              field.diaryEntries &&
                              field.diaryEntries.length > 0
                            ) {
                              return (
                                <div
                                  key={field.name}
                                  className="preset-diary-group"
                                >
                                  <div className="preset-diary-group-title">
                                    {field.label}
                                  </div>
                                  {field.diaryEntries.map((entry, entryIdx) => {
                                    const entryEditKey = makeFieldEditKey(
                                      doc.key,
                                      field.name,
                                      entryIdx
                                    );
                                    const isEdited =
                                      Object.prototype.hasOwnProperty.call(
                                        manualEdits,
                                        entryEditKey
                                      );
                                    const effectiveText =
                                      getEffectiveDiaryEntryText(entry, entryIdx);
                                    const isEditingNow =
                                      editingKey === entryEditKey;

                                    return (
                                      <div
                                        key={entryEditKey}
                                        className={`preset-field-row ${
                                          isEdited ? "is-manually-edited" : ""
                                        }`}
                                      >
                                        <div className="preset-field-header">
                                          <div className="preset-field-label-wrap">
                                            <span className="preset-field-label">
                                              {entry.titleGe}
                                            </span>
                                            <span className="preset-diary-date-chip">
                                              {entry.dateTime}
                                            </span>
                                            {isEdited && (
                                              <span className="preset-edited-badge">
                                                ხელით შეცვლილია
                                              </span>
                                            )}
                                          </div>

                                          <div className="preset-field-actions">
                                            {isEdited && (
                                              <button
                                                type="button"
                                                className="btn-revert-template"
                                                onClick={() =>
                                                  revertFieldToTemplate(
                                                    entryEditKey
                                                  )
                                                }
                                              >
                                                ↺ განახლება შაბლონიდან
                                              </button>
                                            )}
                                            <button
                                              type="button"
                                              className="btn-edit-field"
                                              onClick={() => {
                                                if (isEditingNow) {
                                                  commitInlineEdit(
                                                    entryEditKey,
                                                    entry.text
                                                  );
                                                } else {
                                                  beginInlineEdit(
                                                    entryEditKey,
                                                    effectiveText
                                                  );
                                                }
                                              }}
                                            >
                                              {isEditingNow
                                                ? "✓ მზადაა"
                                                : "✎ ჩასწორება"}
                                            </button>
                                            <button
                                              type="button"
                                              disabled={!canCopy}
                                              className={`btn-copy-field ${
                                                copiedKey === entryEditKey
                                                  ? "is-copied"
                                                  : ""
                                              }`}
                                              onClick={() =>
                                                void handleCopyText(
                                                  entryEditKey,
                                                  effectiveText
                                                )
                                              }
                                            >
                                              {copiedKey === entryEditKey
                                                ? "✓ დაკოპირდა"
                                                : "კოპირება"}
                                            </button>
                                          </div>
                                        </div>

                                        {isEditingNow ? (
                                          <textarea
                                            className="preset-field-editor"
                                            rows={Math.max(
                                              4,
                                              Math.min(
                                                12,
                                                draftEditingValue.split("\n")
                                                  .length + 1
                                              )
                                            )}
                                            autoFocus
                                            value={draftEditingValue}
                                            onChange={e =>
                                              setDraftEditingValue(
                                                e.target.value
                                              )
                                            }
                                            onBlur={() =>
                                              commitInlineEdit(
                                                entryEditKey,
                                                entry.text
                                              )
                                            }
                                          />
                                        ) : (
                                          <div
                                            className="preset-field-value-box is-clickable"
                                            role="textbox"
                                            tabIndex={0}
                                            title="დააწკაპეთ ტექსტის ჩასასწორებლად"
                                            onClick={() =>
                                              beginInlineEdit(
                                                entryEditKey,
                                                effectiveText
                                              )
                                            }
                                            onKeyDown={e => {
                                              if (
                                                e.key === "Enter" ||
                                                e.key === " "
                                              ) {
                                                e.preventDefault();
                                                beginInlineEdit(
                                                  entryEditKey,
                                                  effectiveText
                                                );
                                              }
                                            }}
                                          >
                                            {isEdited ? (
                                              effectiveText
                                            ) : (
                                              <HighlightedSegmentsText
                                                segments={entry.segments}
                                                fallbackText={entry.text}
                                              />
                                            )}
                                          </div>
                                        )}
                                      </div>
                                    );
                                  })}
                                </div>
                              );
                            }

                            // Standard field row
                            const editKey = makeFieldEditKey(doc.key, field.name);
                            const isEdited = Object.prototype.hasOwnProperty.call(
                              manualEdits,
                              editKey
                            );
                            const effectiveText = isEdited
                              ? manualEdits[editKey]!
                              : field.displayText;
                            const copyValue = isEdited
                              ? manualEdits[editKey]!
                              : field.copyText || field.displayText;
                            const isEditingNow = editingKey === editKey;

                            return (
                              <div
                                key={field.name}
                                className={`preset-field-row ${
                                  isEdited ? "is-manually-edited" : ""
                                } ${
                                  field.name === "ЛекарственныеНазначения"
                                    ? "is-med-safety-row"
                                    : ""
                                }`}
                              >
                                <div className="preset-field-header">
                                  <div className="preset-field-label-wrap">
                                    <span className="preset-field-label">
                                      {field.label}
                                    </span>
                                    {field.refs &&
                                      field.refs.map(r => (
                                        <span
                                          key={`${r.catalog}:${r.code}`}
                                          className={`preset-ref-chip ${
                                            r.refKey ? "is-resolved" : "is-missing"
                                          }`}
                                          title={
                                            r.refKey
                                              ? `${r.catalog} Ref_Key: ${r.refKey}`
                                              : `${r.catalog}: Ref_Key ვერ მოიძებნა`
                                          }
                                        >
                                          {r.code}
                                          {r.refKey ? " · 1C ✓" : ""}
                                        </span>
                                      ))}
                                    {isEdited && (
                                      <span className="preset-edited-badge">
                                        ხელით შეცვლილია
                                      </span>
                                    )}
                                  </div>

                                  <div className="preset-field-actions">
                                    {isEdited && (
                                      <button
                                        type="button"
                                        className="btn-revert-template"
                                        onClick={() =>
                                          revertFieldToTemplate(editKey)
                                        }
                                      >
                                        ↺ განახლება შაბლონიდან
                                      </button>
                                    )}
                                    {field.editable && (
                                      <button
                                        type="button"
                                        className="btn-edit-field"
                                        onClick={() => {
                                          if (isEditingNow) {
                                            commitInlineEdit(
                                              editKey,
                                              field.displayText
                                            );
                                          } else {
                                            beginInlineEdit(
                                              editKey,
                                              effectiveText
                                            );
                                          }
                                        }}
                                      >
                                        {isEditingNow
                                          ? "✓ მზადაა"
                                          : "✎ ჩასწორება"}
                                      </button>
                                    )}
                                    {field.copyable && (
                                      <button
                                        type="button"
                                        disabled={!canCopy}
                                        className={`btn-copy-field ${
                                          copiedKey === editKey
                                            ? "is-copied"
                                            : ""
                                        }`}
                                        onClick={() =>
                                          void handleCopyText(editKey, copyValue)
                                        }
                                      >
                                        {copiedKey === editKey
                                          ? "✓ დაკოპირდა"
                                          : "კოპირება"}
                                      </button>
                                    )}
                                  </div>
                                </div>

                                {isEditingNow ? (
                                  <textarea
                                    className="preset-field-editor"
                                    rows={Math.max(
                                      2,
                                      Math.min(
                                        12,
                                        draftEditingValue.split("\n").length + 1
                                      )
                                    )}
                                    autoFocus
                                    value={draftEditingValue}
                                    onChange={e =>
                                      setDraftEditingValue(e.target.value)
                                    }
                                    onBlur={() =>
                                      commitInlineEdit(editKey, field.displayText)
                                    }
                                  />
                                ) : field.editable ? (
                                  <div
                                    className={`preset-field-value-box is-clickable ${
                                      !effectiveText ? "is-empty-val" : ""
                                    }`}
                                    role="textbox"
                                    tabIndex={0}
                                    title="დააწკაპეთ ტექსტის ჩასასწორებლად"
                                    onClick={() =>
                                      beginInlineEdit(editKey, effectiveText)
                                    }
                                    onKeyDown={e => {
                                      if (e.key === "Enter" || e.key === " ") {
                                        e.preventDefault();
                                        beginInlineEdit(editKey, effectiveText);
                                      }
                                    }}
                                  >
                                    {!effectiveText ? (
                                      "— (ცარიელია, დააწკაპეთ შესავსებად)"
                                    ) : isEdited ? (
                                      effectiveText
                                    ) : (
                                      <HighlightedSegmentsText
                                        segments={field.segments}
                                        fallbackText={field.displayText}
                                      />
                                    )}
                                  </div>
                                ) : (
                                  <div className="preset-field-value-box is-readonly">
                                    {effectiveText || "— (ცარიელია)"}
                                  </div>
                                )}
                              </div>
                            );
                          })}
                        </div>
                      </article>
                    );
                  })}
                </div>
              )}
            </div>
          )}
        </div>
      </div>
    </div>
  );
}
