"use client";

import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState } from "react";
import type { RunRecord } from "@/local/runner";
import { cardStates, finishedBetween, mergeFlash, workingSlots, type CardRunState } from "./loopRuns";

/**
 * A plan's loop runs, for the Loops panel and the canvas: the list from /api/runs, the run being
 * looked at, polled every 1.5 seconds while it runs, and starting and stopping. It lives in the
 * workspace, not the panel, so the canvas keeps showing which parts are working with the panel
 * closed. Opening a plan whose newest run is still going picks that run up.
 */

const POLL_MS = 1500;
const FLASH_MS = 3500;

interface RunsState {
  planId: string;
  runs: RunRecord[];
  run: RunRecord | null;
}

async function getJson<T>(url: string, init?: RequestInit): Promise<{ ok: boolean; body: T & { error?: string } }> {
  const response = await fetch(url, { cache: "no-store", ...init });
  const body = (await response.json().catch(() => ({}))) as T & { error?: string };
  return { ok: response.ok, body };
}

export function useLoopRuns(planId: string) {
  const [state, setState] = useState<RunsState>({ planId, runs: [], run: null });
  const [flashes, setFlashes] = useState<Record<string, "passed" | "failed">>({});
  const current = state.planId === planId ? state : { planId, runs: [], run: null };
  const runId = current.run?.id ?? null;
  const running = current.run?.status === "running";
  const last = useRef<RunRecord | null>(null);

  const refreshList = useCallback(async () => {
    try {
      const { ok, body } = await getJson<{ runs: RunRecord[] }>(`/api/runs?plan=${encodeURIComponent(planId)}`);
      if (!ok) return;
      setState((s) => {
        const base = s.planId === planId ? s : { planId, runs: [], run: null };
        // A run still going when the plan opens is the one to watch.
        const run = base.run ?? (body.runs[0]?.status === "running" ? body.runs[0] : null);
        return { ...base, runs: body.runs, run };
      });
    } catch {
      // The server is away: the list stays as it was.
    }
  }, [planId]);

  useEffect(() => {
    const timer = window.setTimeout(() => void refreshList(), 0);
    return () => window.clearTimeout(timer);
  }, [refreshList]);

  const take = useCallback(
    (run: RunRecord) => {
      const finished = finishedBetween(last.current, run);
      last.current = run;
      if (finished.length) {
        setFlashes((f) => mergeFlash(f, finished));
        window.setTimeout(() => setFlashes((f) => Object.fromEntries(Object.entries(f).filter(([slot]) => !finished.some((x) => x.slot === slot)))), FLASH_MS);
      }
      setState((s) => (s.planId === run.planId ? { ...s, run, runs: s.runs.some((r) => r.id === run.id) ? s.runs.map((r) => (r.id === run.id ? run : r)) : [run, ...s.runs] } : s));
    },
    [],
  );

  // Poll the run being looked at while it runs.
  useEffect(() => {
    if (!runId || !running) return;
    let stopped = false;
    let timer = 0;
    const tick = async () => {
      try {
        const { ok, body } = await getJson<{ run: RunRecord }>(`/api/runs?id=${encodeURIComponent(runId)}`);
        if (stopped) return;
        if (ok) take(body.run);
      } catch {
        // Missed one; the next try comes in a moment.
      }
      if (!stopped) timer = window.setTimeout(tick, POLL_MS);
    };
    timer = window.setTimeout(tick, POLL_MS);
    return () => {
      stopped = true;
      window.clearTimeout(timer);
    };
  }, [runId, running, take]);

  /** Saves nothing itself: the caller saves the plan to disk first, since the server reads the loop from there. */
  const start = useCallback(
    async (loopId: string, folder: string): Promise<string | null> => {
      try {
        const { ok, body } = await getJson<{ run: RunRecord }>("/api/runs", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ planId, loopId, folder }) });
        if (!ok || !body.run) return body.error ?? "The run didn't start.";
        last.current = body.run;
        setState((s) => ({ planId, runs: [body.run, ...(s.planId === planId ? s.runs : [])], run: body.run }));
        return null;
      } catch {
        return "Couldn't reach StackWise's server.";
      }
    },
    [planId],
  );

  const stop = useCallback(
    async (id: string): Promise<string | null> => {
      try {
        const { ok, body } = await getJson<{ run: RunRecord }>(`/api/runs?id=${encodeURIComponent(id)}`, { method: "DELETE" });
        if (!ok) return body.error ?? "Couldn't stop the run.";
        take(body.run);
        return null;
      } catch {
        return "Couldn't reach StackWise's server.";
      }
    },
    [take],
  );

  /** Look at one run from the list (and fetch it fresh); null goes back to the loop. */
  const view = useCallback(
    async (id: string | null) => {
      if (!id) {
        setState((s) => ({ ...s, run: null }));
        last.current = null;
        return;
      }
      const listed = current.runs.find((r) => r.id === id) ?? null;
      last.current = listed;
      setState((s) => ({ ...s, run: listed }));
      try {
        const { ok, body } = await getJson<{ run: RunRecord }>(`/api/runs?id=${encodeURIComponent(id)}`);
        if (ok) take(body.run);
      } catch {
        // The listed copy stands.
      }
    },
    [current.runs, take],
  );

  const working = useMemo(() => workingSlots(current.run), [current.run]);
  const cards = useMemo(() => cardStates(working, flashes), [working, flashes]);
  const cardsKey = JSON.stringify(cards);
  // The same object until a part's state changes, so the canvas doesn't re-render on every poll.
  // eslint-disable-next-line react-hooks/exhaustive-deps -- keyed by content
  const stableCards = useMemo(() => cards, [cardsKey]);

  return { runs: current.runs, run: current.run, running: current.runs.some((r) => r.status === "running"), start, stop, view, refreshList, cards: stableCards };
}

export type LoopRuns = ReturnType<typeof useLoopRuns>;

/** Which parts have a task working (or just finished), by part: the canvas's cards read it. */
export const RunCardsContext = createContext<Record<string, CardRunState>>({});
export const useRunCard = (slot: string): CardRunState | undefined => useContext(RunCardsContext)[slot];
