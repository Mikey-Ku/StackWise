import { describe, expect, it } from "vitest";
import { CHAT_LIMIT, compactSummary, initialStore, migrate, reduce, toSharedPlan, type ChatAgentItem, type ChatTurn, type History, type StoreAction } from "./store";

const NOW = "2026-09-15T12:00:00.000Z";

function start(): History {
  return { store: initialStore("p1", NOW), past: [], future: [] };
}

function run(history: History, ...actions: StoreAction[]): History {
  return actions.reduce((h, a) => reduce(h, a, NOW), history);
}

const active = (h: History) => h.store.plans[h.store.activeId];

describe("plan store", () => {
  it("applies a pre-fill as marked guesses without overwriting confirmed answers", () => {
    const h = run(
      start(),
      { type: "answer", needId: "login", answer: "no" },
      {
        type: "applyPrefill",
        by: "ai",
        features: ["Book a time", "Pay a deposit"],
        guesses: { login: { answer: "yes", evidence: "log in" }, users_pay: { answer: "yes", evidence: "pay a deposit" } },
      },
    );
    const plan = active(h);
    expect(plan.answers).toEqual({ login: "no", users_pay: "yes" });
    expect(plan.guesses).toEqual({ users_pay: { answer: "yes", evidence: "pay a deposit", by: "ai" } });
    expect(plan.features).toBe("Book a time\nPay a deposit");
    expect(plan.step).toBe("confirm");
  });

  it("drops an old guess that a new reading doesn't repeat", () => {
    const h = run(
      start(),
      { type: "applyPrefill", by: "keywords", features: [], guesses: { uploads: { answer: "yes", evidence: "photo" } } },
      { type: "applyPrefill", by: "ai", features: [], guesses: { users_pay: { answer: "yes", evidence: "pay" } } },
    );
    expect(active(h).answers).toEqual({ users_pay: "yes" });
  });

  it("confirms a guess when it's answered, and all guesses when the plan is built", () => {
    const h = run(
      start(),
      { type: "applyPrefill", by: "keywords", features: [], guesses: { login: { answer: "yes", evidence: "log in" }, uploads: { answer: "yes", evidence: "photo" } } },
      { type: "answer", needId: "login", answer: "yes" },
    );
    expect(Object.keys(active(h).guesses)).toEqual(["uploads"]);
    expect(active(run(h, { type: "confirmAll" })).guesses).toEqual({});
  });

  it("undoes and redoes plan changes but not typing", () => {
    let h = run(start(), { type: "setText", field: "appName", value: "Fade" }, { type: "place", slot: "hosting", optionId: "render" }, { type: "clearSlot", slot: "database" });
    expect(h.past).toHaveLength(2);
    h = run(h, { type: "undo" });
    expect(active(h).pinned).toEqual({ hosting: "render" });
    expect(active(h).appName).toBe("Fade");
    h = run(h, { type: "undo" }, { type: "undo" });
    expect(active(h).pinned).toEqual({});
    h = run(h, { type: "redo" });
    expect(active(h).pinned).toEqual({ hosting: "render" });
    h = run(h, { type: "autoPick", slot: "hosting" });
    expect(h.future).toEqual([]);
  });

  it("keeps several plans, and deleting the last one leaves a blank plan", () => {
    let h = run(start(), { type: "setText", field: "appName", value: "Fade" }, { type: "duplicatePlan", id: "p2", now: NOW });
    expect(h.store.order).toEqual(["p2", "p1"]);
    expect(active(h).appName).toBe("Fade (copy)");
    h = run(h, { type: "newPlan", id: "p3", now: NOW }, { type: "switchPlan", id: "p1" });
    expect(active(h).appName).toBe("Fade");
    h = run(h, { type: "deletePlan", now: NOW, fallbackId: "x" }, { type: "deletePlan", now: NOW, fallbackId: "x" }, { type: "deletePlan", now: NOW, fallbackId: "fresh" });
    expect(h.store.order).toEqual(["fresh"]);
    expect(active(h).appName).toBe("");
  });

  it("imports a shared plan as a new plan, ready to view", () => {
    const shared = toSharedPlan({ ...active(run(start(), { type: "setText", field: "appName", value: "Fade" }, { type: "place", slot: "hosting", optionId: "render" })) });
    const h = run(start(), { type: "importPlan", id: "p9", now: NOW, plan: shared });
    expect(active(h)).toMatchObject({ id: "p9", appName: "Fade", pinned: { hosting: "render" }, step: "plan" });
    expect(h.store.order).toEqual(["p9", "p1"]);
    // The library's pull got there first: the plan is still listed once.
    expect(run(h, { type: "importPlan", id: "p9", now: NOW, plan: shared }).store.order).toEqual(["p9", "p1"]);
  });

  it("applies Claude's change to the open plan as one undoable step, and quietly to other plans", () => {
    const h = run(start(), { type: "applyPrefill", by: "keywords", features: [], guesses: { uploads: { answer: "yes", evidence: "photo" } } });
    const plan = { ...toSharedPlan(active(h)), answers: { uploads: "yes" as const, sends_email: "yes" as const }, pinned: { email: "resend" } };
    const changed = run(h, { type: "applyRemote", id: "p1", plan });
    expect(active(changed)).toMatchObject({ answers: { uploads: "yes", sends_email: "yes" }, pinned: { email: "resend" }, guesses: {}, step: "plan" });
    expect(active(run(changed, { type: "undo" })).pinned).toEqual({});

    const two = run(changed, { type: "newPlan", id: "p2", now: NOW });
    const quiet = run(two, { type: "applyRemote", id: "p1", plan: { ...plan, appName: "Renamed by Claude" } });
    expect(quiet.store.plans.p1.appName).toBe("Renamed by Claude");
    expect(quiet.past).toEqual(two.past);
    expect(run(quiet, { type: "applyRemote", id: "missing", plan })).toBe(quiet);
  });

  it("tracks checklist items", () => {
    const h = run(start(), { type: "toggleCheck", itemId: "setup:render:0" }, { type: "toggleCheck", itemId: "build:hosting:render" }, { type: "toggleCheck", itemId: "setup:render:0" });
    expect(active(h).checked).toEqual({ "setup:render:0": false, "build:hosting:render": true });
    expect(h.past).toHaveLength(0);
  });

  it("remembers where parts were moved to, and tidying puts them back", () => {
    const moved = run(start(), { type: "moveNodes", spots: { "slot-hosting": { x: 40, y: -12 } } }, { type: "moveNodes", spots: { app: { x: 5, y: 5 } } });
    expect(active(moved).layout).toEqual({ "slot-hosting": { x: 40, y: -12 }, app: { x: 5, y: 5 } });
    expect(active(run(moved, { type: "tidyLayout" })).layout).toEqual({});
  });

  it("keeps moving a part out of the undo history, so undo stays about the plan", () => {
    const h = run(start(), { type: "answer", needId: "login", answer: "yes" }, { type: "moveNodes", spots: { app: { x: 9, y: 9 } } });
    expect(h.past).toHaveLength(1);
    const back = run(h, { type: "undo" });
    expect(active(back).answers).toEqual({});
  });

  it("remembers the folder the project was written into, and forgets it on request", () => {
    const linked = run(start(), { type: "setFolder", folder: "/Users/me/code/bird-count" });
    expect(active(linked).folder).toBe("/Users/me/code/bird-count");
    expect(active(run(linked, { type: "setFolder", folder: null })).folder).toBeUndefined();
  });

  it("keeps a note per part while typing, drops an empty one, and leaves undo alone", () => {
    const h = run(start(), { type: "editNote", slot: "payments", text: "Use test keys until launch.", optionId: "stripe", at: NOW });
    expect(active(h).notes.payments).toEqual({ text: "Use test keys until launch.", optionId: "stripe", updatedAt: NOW, by: "you" });
    expect(h.past).toHaveLength(0);
    expect(toSharedPlan(active(h)).notes).toEqual(active(h).notes);
    expect(active(run(h, { type: "editNote", slot: "payments", text: "   ", at: NOW })).notes).toEqual({});
  });

  const turn = (id: string, extra: Partial<ChatTurn> = {}): ChatTurn => ({ id, role: "claude", text: `answer ${id}`, at: NOW, about: "payments", ...extra });

  it("uses a suggested note in place of the old one or after it, as one undoable step", () => {
    const suggested = turn("t1", { proposal: { text: "Verify webhook signatures.", summary: "Adds the webhook rule", status: "open" } });
    const base = run(start(), { type: "editNote", slot: "payments", text: "Use test keys.", at: NOW }, { type: "addTurns", turns: [suggested] });

    const added = run(base, { type: "useNote", slot: "payments", text: "Verify webhook signatures.", mode: "append", by: "claude", at: NOW, turnId: "t1" });
    expect(active(added).notes.payments).toMatchObject({ text: "Use test keys.\n\nVerify webhook signatures.", by: "claude" });
    expect(active(added).chat[0].proposal!.status).toBe("added");

    const replaced = run(base, { type: "useNote", slot: "payments", text: "Verify webhook signatures.", mode: "replace", by: "claude", at: NOW, turnId: "t1" });
    expect(active(replaced).notes.payments!.text).toBe("Verify webhook signatures.");
    expect(active(replaced).chat[0].proposal!.status).toBe("used");

    const undone = run(replaced, { type: "undo" });
    expect(active(undone).notes.payments!.text).toBe("Use test keys.");
    expect(active(undone).chat[0].proposal!.status).toBe("open");
  });

  it("switches to a suggested option as one undoable step", () => {
    const base = run(start(), { type: "addTurns", turns: [turn("t1", { about: "email", swap: { optionId: "postmark", status: "open" } })] });
    const swapped = run(base, { type: "useSwap", slot: "email", optionId: "postmark", turnId: "t1" });
    expect(active(swapped).pinned.email).toBe("postmark");
    expect(active(swapped).chat[0].swap!.status).toBe("used");
    expect(active(run(swapped, { type: "undo" })).pinned.email).toBeUndefined();
  });

  it("keeps the latest turns of a conversation, dismisses suggestions and clears on request", () => {
    const many = Array.from({ length: CHAT_LIMIT + 5 }, (_, i) => turn(`t${i}`));
    const h = run(start(), { type: "addTurns", turns: many }, { type: "addTurns", turns: [turn("last", { about: "ai", proposal: { text: "x", summary: "y", status: "open" }, text: "z".repeat(9000) })] });
    const thread = active(h).chat;
    expect(thread).toHaveLength(CHAT_LIMIT);
    expect(thread.at(-1)!.id).toBe("last");
    expect(thread.at(-1)!.text.length).toBe(4000);
    expect(h.past).toHaveLength(0);

    const dismissed = run(h, { type: "dismissSuggestion", turnId: "last", what: "proposal" });
    expect(active(dismissed).chat.at(-1)!.proposal!.status).toBe("dismissed");
    expect(active(run(dismissed, { type: "newChat", at: NOW })).chat).toEqual([]);
  });

  it("merges the per-part conversations saved before into one, in time order, each tagged with its part", () => {
    const saved = initialStore("p1", NOW) as unknown as { plans: Record<string, Record<string, unknown>> };
    delete saved.plans.p1.chat;
    saved.plans.p1.threads = {
      payments: [{ id: "b", role: "claude", text: "second", at: "2026-09-22T10:02:00.000Z" }],
      email: [{ id: "a", role: "you", text: "first", at: "2026-09-22T10:01:00.000Z" }],
    };
    const plan = migrate(saved, "p9", NOW)!.plans.p1;
    expect(plan.chat.map((t) => [t.id, t.about])).toEqual([
      ["a", "email"],
      ["b", "payments"],
    ]);
    expect("threads" in plan).toBe(false);
  });

  it("takes notes from Claude's changes and from imported plans", () => {
    const h = run(start(), { type: "setText", field: "appName", value: "Fade" });
    const shared = { ...toSharedPlan(active(h)), notes: { email: { text: "Send from hello@", updatedAt: NOW, by: "claude" as const } } };
    expect(active(run(h, { type: "applyRemote", id: "p1", plan: shared })).notes.email!.by).toBe("claude");
    expect(active(run(h, { type: "importPlan", id: "p2", now: NOW, plan: shared })).notes.email!.text).toBe("Send from hello@");
  });

  it("adds, changes and removes loops as undoable plan changes that travel with the shared plan", () => {
    const loop = { name: "Build the app", goal: "", tasks: ["setup"], checks: [], maxTurns: 40, parallel: false };
    let h = run(start(), { type: "setLoop", id: "loop-build-the-app", loop }, { type: "setLoop", id: "loop-build-the-app", loop: { ...loop, budgetUsd: 2 } });
    expect(active(h).loops).toEqual({ "loop-build-the-app": { ...loop, budgetUsd: 2 } });
    expect(toSharedPlan(active(h)).loops).toEqual(active(h).loops);
    expect(h.past).toHaveLength(2);
    h = run(h, { type: "undo" });
    expect(active(h).loops!["loop-build-the-app"].budgetUsd).toBeUndefined();
    h = run(h, { type: "removeLoop", id: "loop-build-the-app" });
    expect(active(h).loops).toBeUndefined();
    expect("loops" in toSharedPlan(active(h))).toBe(false);
    h = run(h, { type: "undo" });
    expect(Object.keys(active(h).loops!)).toEqual(["loop-build-the-app"]);
  });

  it("keeps the loops of an imported plan", () => {
    const loop = { name: "Login", goal: "", tasks: ["part:login"], checks: ["pnpm test"], maxTurns: 20, parallel: false };
    const shared = { ...toSharedPlan(active(start())), loops: { "loop-login": loop } };
    expect(active(run(start(), { type: "importPlan", id: "p2", now: NOW, plan: shared })).loops).toEqual({ "loop-login": loop });
  });

  it("copies the layout and the folder into a duplicate", () => {
    const h = run(start(), { type: "moveNodes", spots: { app: { x: 3, y: 4 } } }, { type: "setFolder", folder: "/Users/me/code/a" }, { type: "duplicatePlan", id: "p2", now: NOW });
    expect(active(h).layout).toEqual({ app: { x: 3, y: 4 } });
    expect(active(h).folder).toBe("/Users/me/code/a");
  });
});

