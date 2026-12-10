"use client";

import { useMemo, useState } from "react";
import { buildPlan, checkLoop, defaultLoop, loopId, waves, type BuildTask, type Loop } from "@/engine";
import type { RunRecord } from "@/local/runner";
import { Icon } from "./icons";
import { RUN_STATUS_WORDS, TASK_STATUS, ago, applyDraft, budgetShare, confirmText, draftOf, formatUsd, runBlocker, runSummary, shortFolder, shortTask, tasksInOrder, wavesLine, type LoopDraft, type LoopModel } from "./loopRuns";
import { flushStore } from "./savedStore";
import { reduce } from "./store";
import { Seg, cx } from "./ui";
import type { LoopRuns } from "./useLoopRuns";
import type { PlanModel } from "./usePlans";

/**
 * The Loops panel: the plan's agent loops (src/engine/loops.ts), each edited in place with its
 * problems and waves shown live, and run with Claude Code through /api/runs. A run spends the
 * person's money, so Run asks once with the budget in the sentence, and a blocked loop or a plan
 * without a project folder can't start. The run itself (polling, stop, past runs) comes from
 * useLoopRuns in the workspace, so the canvas sees it with this panel closed.
 */

const MAX_LOOPS = 12;
const MODELS: { id: LoopModel | "default"; label: string }[] = [
  { id: "default", label: "Default" },
  { id: "haiku", label: "Haiku" },
  { id: "sonnet", label: "Sonnet" },
  { id: "opus", label: "Opus" },
];

function Section({ title, icon, children, right }: { title: string; icon: Parameters<typeof Icon>[0]["name"]; children: React.ReactNode; right?: React.ReactNode }) {
  return (
    <section className="ws-proj__sec">
      <div className="ws-proj__head">
        <span className="mk-eyebrow">
          <Icon name={icon} size={13} /> {title}
        </span>
        {right}
      </div>
      {children}
    </section>
  );
}

