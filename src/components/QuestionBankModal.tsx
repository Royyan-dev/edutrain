"use client";

import { useEffect, useMemo, useRef, useState } from "react";
import {
  normalizeQuestions,
  parseBulkQuestions,
  renumberQuestions,
} from "@/lib/bulkQuestionParser";
import { DEFAULT_QUESTIONS } from "@/lib/defaultQuestions";
import { MIN_QUESTIONS_TO_PLAY, STORAGE_KEYS, type Question } from "@/types/game";

const MAX_FILE_BYTES = 2 * 1024 * 1024; // 2 MB
const LETTERS = ["A", "B", "C", "D"] as const;
const COUNTS = [5, 10, 15] as const;
type Tab = "ai" | "manual" | "demo";

interface QuestionBankModalProps {
  /** The active bank used for the next run. */
  questions: Question[];
  onChange: (next: Question[]) => void;
  onClose: () => void;
}

interface Pending {
  source: "ai" | "import";
  questions: Question[];
  note?: string;
}

/* ------------------------------ small helpers ------------------------------ */

const inputCls =
  "w-full rounded-xl bg-black/30 px-3 py-2 text-sm font-semibold text-white placeholder-white/40 ring-2 ring-white/15 focus:outline-none focus:ring-yellow-300";

function Btn({
  children,
  onClick,
  disabled,
  tone = "green",
  className = "",
}: {
  children: React.ReactNode;
  onClick?: () => void;
  disabled?: boolean;
  tone?: "green" | "yellow" | "ghost" | "red";
  className?: string;
}) {
  const tones = {
    green: "bg-[linear-gradient(to_bottom,#4ade80,#16a34a)] shadow-[0_3px_0_#14532d] text-white",
    yellow: "bg-[linear-gradient(to_bottom,#fde047,#f59e0b)] shadow-[0_3px_0_#b45309] text-[#3b2200]",
    ghost: "bg-white/10 ring-1 ring-white/25 text-white hover:bg-white/20",
    red: "bg-red-500/80 text-white shadow-[0_3px_0_#7f1d1d]",
  } as const;
  return (
    <button
      type="button"
      onClick={onClick}
      disabled={disabled}
      className={
        "rounded-xl px-4 py-2 text-sm font-black transition enabled:active:translate-y-0.5 disabled:cursor-not-allowed disabled:opacity-45 " +
        tones[tone] +
        " " +
        className
      }
    >
      {children}
    </button>
  );
}

function downloadJson(filename: string, data: unknown) {
  const blob = new Blob([JSON.stringify(data, null, 2)], { type: "application/json" });
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  a.remove();
  window.setTimeout(() => URL.revokeObjectURL(url), 1000);
}

function checkUpload(file: File, exts: string[]): string | null {
  const name = file.name.toLowerCase();
  if (!exts.some((e) => name.endsWith(e))) return `Unsupported file type. Use ${exts.join(" or ")}.`;
  if (file.size > MAX_FILE_BYTES) return "That file is larger than 2 MB. Please choose a smaller file.";
  if (file.size === 0) return "That file is empty.";
  return null;
}

/* ------------------------------- the component ------------------------------ */