describe("saved data from the first release", () => {
  it("wraps a version 1 plan into a store and converts its keyword guesses", () => {
    const store = migrate(
      { version: 1, step: "plan", appName: "Fade", description: "d", features: "", answers: { login: "yes" }, guesses: { uploads: "photo" }, size: "up_to_100", priority: "learn", builderId: "cursor", pinned: { hosting: "render" }, selectedSlot: "hosting" },
      "p1",
      NOW,
    )!;
    const plan = store.plans.p1;
    expect(plan).toMatchObject({ appName: "Fade", priority: "learn", pinned: { hosting: "render" }, checked: {} });
    expect(plan.guesses).toEqual({ uploads: { answer: "yes", evidence: "photo", by: "keywords" } });
    expect("selectedSlot" in plan).toBe(false);
  });

  it("fills in what a later release added, like the canvas layout", () => {
    const saved = { version: 2, activeId: "p1", order: ["p1"], plans: { p1: { id: "p1", createdAt: NOW, updatedAt: NOW, step: "plan", appName: "Fade", description: "", features: "", answers: {}, guesses: {}, size: "up_to_100", priority: "learn", builderId: "cursor", pinned: {}, checked: {} } } };
    const plan = migrate(saved, "p9", NOW)!.plans.p1;
    expect(plan.layout).toEqual({});
    expect(plan.priority).toBe("learn");
  });

  it("ignores anything it doesn't recognize", () => {
    expect(migrate(null, "p", NOW)).toBeNull();
    expect(migrate({ version: 7 }, "p", NOW)).toBeNull();
    expect(migrate({ version: 2, activeId: "gone", plans: {} }, "p", NOW)).toBeNull();
  });

  it("starts from a template: its answers become guesses to confirm, and it can pick a phone toolkit, as one undoable step", () => {
    const h = run(start(), { type: "applyTemplate", label: "iOS app", description: "An iPhone app.", answers: { login: "yes", might_go_mobile: "yes" }, pinned: { mobile: "native-mobile" } });
    const plan = active(h);
    expect(plan).toMatchObject({ step: "confirm", description: "An iPhone app.", answers: { login: "yes", might_go_mobile: "yes" }, pinned: { mobile: "native-mobile" } });
    expect(plan.guesses.login).toEqual({ answer: "yes", evidence: "iOS app", by: "template" });
    expect(active(run(h, { type: "undo" })).step).toBe("describe");
    const typed = run(start(), { type: "setText", field: "description", value: "My own words" }, { type: "applyTemplate", label: "Web app", description: "A web app.", answers: {} });
    expect(active(typed).description).toBe("My own words");
  });
});