export function LoopsPanel({ model, runs, onOpenProject, onToast }: { model: PlanModel; runs: LoopRuns; onOpenProject?: () => void; onToast: (message: string) => void }) {
  const { plan, dispatch, index, input, rec } = model;
  const tasks = useMemo(() => buildPlan(index, input, rec.selection, plan), [index, input, rec.selection, plan]);
  const loops = plan.loops ?? {};
  const ids = Object.keys(loops);
  const [picked, setPicked] = useState<string | null>(null);
  const selectedId = picked && loops[picked] ? picked : (ids[0] ?? null);

  const newLoop = () => {
    const base = defaultLoop(tasks);
    const loop = ids.length ? { ...base, name: `${base.name} (${ids.length + 1})` } : base;
    const id = loopId(loop.name, ids);
    dispatch({ type: "setLoop", id, loop });
    setPicked(id);
  };

  return (
    <div className="ws-proj ws-loops">
      {runs.run && <RunView run={runs.run} onStop={async (id) => {
        const error = await runs.stop(id);
        if (error) onToast(error);
      }} onClose={() => void runs.view(null)} />}

      {ids.length === 0 ? (
        <div className="ws-loops__empty">
          <p className="mk-muted">A loop hands build tasks to Claude Code one after another, checks each with your commands, and stops on a failure, the turns or the budget. StackWise checks the loop first, the way it checks the stack.</p>
          <button type="button" className="mk-btn mk-btn--primary mk-sm" onClick={newLoop} disabled={!tasks.length}>
            <Icon name="plus" size={14} /> New loop
          </button>
          {!tasks.length && <p className="mk-hint">Add parts to the plan first: a loop builds the plan&apos;s tasks.</p>}
        </div>
      ) : (
        <>
          <ul className="ws-loops__list" aria-label="Loops">
            {ids.map((id) => {
              const loop = loops[id];
              const problems = checkLoop(tasks, loop);
              const blocked = problems.some((p) => p.level === "blocked");
              return (
                <li key={id}>
                  <button type="button" className={cx("ws-loops__item", id === selectedId && "is-on")} aria-pressed={id === selectedId} onClick={() => setPicked(id)}>
                    <span className="ws-loops__name">{loop.name}</span>
                    <span className="ws-loops__meta">
                      {loop.tasks.length} {loop.tasks.length === 1 ? "task" : "tasks"}
                      {loop.budgetUsd !== undefined ? `, up to ${formatUsd(loop.budgetUsd)}` : ""}
                    </span>
                    {blocked ? <span className="ws-proj__tag is-bad">Blocked</span> : problems.length ? <span className="ws-proj__tag is-warn">{problems.length} to look at</span> : <span className="ws-proj__tag is-ok">Ready</span>}
                  </button>
                </li>
              );
            })}
          </ul>
          <button type="button" className="ws-link ws-loops__new" onClick={newLoop} disabled={ids.length >= MAX_LOOPS || !tasks.length}>
            <Icon name="plus" size={13} /> New loop
          </button>
          {selectedId && <LoopEditor key={selectedId} id={selectedId} loop={loops[selectedId]} tasks={tasks} model={model} runs={runs} onOpenProject={onOpenProject} onRemoved={() => setPicked(null)} />}
        </>
      )}

      {runs.runs.length > 0 && (
        <Section title="Past runs" icon="history">
          <ul className="ws-loops__runs">
            {runs.runs.slice(0, 12).map((r) => (
              <li key={r.id}>
                <button type="button" className={cx("ws-loops__run", runs.run?.id === r.id && "is-on")} onClick={() => void runs.view(r.id)}>
                  <span className={cx("ws-loops__status", `is-${r.status}`)}>{RUN_STATUS_WORDS[r.status]}</span>
                  <span className="ws-loops__runname">{r.loopName}</span>
                  <span className="ws-loops__meta">
                    {ago(r.startedAt)}, {formatUsd(r.costUsd)}
                  </span>
                </button>
              </li>
            ))}
          </ul>
        </Section>
      )}
    </div>
  );
}