export default function QuestionBankModal({ questions, onChange, onClose }: QuestionBankModalProps) {
  const [tab, setTab] = useState<Tab>("ai");
  const [notice, setNotice] = useState<{ tone: "ok" | "err"; text: string } | null>(null);
  const [pending, setPending] = useState<Pending | null>(null);

  // --- AI tab state
  const [apiKey, setApiKey] = useState(() => {
    try {
      return sessionStorage.getItem(STORAGE_KEYS.apiKey) ?? "";
    } catch {
      return "";
    }
  });
  const [showKey, setShowKey] = useState(false);
  const [aiFile, setAiFile] = useState<File | null>(null);
  const [aiText, setAiText] = useState("");
  const [aiCount, setAiCount] = useState<(typeof COUNTS)[number]>(10);
  const [aiBusy, setAiBusy] = useState(false);
  const abortRef = useRef<AbortController | null>(null);

  // --- Manual tab state
  const [manualMode, setManualMode] = useState<"form" | "bulk">("form");
  const [qText, setQText] = useState("");
  const [opts, setOpts] = useState(["", "", "", ""]);
  const [correct, setCorrect] = useState(0);
  const [expl, setExpl] = useState("");
  const [bulk, setBulk] = useState("");

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") onClose();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [onClose]);

  useEffect(() => () => abortRef.current?.abort(), []);

  const parsed = useMemo(() => parseBulkQuestions(bulk), [bulk]);

  const ok = (text: string) => setNotice({ tone: "ok", text });
  const err = (text: string) => setNotice({ tone: "err", text });

  const replaceBank = (list: Question[]) => {
    onChange(renumberQuestions(list));
    setPending(null);
    ok(`Active bank replaced: ${list.length} questions.`);
  };
  const addToBank = (list: Question[]) => {
    onChange(renumberQuestions([...questions, ...list]));
    setPending(null);
    ok(`Added ${list.length} questions. Bank now has ${questions.length + list.length}.`);
  };

  /* ------------------------------- AI generator ------------------------------ */

  const saveKey = (v: string) => {
    setApiKey(v);
    try {
      if (v) sessionStorage.setItem(STORAGE_KEYS.apiKey, v);
      else sessionStorage.removeItem(STORAGE_KEYS.apiKey);
    } catch {
      /* ignore */
    }
  };

  const onPickAiFile = (f: File | null) => {
    setNotice(null);
    if (!f) {
      setAiFile(null);
      return;
    }
    const problem = checkUpload(f, [".txt", ".pdf"]);
    if (problem) {
      err(problem);
      setAiFile(null);
      return;
    }
    setAiFile(f);
  };

  const canGenerate = !aiBusy && (aiFile !== null || aiText.trim().length >= 80);

  const generate = async () => {
    setNotice(null);
    setPending(null);
    setAiBusy(true);
    const controller = new AbortController();
    abortRef.current = controller;
    const timer = window.setTimeout(() => controller.abort(), 50_000);
    try {
      const fd = new FormData();
      fd.set("count", String(aiCount));
      if (aiText.trim()) fd.set("text", aiText);
      if (aiFile) fd.set("file", aiFile);
      const res = await fetch("/api/generate-quiz", {
        method: "POST",
        headers: apiKey.trim() ? { "x-gemini-api-key": apiKey.trim() } : {},
        body: fd,
        signal: controller.signal,
      });
      let data: { questions?: unknown; error?: string } | null = null;
      try {
        data = (await res.json()) as { questions?: unknown; error?: string };
      } catch {
        /* non-JSON response */
      }
      if (!res.ok) {
        throw new Error(
          data?.error ??
            (res.status === 404
              ? "The AI endpoint (/api/generate-quiz) is not available in this environment."
              : `The server answered with HTTP ${res.status}.`),
        );
      }
      const { questions: qs } = normalizeQuestions(data?.questions);
      if (qs.length === 0) throw new Error("The AI did not return any usable questions.");
      setPending({ source: "ai", questions: qs, note: `${qs.length} questions generated.` });
    } catch (e) {
      const aborted = e instanceof Error && e.name === "AbortError";
      err(
        (aborted
          ? "No answer from the server after 50 s. If you run the app locally, the first request is slow because the route compiles; try again once."
          : e instanceof Error ? e.message : "Something went wrong.") +
          " Verify your API key, or switch to Manual Input / Demo Questions.",
      );
    } finally {
      window.clearTimeout(timer);
      abortRef.current = null;
      setAiBusy(false);
    }
  };

  /* ------------------------------ manual single form ------------------------------ */

  const addManual = () => {
    const q = qText.trim();
    const o = opts.map((x) => x.trim());
    if (!q) return err("Write the question text first.");
    if (o.some((x) => !x)) return err("Fill in all four options (A-D).");
    if (new Set(o.map((x) => x.toLowerCase())).size < 4) return err("Options must be different from each other.");
    const item: Question = {
      id: questions.length + 1,
      question: q,
      options: o as [string, string, string, string],
      correctIndex: correct as 0 | 1 | 2 | 3,
      explanation: expl.trim() || "No explanation provided.",
    };
    onChange(renumberQuestions([...questions, item]));
    setQText("");
    setOpts(["", "", "", ""]);
    setCorrect(0);
    setExpl("");
    ok(`Question added. Bank now has ${questions.length + 1}.`);
  };

  /* ------------------------------- import / export ------------------------------- */

  const exportJson = () => {
    downloadJson("edutrain-questions.json", { app: "edutrain", version: 1, questions });
    ok(`Exported ${questions.length} questions.`);
  };

  const importJson = async (f: File | null) => {
    setNotice(null);
    if (!f) return;
    const problem = checkUpload(f, [".json"]);
    if (problem) return err(problem);
    try {
      const raw: unknown = JSON.parse(await f.text());
      const { questions: qs, skipped } = normalizeQuestions(raw);
      if (qs.length === 0) return err("No valid questions found in that file.");
      setPending({
        source: "import",
        questions: qs,
        note: `${qs.length} valid questions${skipped ? `, ${skipped} skipped (invalid or duplicate)` : ""}.`,
      });
    } catch {
      err("That file is not valid JSON.");
    }
  };

  /* ---------------------------------- render ---------------------------------- */

  const enough = questions.length >= MIN_QUESTIONS_TO_PLAY;

  const tabBtn = (id: Tab, label: string) => (
    <button
      key={id}
      type="button"
      role="tab"
      aria-selected={tab === id}
      onClick={() => {
        setTab(id);
        setNotice(null);
        setPending(null);
      }}
      className={
        "flex-1 rounded-xl px-2 py-2 text-xs font-black tracking-wide transition sm:text-sm " +
        (tab === id
          ? "bg-[linear-gradient(to_bottom,#fde047,#f59e0b)] text-[#3b2200] shadow-[0_3px_0_#b45309]"
          : "bg-white/10 ring-1 ring-white/20 hover:bg-white/20")
      }
    >
      {label}
    </button>
  );

  const pendingPanel = (src: Pending["source"]) =>
    pending && pending.source === src ? (
      <div className="rounded-2xl bg-emerald-500/10 p-3 ring-2 ring-emerald-400/50">
        <p className="text-sm font-black text-emerald-300">{pending.note}</p>
        <ol className="mt-2 max-h-40 space-y-1 overflow-y-auto pr-1 text-xs text-white/85">
          {pending.questions.map((q, i) => (
            <li key={i}>
              <b className="text-yellow-300">{i + 1}.</b> {q.question}{" "}
              <span className="text-emerald-300">({LETTERS[q.correctIndex]})</span>
            </li>
          ))}
        </ol>
        <div className="mt-3 flex flex-wrap gap-2">
          <Btn onClick={() => replaceBank(pending.questions)}>Replace active bank</Btn>
          <Btn tone="yellow" onClick={() => addToBank(pending.questions)}>
            Add to active bank
          </Btn>
          <Btn tone="ghost" onClick={() => setPending(null)}>
            Discard
          </Btn>
        </div>
      </div>
    ) : null;

  return (
    <div className="pointer-events-auto absolute inset-0 z-30 flex items-end justify-center bg-black/55 p-0 sm:items-center sm:p-6">
      <div
        role="dialog"
        aria-modal="true"
        aria-label="Question bank"
        className="flex max-h-[96vh] w-full max-w-2xl flex-col overflow-hidden rounded-t-3xl bg-[#1e1b4b] text-white shadow-2xl ring-4 ring-yellow-300 sm:rounded-3xl"
      >
        {/* header */}
        <div className="flex items-start justify-between gap-3 px-5 pt-4">
          <div>
            <h2 className="text-2xl font-black italic text-yellow-300">QUESTION BANK</h2>
            <p
              className={
                "mt-0.5 text-xs font-extrabold tracking-wide " + (enough ? "text-emerald-300" : "text-red-300")
              }
            >
              {enough
                ? `Ready: ${questions.length} active questions`
                : `${questions.length} active. Need at least ${MIN_QUESTIONS_TO_PLAY} to play.`}
            </p>
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label="Close"
            className="flex h-10 w-10 shrink-0 items-center justify-center rounded-full bg-white/15 text-xl font-black ring-2 ring-white/30 hover:bg-white/25"
          >
            ✕
          </button>
        </div>

        <div role="tablist" className="flex gap-2 px-5 pt-3">
          {tabBtn("ai", "AI GENERATOR")}
          {tabBtn("manual", "MANUAL INPUT")}
          {tabBtn("demo", "DEMO QUESTIONS")}
        </div>

        {/* body */}
        <div className="min-h-0 flex-1 space-y-3 overflow-y-auto px-5 pb-3 pt-3">
          {notice && (
            <div
              role="status"
              className={
                "rounded-xl px-3 py-2 text-sm font-bold ring-2 " +
                (notice.tone === "ok"
                  ? "bg-emerald-500/15 text-emerald-200 ring-emerald-400/60"
                  : "bg-red-500/15 text-red-200 ring-red-400/60")
              }
            >
              {notice.text}
            </div>
          )}

          {/* ----------------------------- TAB 1: AI ----------------------------- */}
          {tab === "ai" && (
            <>
              <p className="text-xs text-sky-200/80">
                Bring your own Google Gemini API key (optional). Your key stays in this browser tab (sessionStorage)
                and is only forwarded to Gemini by this site&apos;s server to make the request. It is never saved.
              </p>
              <div>
                <label className="mb-1 block text-xs font-black tracking-widest text-sky-300" htmlFor="eduKey">
                  GEMINI API KEY
                </label>
                <div className="flex gap-2">
                  <input
                    id="eduKey"
                    type={showKey ? "text" : "password"}
                    value={apiKey}
                    onChange={(e) => saveKey(e.target.value)}
                    placeholder="AIza..."
                    autoComplete="off"
                    spellCheck={false}
                    className={inputCls}
                  />
                  <Btn tone="ghost" onClick={() => setShowKey((s) => !s)}>
                    {showKey ? "Hide" : "Show"}
                  </Btn>
                </div>
              </div>

              <div>
                <label className="mb-1 block text-xs font-black tracking-widest text-sky-300" htmlFor="eduFile">
                  UPLOAD .TXT OR .PDF (MAX 2 MB)
                </label>
                <input
                  id="eduFile"
                  type="file"
                  accept=".txt,.pdf,text/plain,application/pdf"
                  onChange={(e) => {
                    onPickAiFile(e.target.files?.[0] ?? null);
                    e.target.value = "";
                  }}
                  className="block w-full text-sm file:mr-3 file:rounded-xl file:border-0 file:bg-white/15 file:px-4 file:py-2 file:font-black file:text-white hover:file:bg-white/25"
                />
                {aiFile && (
                  <p className="mt-1 text-xs font-bold text-emerald-300">
                    {aiFile.name} ({Math.max(1, Math.round(aiFile.size / 1024))} KB){" "}
                    <button type="button" className="underline" onClick={() => setAiFile(null)}>
                      remove
                    </button>
                  </p>
                )}
              </div>

              <div>
                <label className="mb-1 block text-xs font-black tracking-widest text-sky-300" htmlFor="eduText">
                  OR PASTE TEXT
                </label>
                <textarea
                  id="eduText"
                  rows={5}
                  value={aiText}
                  onChange={(e) => setAiText(e.target.value)}
                  placeholder="Paste the lesson, article or notes you want questions about..."
                  className={inputCls}
                />
              </div>

              <div>
                <span className="mb-1 block text-xs font-black tracking-widest text-sky-300">NUMBER OF QUESTIONS</span>
                <div className="flex gap-2" role="group" aria-label="Number of questions">
                  {COUNTS.map((n) => (
                    <button
                      key={n}
                      type="button"
                      aria-pressed={aiCount === n}
                      onClick={() => setAiCount(n)}
                      className={
                        "flex-1 rounded-xl py-2 text-sm font-black " +
                        (aiCount === n
                          ? "bg-[linear-gradient(to_bottom,#fde047,#f59e0b)] text-[#3b2200]"
                          : "bg-white/10 ring-1 ring-white/20 hover:bg-white/20")
                      }
                    >
                      {n}
                    </button>
                  ))}
                </div>
              </div>

              <Btn onClick={generate} disabled={!canGenerate} className="w-full py-3 text-base">
                {aiBusy ? "Generating... (up to 30 s)" : "GENERATE QUESTIONS"}
              </Btn>
              {!canGenerate && !aiBusy && (
                <p className="text-xs text-white/60">Upload a file, or paste at least 80 characters of text.</p>
              )}
              {pendingPanel("ai")}
            </>
          )}

          {/* --------------------------- TAB 2: MANUAL --------------------------- */}
          {tab === "manual" && (
            <>
              <div className="flex flex-wrap items-center gap-2">
                <div className="flex flex-1 gap-2" role="group" aria-label="Input mode">
                  <Btn tone={manualMode === "form" ? "yellow" : "ghost"} onClick={() => setManualMode("form")} className="flex-1">
                    Single question
                  </Btn>
                  <Btn tone={manualMode === "bulk" ? "yellow" : "ghost"} onClick={() => setManualMode("bulk")} className="flex-1">
                    Bulk paste
                  </Btn>
                </div>
                <Btn tone="ghost" onClick={exportJson} disabled={questions.length === 0}>
                  Export .json
                </Btn>
                <label className="cursor-pointer rounded-xl bg-white/10 px-4 py-2 text-sm font-black ring-1 ring-white/25 hover:bg-white/20">
                  Import .json
                  <input
                    type="file"
                    accept=".json,application/json"
                    className="hidden"
                    onChange={(e) => {
                      void importJson(e.target.files?.[0] ?? null);
                      e.target.value = "";
                    }}
                  />
                </label>
              </div>
              {pendingPanel("import")}

              {manualMode === "form" ? (
                <div className="space-y-2">
                  <textarea
                    rows={2}
                    value={qText}
                    onChange={(e) => setQText(e.target.value)}
                    placeholder="Question text"
                    aria-label="Question text"
                    className={inputCls}
                  />
                  {opts.map((v, i) => (
                    <div key={i} className="flex items-center gap-2">
                      <span className="flex h-8 w-8 shrink-0 items-center justify-center rounded-xl bg-yellow-300 text-sm font-black text-[#3b2200]">
                        {LETTERS[i]}
                      </span>
                      <input
                        value={v}
                        onChange={(e) => setOpts((o) => o.map((x, j) => (j === i ? e.target.value : x)))}
                        placeholder={`Option ${LETTERS[i]}`}
                        aria-label={`Option ${LETTERS[i]}`}
                        className={inputCls}
                      />
                      <label className="flex shrink-0 items-center gap-1 text-xs font-black text-emerald-300">
                        <input
                          type="radio"
                          name="correct"
                          checked={correct === i}
                          onChange={() => setCorrect(i)}
                          aria-label={`Option ${LETTERS[i]} is correct`}
                        />
                        Correct
                      </label>
                    </div>
                  ))}
                  <textarea
                    rows={2}
                    value={expl}
                    onChange={(e) => setExpl(e.target.value)}
                    placeholder="Explanation (optional)"
                    aria-label="Explanation"
                    className={inputCls}
                  />
                  <Btn onClick={addManual} className="w-full">
                    ADD QUESTION
                  </Btn>
                </div>
              ) : (
                <div className="space-y-2">
                  <textarea
                    rows={9}
                    value={bulk}
                    onChange={(e) => setBulk(e.target.value)}
                    aria-label="Bulk questions"
                    placeholder={
                      "1. What is the capital of France?\nA. Berlin\nB. Paris\nC. Rome\nD. Madrid\nAnswer: B\nExplanation: Paris is the capital.\n\n2. Apa warna langit saat cerah?\nA. Hijau\nB. Merah\nC. Biru\nD. Hitam\nJawaban: C"
                    }
                    className={inputCls + " font-mono"}
                  />
                  <p className="text-xs text-white/60">
                    Use <b>Answer: B</b> or <b>Jawaban: B</b>. Optional <b>Explanation:</b> / <b>Penjelasan:</b>. Separate
                    questions with a blank line or a new number.
                  </p>

                  {parsed.blocks.length > 0 && (
                    <ul className="max-h-48 space-y-1.5 overflow-y-auto pr-1" aria-label="Parse results">
                      {parsed.blocks.map((b) => (
                        <li
                          key={b.index}
                          className={
                            "rounded-xl px-3 py-2 text-xs ring-2 " +
                            (b.question
                              ? "bg-emerald-500/10 ring-emerald-400/40"
                              : "bg-red-500/15 ring-red-400/70")
                          }
                        >
                          {b.question ? (
                            <span>
                              <b className="text-emerald-300">✓ Block {b.index}</b> · {b.question.question}{" "}
                              <span className="text-emerald-300">({LETTERS[b.question.correctIndex]})</span>
                            </span>
                          ) : (
                            <div>
                              <b className="text-red-300">✗ Block {b.index} needs fixing</b>
                              <ul className="mt-0.5 list-disc pl-4 text-red-100">
                                {b.errors.map((m, i) => (
                                  <li key={i}>{m}</li>
                                ))}
                              </ul>
                              <pre className="mt-1 whitespace-pre-wrap break-words rounded-lg bg-black/30 p-2 font-mono text-[11px] text-white/80">
                                {b.raw}
                              </pre>
                            </div>
                          )}
                        </li>
                      ))}
                    </ul>
                  )}

                  <div className="flex flex-wrap items-center gap-2">
                    <Btn
                      disabled={parsed.questions.length === 0 || parsed.invalidCount > 0}
                      onClick={() => {
                        replaceBank(parsed.questions);
                        setBulk("");
                      }}
                    >
                      Replace bank ({parsed.questions.length})
                    </Btn>
                    <Btn
                      tone="yellow"
                      disabled={parsed.questions.length === 0 || parsed.invalidCount > 0}
                      onClick={() => {
                        addToBank(parsed.questions);
                        setBulk("");
                      }}
                    >
                      Add to bank ({parsed.questions.length})
                    </Btn>
                    {parsed.invalidCount > 0 && (
                      <span className="text-xs font-bold text-red-300">
                        Fix {parsed.invalidCount} highlighted block{parsed.invalidCount > 1 ? "s" : ""} before saving.
                      </span>
                    )}
                  </div>
                </div>
              )}

              {/* current bank */}
              <div className="rounded-2xl bg-white/5 p-3 ring-1 ring-white/10">
                <div className="mb-2 flex items-center justify-between">
                  <h3 className="text-xs font-black tracking-widest text-sky-300">
                    ACTIVE BANK · {questions.length}
                  </h3>
                  <Btn tone="red" disabled={questions.length === 0} onClick={() => onChange([])} className="px-3 py-1 text-xs">
                    Clear all
                  </Btn>
                </div>
                {questions.length === 0 ? (
                  <p className="text-xs text-white/60">The bank is empty. Add questions, or use the Demo tab.</p>
                ) : (
                  <ol className="max-h-44 space-y-1 overflow-y-auto pr-1">
                    {questions.map((q, i) => (
                      <li key={`${q.id}-${i}`} className="flex items-start gap-2 text-xs">
                        <span className="w-5 shrink-0 font-black text-yellow-300">{i + 1}.</span>
                        <span className="flex-1">
                          {q.question} <span className="text-emerald-300">({LETTERS[q.correctIndex]})</span>
                        </span>
                        <button
                          type="button"
                          aria-label={`Delete question ${i + 1}`}
                          onClick={() => onChange(renumberQuestions(questions.filter((_, j) => j !== i)))}
                          className="shrink-0 rounded-md bg-red-500/30 px-2 font-black text-red-100 hover:bg-red-500/50"
                        >
                          ✕
                        </button>
                      </li>
                    ))}
                  </ol>
                )}
              </div>
            </>
          )}

          {/* ---------------------------- TAB 3: DEMO ---------------------------- */}
          {tab === "demo" && (
            <>
              <p className="text-sm text-white/80">
                {DEFAULT_QUESTIONS.length} general-knowledge questions are built in. No API key needed.
              </p>
              <ol className="max-h-64 space-y-1 overflow-y-auto rounded-2xl bg-white/5 p-3 text-xs ring-1 ring-white/10">
                {DEFAULT_QUESTIONS.map((q, i) => (
                  <li key={q.id}>
                    <b className="text-yellow-300">{i + 1}.</b> {q.question}
                  </li>
                ))}
              </ol>
              <Btn
                className="w-full py-3 text-base"
                onClick={() => {
                  onChange(DEFAULT_QUESTIONS);
                  ok(`Reset to the ${DEFAULT_QUESTIONS.length} demo questions.`);
                }}
              >
                RESET TO {DEFAULT_QUESTIONS.length} DEMO QUESTIONS
              </Btn>
            </>
          )}
        </div>

        {/* footer */}
        <div className="px-5 pb-[max(1rem,env(safe-area-inset-bottom))] pt-2">
          <Btn tone={enough ? "green" : "ghost"} onClick={onClose} className="w-full py-3 text-base">
            {enough ? `DONE · ${questions.length} QUESTIONS READY` : "CLOSE"}
          </Btn>
        </div>
      </div>
    </div>
  );
}