describe("past chats", () => {
  const say = (id: string, role: ChatTurn["role"], text: string, at = NOW): ChatTurn => ({ id, role, text, at, about: "framework" });

  it("keeps the old conversation when a new one starts, titled by its first message", () => {
    const h = run(start(), { type: "addTurns", turns: [say("u1", "you", "Which keys does Stripe need?"), say("a1", "facts", "Three.")] }, { type: "newChat", at: NOW });
    expect(active(h).chat).toEqual([]);
    expect(active(h).pastChats.map((past) => [past.id, past.title, past.turns.length])).toEqual([["u1", "Which keys does Stripe need?", 2]]);
  });

  it("doesn't keep an empty conversation, and reopens a past one in place of the current", () => {
    const h = run(
      start(),
      { type: "newChat", at: NOW },
      { type: "addTurns", turns: [say("u1", "you", "First chat")] },
      { type: "newChat", at: NOW },
      { type: "addTurns", turns: [say("u2", "you", "Second chat")] },
      { type: "openChat", id: "u1", at: NOW },
    );
    expect(active(h).chat.map((turn) => turn.id)).toEqual(["u1"]);
    expect(active(h).pastChats.map((past) => past.title)).toEqual(["Second chat"]);
  });

  it("forgets past chats on request, and never shares them", () => {
    const h = run(start(), { type: "addTurns", turns: [say("u1", "you", "Hello")] }, { type: "newChat", at: NOW });
    expect("pastChats" in toSharedPlan(active(h))).toBe(false);
    expect(active(run(h, { type: "forgetChats" })).pastChats).toEqual([]);
  });

  it("gives an older saved plan an empty list of past chats", () => {
    const saved = JSON.parse(JSON.stringify(start().store)) as { plans: Record<string, Record<string, unknown>> };
    for (const plan of Object.values(saved.plans)) delete plan.pastChats;
    const back = migrate(saved, "x", NOW)!;
    expect(back.plans[back.activeId].pastChats).toEqual([]);
  });
});

