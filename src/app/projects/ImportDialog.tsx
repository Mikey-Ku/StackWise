"use client";

import { useEffect, useRef, useState } from "react";
import type { Clue, RepoProposal } from "@/engine/repoplan";
import { cx } from "@/components/ui";

/** What /api/repo says about a folder. */
interface Reading {
  folder: string;
  name: string;
  description: string;
  hasPlan: boolean;
  proposal: RepoProposal;
}

const CONFIDENCE: Record<string, string> = {
  high: "Sure: its own package or config file",
  medium: "Fairly sure: two separate clues",
  low: "One weak clue",
};

function ClueList({ clues }: { clues: Clue[] }) {
  return (
    <ul className="apps-import__clues">
      {clues.slice(0, 4).map((c, i) => (
        <li key={i}>
          <code>
            {c.file}
            {c.line ? `:${c.line}` : ""}
          </code>{" "}
          {c.what}
        </li>
      ))}
      {clues.length > 4 && <li>and {clues.length - 4} more</li>}
    </ul>
  );
}

/**
 * "Make a plan from this folder": StackWise reads the project's files, shows what it found for each
 * part with the file and line it came from, asks about the parts it couldn't settle, and only then
 * writes the plan. The person picks every answer; nothing is guessed for them.
 */
export function ImportDialog({ folder, onClose, onCreated }: { folder: { path: string; name: string } | null; onClose: () => void; onCreated: (folder: string) => void }) {
  const ref = useRef<HTMLDialogElement>(null);
  const [reading, setReading] = useState<Reading | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [choices, setChoices] = useState<Record<string, string>>({});
  const [appName, setAppName] = useState("");
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    const dialog = ref.current;
    if (!dialog) return;
    if (folder && !dialog.open) dialog.showModal();
    if (!folder && dialog.open) dialog.close();
  }, [folder]);

  useEffect(() => {
    if (!folder) return;
    let stopped = false;
    void Promise.resolve().then(() => {
      if (stopped) return;
      setReading(null);
      setError(null);
      setChoices({});
      setAppName(folder.name);
    });
    fetch("/api/repo", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ path: folder.path }) })
      .then(async (r) => ({ ok: r.ok, body: await r.json() }))
      .then(({ ok, body }) => {
        if (stopped) return;
        if (ok) setReading(body as Reading);
        else setError(body.error ?? "StackWise couldn't read that folder.");
      })
      .catch(() => !stopped && setError("StackWise couldn't read that folder."));
    return () => {
      stopped = true;
    };
  }, [folder]);

  const create = async () => {
    if (!folder || !reading) return;
    setBusy(true);
    try {
      const r = await fetch("/api/repo", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ path: folder.path, write: true, choices, appName }) });
      const body = await r.json();
      if (!r.ok) setError(body.error ?? "StackWise couldn't make the plan.");
      else onCreated(reading.folder);
    } finally {
      setBusy(false);
    }
  };

  const slots = reading?.proposal.slots ?? [];
  const found = slots.filter((s) => s.status === "found");
  const questions = slots.filter((s) => s.status === "question");
  const missing = slots.filter((s) => s.status === "not_found");
  const unlisted = slots.flatMap((s) => s.unlisted.map((u) => ({ ...u, label: s.label })));

  return (
    <dialog ref={ref} className="mk-modal apps-import" onClose={onClose} aria-label="Make a plan from this folder">
      <div className="mk-modal__body mk-stack mk-gap-4">
        <div className="mk-row mk-gap-3">
          <div className="mk-grow mk-stack mk-gap-1">
            <span className="mk-eyebrow">Make a plan from this folder</span>
            <h3>{folder?.name}</h3>
          </div>
          <button type="button" className="mk-btn mk-btn--ghost mk-sm" onClick={onClose}>
            Cancel
          </button>
        </div>

        {!reading && !error && <p aria-busy>Reading the project&apos;s files...</p>}
        {error && <p className="apps-import__error" role="alert">{error}</p>}

        {reading && (
          <>
            <p>
              StackWise read the package files, config files and the variable names in example env files. It never opened a file with values in it. Check what it found before the plan is made.
            </p>
            {reading.hasPlan && <p className="apps-import__error">This folder already has a stackwise.plan.json. Open its plan instead.</p>}

            <section className="mk-stack mk-gap-2">
              <h4 className="apps-import__h">Found ({found.length})</h4>
              {found.length === 0 && <p>Nothing StackWise could name for sure.</p>}
              <ul className="apps-import__list">
                {found.map((s) => {
                  const c = s.candidates[0];
                  return (
                    <li key={s.slot} className="apps-import__row">
                      <div className="apps-import__part">
                        <span className="mk-muted">{s.label}</span>
                        <strong>{c.name}</strong>
                        <span className={cx("mk-badge", s.confidence === "high" ? "mk-badge--ok" : "mk-badge--warn")} title={CONFIDENCE[s.confidence ?? "low"]}>
                          {s.confidence === "high" ? "sure" : "fairly sure"}
                        </span>
                      </div>
                      <ClueList clues={c.clues} />
                    </li>
                  );
                })}
              </ul>
            </section>

            {questions.length > 0 && (
              <section className="mk-stack mk-gap-2">
                <h4 className="apps-import__h">Your call ({questions.length})</h4>
                <ul className="apps-import__list">
                  {questions.map((s) => (
                    <li key={s.slot} className="apps-import__row">
                      <label className="mk-stack mk-gap-1">
                        <span className="apps-import__part">
                          <span className="mk-muted">{s.label}</span>
                        </span>
                        <span className="apps-import__q">{s.question}</span>
                        <select className="mk-select mk-sm" value={choices[s.slot] ?? ""} onChange={(e) => setChoices((prev) => ({ ...prev, [s.slot]: e.target.value }))}>
                          <option value="">Leave it empty for now</option>
                          {s.candidates.map((c) => (
                            <option key={c.option} value={c.option}>
                              {c.name}
                            </option>
                          ))}
                        </select>
                      </label>
                      {s.candidates.map((c) => (
                        <div key={c.option} className="apps-import__cand">
                          <span className="mk-hint">{c.name}:</span>
                          <ClueList clues={c.clues} />
                        </div>
                      ))}
                    </li>
                  ))}
                </ul>
              </section>
            )}

            {unlisted.length > 0 && (
              <section className="mk-stack mk-gap-1">
                <h4 className="apps-import__h">Seen, but not in StackWise yet</h4>
                <ul className="apps-import__clues">
                  {unlisted.map((u) => (
                    <li key={`${u.label}-${u.name}`}>
                      {u.label}: {u.name} (<code>{u.clues[0].file}</code> {u.clues[0].what})
                    </li>
                  ))}
                </ul>
              </section>
            )}

            <p className="mk-hint">Not found: {missing.map((s) => s.label).join(", ") || "nothing"}. Those parts stay empty; add them on the canvas when you know.</p>
            {reading.proposal.truncated && <p className="mk-hint">This folder has more files than StackWise reads, so something may be missing.</p>}

            <label className="mk-stack mk-gap-1">
              <span className="mk-hint">App name</span>
              <input className="mk-input mk-sm" value={appName} maxLength={200} onChange={(e) => setAppName(e.target.value)} />
            </label>

            <div className="mk-row mk-gap-2 apps-import__actions">
              <span className="mk-hint mk-grow">Makes the plan and writes stackwise.plan.json into this folder.</span>
              <button type="button" className="mk-btn mk-btn--primary mk-sm" disabled={busy || reading.hasPlan} onClick={() => void create()}>
                {busy ? "Making the plan..." : "Make the plan"}
              </button>
            </div>
          </>
        )}
      </div>
    </dialog>
  );
}