function LoopEditor({ id, loop, tasks, model, runs, onOpenProject, onRemoved }: { id: string; loop: Loop; tasks: BuildTask[]; model: PlanModel; runs: LoopRuns; onOpenProject?: () => void; onRemoved: () => void }) {
  const { plan, dispatch } = model;
  const [seen, setSeen] = useState(loop);
  const [draft, setDraft] = useState<LoopDraft>(() => draftOf(loop));
  const { loop: effective, errors } = useMemo(() => applyDraft(loop, draft), [loop, draft]);
  // The loop changed from outside (undo, another tab, Claude's design_loop): take it, but keep a field that's mid-fix.
  if (seen !== loop) {
    setSeen(loop);
    setDraft({ ...draftOf(loop), ...Object.fromEntries(Object.keys(errors).map((k) => [k, draft[k as keyof LoopDraft]])) });
  }
  const problems = useMemo(() => checkLoop(tasks, effective), [tasks, effective]);
  const order = useMemo(() => waves(tasks, effective), [tasks, effective]);
  const [confirming, setConfirming] = useState(false);
  const [starting, setStarting] = useState(false);
  const [error, setError] = useState<string | null>(null);

  /** Saves the typed fields that are valid, with a change from a control on top. */
  const commit = (patch: Partial<Loop> = {}) => {
    const next: Loop = { ...applyDraft(loop, draft).loop, ...patch };
    if ("model" in patch && patch.model === undefined) delete next.model;
    if (JSON.stringify(next) !== JSON.stringify(loop)) dispatch({ type: "setLoop", id, loop: next });
  };
  const field = (key: keyof LoopDraft) => ({
    value: draft[key],
    onChange: (e: React.ChangeEvent<HTMLInputElement | HTMLTextAreaElement>) => setDraft((d) => ({ ...d, [key]: e.target.value })),
    onBlur: () => commit(),
    "aria-invalid": errors[key] ? true : undefined,
  });

  const inLoop = new Set(effective.tasks);
  const known = new Set(tasks.map((t) => t.id));
  const gone = effective.tasks.filter((t) => !known.has(t));
  const setTasks = (next: Set<string>) => commit({ tasks: [...tasks.filter((t) => next.has(t.id)).map((t) => t.id), ...effective.tasks.filter((t) => !known.has(t) && next.has(t))] });
  const toggle = (taskId: string) => {
    const next = new Set(inLoop);
    if (next.has(taskId)) next.delete(taskId);
    else next.add(taskId);
    setTasks(next);
  };

  const hasErrors = Object.keys(errors).length > 0;
  const blocker = runBlocker({ problems, folder: plan.folder, running: runs.running, draftErrors: hasErrors });

  const go = async () => {
    if (!plan.folder) return;
    setStarting(true);
    setError(null);
    // The server reads the loop from ~/.stackwise/plans, so the plan goes to disk first, with this loop as shown.
    let store = model.store;
    if (JSON.stringify(effective) !== JSON.stringify(loop)) {
      const action = { type: "setLoop" as const, id, loop: effective };
      dispatch(action);
      store = reduce(model.history, action).store;
    }
    await flushStore(store);
    const failed = await runs.start(id, plan.folder);
    setStarting(false);
    if (failed) setError(failed);
    else setConfirming(false);
  };

  const blocked = problems.filter((p) => p.level === "blocked");
  const warnings = problems.filter((p) => p.level === "warning");

  return (
    <div className="ws-loop">
      <div className="mk-field">
        <label className="mk-label" htmlFor={`${id}-name`}>
          Name
        </label>
        <input id={`${id}-name`} className="mk-input mk-sm" spellCheck={false} maxLength={120} {...field("name")} />
        {errors.name && <span className="ws-loop__bad">{errors.name}</span>}
      </div>
      <div className="mk-field">
        <label className="mk-label" htmlFor={`${id}-goal`}>
          Goal
        </label>
        <textarea id={`${id}-goal`} className="mk-textarea mk-sm" rows={2} placeholder="What the loop is for. Every task's prompt starts with it." {...field("goal")} />
        {errors.goal && <span className="ws-loop__bad">{errors.goal}</span>}
      </div>

      <Section
        title={`Tasks, ${effective.tasks.length} of ${tasks.length}`}
        icon="checklist"
        right={
          <span className="ws-loop__quick">
            <button type="button" className="ws-link" onClick={() => setTasks(new Set(tasks.map((t) => t.id)))}>
              All
            </button>
            {" · "}
            <button type="button" className="ws-link" onClick={() => setTasks(new Set())}>
              None
            </button>
          </span>
        }
      >
        <ul className="ws-loop__tasks">
          {tasks.map((t) => (
            <li key={t.id}>
              <label className="mk-check ws-loop__task">
                <input type="checkbox" checked={inLoop.has(t.id)} onChange={() => toggle(t.id)} />
                <span>
                  {t.title}
                  <span className="mk-hint"> {shortTask(t.id, tasks)}</span>
                </span>
              </label>
            </li>
          ))}
          {gone.map((taskId) => (
            <li key={taskId}>
              <label className="mk-check ws-loop__task is-gone">
                <input type="checkbox" checked onChange={() => toggle(taskId)} />
                <span>
                  <code>{taskId}</code> <span className="ws-proj__tag is-bad">Not in the build plan</span>
                </span>
              </label>
            </li>
          ))}
        </ul>
      </Section>

      <div className="mk-field">
        <label className="mk-label" htmlFor={`${id}-checks`}>
          Checks, one per line
        </label>
        <textarea id={`${id}-checks`} className="mk-textarea mk-sm ws-loop__checks" rows={3} spellCheck={false} placeholder={"pnpm test\npnpm typecheck"} {...field("checks")} />
        <span className="mk-hint">{errors.checks ?? "Commands that prove the work is done. Empty uses the project's own typecheck, lint and test scripts."}</span>
      </div>

      <div className="ws-loop__row">
        <div className="mk-field">
          <label className="mk-label" htmlFor={`${id}-turns`}>
            Max turns per task
          </label>
          <input id={`${id}-turns`} className="mk-input mk-sm" inputMode="numeric" {...field("turns")} />
        </div>
        <div className="mk-field">
          <label className="mk-label" htmlFor={`${id}-budget`}>
            Budget, dollars
          </label>
          <input id={`${id}-budget`} className="mk-input mk-sm" inputMode="decimal" placeholder="None" {...field("budget")} />
        </div>
      </div>
      {(errors.turns || errors.budget) && <span className="ws-loop__bad">{errors.turns ?? errors.budget}</span>}

      <label className="mk-switch">
        <input type="checkbox" checked={effective.parallel} onChange={(e) => commit({ parallel: e.target.checked })} />
        <span className="mk-switch__track" aria-hidden />
        <span>
          Run tasks that don&apos;t depend on each other at the same time
          <span className="mk-hint ws-loop__sub">Each in its own git worktree. Needs a clean git repo.</span>
        </span>
      </label>

      <div className="mk-field">
        <span className="mk-label">Model</span>
        <Seg label="Model" value={effective.model ?? "default"} options={MODELS} onChange={(m) => commit({ model: m === "default" ? undefined : m })} />
      </div>

      {problems.length > 0 && (
        <ul className="ws-loop__problems" aria-label="What StackWise found">
          {[...blocked, ...warnings].map((p, n) => (
            <li key={`${p.title}-${n}`} className={cx("ws-loop__problem", p.level === "blocked" ? "is-blocked" : "is-warning")}>
              <strong>{p.title}</strong>
              {p.fix && <span>{p.fix}</span>}
            </li>
          ))}
        </ul>
      )}

      {order.length > 0 && (
        <Section title={effective.parallel ? "Order, in waves" : "Order"} icon="overview">
          <ol className="ws-loop__waves" aria-label={wavesLine(order, tasks)}>
            {order.map((wave, n) => (
              <li key={wave.join("+")} title={wave.map((taskId) => tasks.find((t) => t.id === taskId)?.title ?? taskId).join(", ")}>
                <span className="ws-loop__wavenum">{n + 1}</span>
                {wave.map((taskId) => shortTask(taskId, tasks)).join(" + ")}
              </li>
            ))}
          </ol>
        </Section>
      )}

      <div className="ws-loop__run">
        {!confirming ? (
          <button type="button" className="mk-btn mk-btn--primary mk-sm" disabled={Boolean(blocker)} onClick={() => setConfirming(true)}>
            <Icon name="play" size={13} /> Run
          </button>
        ) : (
          <div className="ws-loop__confirm" role="group" aria-label="Start the run">
            <p>
              <strong>{confirmText(plan.folder ?? "", effective.budgetUsd)}</strong>
            </p>
            <p className="mk-hint">
              {effective.tasks.length} {effective.tasks.length === 1 ? "task" : "tasks"}, up to {effective.maxTurns} turns each, with {effective.model ? effective.model[0].toUpperCase() + effective.model.slice(1) : "Claude Code's own model"}. You can stop it at any time.
            </p>
            <div className="ws-loop__btns">
              <button type="button" className="mk-btn mk-btn--primary mk-sm" disabled={starting || Boolean(blocker)} onClick={() => void go()}>
                {starting ? "Starting…" : "Start the run"}
              </button>
              <button type="button" className="mk-btn mk-btn--ghost mk-sm" disabled={starting} onClick={() => setConfirming(false)}>
                Cancel
              </button>
            </div>
          </div>
        )}
        {blocker && !confirming && (
          <p className="ws-loop__why">
            {blocker}{" "}
            {!plan.folder && !hasErrors && !problems.some((p) => p.level === "blocked") && onOpenProject && (
              <button type="button" className="ws-link" onClick={onOpenProject}>
                Open Project
              </button>
            )}
          </p>
        )}
        {error && <p className="ws-proj__error">{error}</p>}
      </div>

      <button
        type="button"
        className="ws-link ws-loop__remove"
        onClick={() => {
          dispatch({ type: "removeLoop", id });
          onRemoved();
        }}
      >
        Delete this loop
      </button>
    </div>
  );
}