describe("new chat and compacting", () => {
  const say = (id: string, role: ChatTurn["role"], text: string, at = NOW): ChatTurn => ({ id, role, text, at, about: "framework" });
  const message = (id: string, from: "you" | "agent", text: string, at: string): ChatAgentItem => ({ kind: "message", message: { id, at, from, agent: "claude-code", text } });

  it("starts an empty chat from now, and keeps what the agent said with the old one", () => {
    const agent = [message("m1", "you", "What is this project?", "2026-10-22T10:00:00.000Z"), message("m2", "agent", "A proposal writer. More below.", "2026-10-22T10:00:05.000Z")];
    const h = run(start(), { type: "newChat", at: "2026-10-22T11:00:00.000Z", agent });
    const plan = active(h);
    expect(plan.chatSince).toBe("2026-10-22T11:00:00.000Z");
    expect(plan.chat).toEqual([]);
    expect(plan.pastChats[0]).toMatchObject({ id: "m-m1", title: "What is this project?", agent });
  });

  it("brings a reopened chat's agent messages back with it", () => {
    const agent = [message("m1", "you", "Hello", "2026-10-22T10:00:00.000Z")];
    const h = run(start(), { type: "newChat", at: "2026-10-22T11:00:00.000Z", agent }, { type: "openChat", id: "m-m1", at: "2026-10-22T12:00:00.000Z" });
    expect(active(h).chatAgent).toEqual(agent);
    expect(active(h).chatSince).toBe("2026-10-22T12:00:00.000Z");
  });

  it("keeps the newest three past chats whole and compacts older ones to their questions", () => {
    let h = start();
    for (let n = 1; n <= 4; n++) h = run(h, { type: "addTurns", turns: [say(`u${n}`, "you", `Question ${n}?`), say(`a${n}`, "facts", `Answer ${n}. With more detail after.`)] }, { type: "newChat", at: NOW });
    const past = active(h).pastChats;
    expect(past.map((p) => p.summary === undefined)).toEqual([true, true, true, false]);
    expect(past[3].turns).toEqual([]);
    expect(past[3].summary).toBe("An earlier chat, compacted to its questions and the first line of each answer.\n- You: Question 1?\n- StackWise: Answer 1.");
  });

  it("reopens a compacted chat as its summary", () => {
    let h = start();
    for (let n = 1; n <= 4; n++) h = run(h, { type: "addTurns", turns: [say(`u${n}`, "you", `Question ${n}?`)] }, { type: "newChat", at: NOW });
    h = run(h, { type: "openChat", id: "u1", at: NOW });
    expect(active(h).chat).toHaveLength(1);
    expect(active(h).chat[0]).toMatchObject({ by: "summary", role: "facts" });
  });

  it("caps a summary at six questions", () => {
    const turns = Array.from({ length: 8 }, (_, n) => say(`u${n}`, "you", `Q${n}`));
    const summary = compactSummary({ turns, agent: [] });
    expect(summary.split("\n").filter((line) => line.startsWith("- You:"))).toHaveLength(6);
    expect(summary).toContain("And 2 more questions.");
  });
});