function RunView({ run, onStop, onClose }: { run: RunRecord; onStop: (id: string) => void; onClose: () => void }) {
  const share = budgetShare(run);
  const live = run.status === "running";
  return (
    <section className={cx("ws-run", `is-${run.status}`)} aria-label="Run" aria-live="polite">
      <div className="ws-run__top">
        <span className={cx("ws-loops__status", `is-${run.status}`)}>{RUN_STATUS_WORDS[run.status]}</span>
        <strong className="ws-run__name">{run.loopName}</strong>
        {live ? (
          <button type="button" className="mk-btn mk-btn--danger mk-sm" onClick={() => onStop(run.id)}>
            <Icon name="stop" size={12} /> Stop
          </button>
        ) : (
          <button type="button" className="ws-iconbtn" aria-label="Hide this run" onClick={onClose}>
            <Icon name="close" size={13} />
          </button>
        )}
      </div>
      <p className="ws-run__sum">{runSummary(run)}</p>
      {share !== null && (
        <div className={cx("mk-meter", share >= 0.9 ? "mk-meter--danger" : share >= 0.6 ? "mk-meter--warn" : "mk-meter--ok")} aria-label={`${Math.round(share * 100)}% of the budget spent`}>
          <div className="mk-meter__fill" style={{ width: `${Math.round(share * 100)}%` }} />
        </div>
      )}
      <p className="mk-hint ws-run__where" title={run.projectDir}>
        {shortFolder(run.projectDir)}, started {ago(run.startedAt)}
      </p>
      {run.note && <p className="ws-run__note">{run.note}</p>}
      <ol className="ws-run__tasks">
        {tasksInOrder(run).map((task) => (
          <li key={task.id} className={cx("ws-run__task", `is-${task.status}`)}>
            <span className="ws-run__glyph" role="img" aria-label={TASK_STATUS[task.status].words}>
              {TASK_STATUS[task.status].glyph}
            </span>
            <span className="ws-run__body">
              <span className="ws-run__title">
                {task.title}
                <span className="ws-run__meta">
                  {task.turns !== undefined ? `${task.turns} ${task.turns === 1 ? "turn" : "turns"}` : ""}
                  {task.costUsd !== undefined ? `${task.turns !== undefined ? ", " : ""}${formatUsd(task.costUsd)}` : ""}
                </span>
              </span>
              {task.activity && (task.status === "running" || !task.summary) && <span className="ws-run__activity">{task.activity}</span>}
              {task.error && <span className="ws-run__error">{task.error}</span>}
              {task.checks?.some((c) => !c.ok) && (
                <details className="ws-run__fold">
                  <summary>Failed checks: {task.checks.filter((c) => !c.ok).map((c) => c.command).join(", ")}</summary>
                  {task.checks
                    .filter((c) => !c.ok && c.tail)
                    .map((c) => (
                      <pre key={c.command}>{c.tail}</pre>
                    ))}
                </details>
              )}
              {task.summary && (
                <details className="ws-run__fold">
                  <summary>What Claude said</summary>
                  <p>{task.summary}</p>
                </details>
              )}
              {task.branch && <span className="mk-hint">Branch {task.branch}</span>}
            </span>
          </li>
        ))}
      </ol>
    </section>
  );
}
