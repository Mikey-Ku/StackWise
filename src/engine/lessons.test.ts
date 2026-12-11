import { describe, expect, it } from "vitest";
import { addLesson, creditLessons, LessonError, lessonLine, passRate, selectLessons, type Lesson } from "./lessons";

const NOW = "2026-12-09T00:00:00.000Z";
const lesson = (id: string, over: Partial<Lesson> = {}): Lesson => ({ id, text: `Lesson ${id} for the next agent.`, options: ["vercel"], slots: [], source: "agent", createdAt: NOW, wins: 0, losses: 0, status: "active", evidence: [], ...over });

describe("adding lessons", () => {
  it("adds one tied to a service, and keeps a repeat once", () => {
    const first = addLesson([], { text: "Set env vars  before the first build.", options: ["vercel"], source: "agent" }, "l-aaaaaa", NOW);
    expect(first.added).toBe(true);
    expect(first.lesson.text).toBe("Set env vars before the first build.");
    const again = addLesson(first.lessons, { text: "set env vars before the first build!", options: ["vercel"], source: "agent" }, "l-bbbbbb", NOW);
    expect(again.added).toBe(false);
    expect(again.lessons).toHaveLength(1);
  });

  it("refuses text that's too short, too long, has an em dash, or is about nothing", () => {
    expect(() => addLesson([], { text: "short", options: ["vercel"], source: "agent" }, "l-aaaaaa", NOW)).toThrow(LessonError);
    expect(() => addLesson([], { text: "x".repeat(301), options: ["vercel"], source: "agent" }, "l-aaaaaa", NOW)).toThrow("under 300");
    expect(() => addLesson([], { text: "Deploy first — then set vars.", options: ["vercel"], source: "agent" }, "l-aaaaaa", NOW)).toThrow("em dashes");
    expect(() => addLesson([], { text: "A lesson about nothing at all.", source: "agent" }, "l-aaaaaa", NOW)).toThrow("Say which services");
  });
});

describe("choosing lessons", () => {
  it("tries a new lesson before a proven one sinks it, and ranks a reliable one over a failing one", () => {
    const proven = lesson("l-proven", { wins: 8, losses: 1 });
    const failing = lesson("l-failing", { wins: 1, losses: 3 });
    const fresh = lesson("l-fresh");
    const picked = selectLessons([failing, proven, fresh], { options: ["vercel"], slots: [] }, 2).map((l) => l.id);
    expect(picked).toEqual(["l-fresh", "l-proven"]);
  });

  it("puts pinned lessons first and leaves out retired ones, disputed ones and other services", () => {
    const all = [lesson("l-a", { wins: 9 }), lesson("l-pin", { status: "pinned", losses: 4 }), lesson("l-old", { status: "retired" }), lesson("l-dis", { disputes: { option: "vercel", fact: "x" } }), lesson("l-other", { options: ["netlify"] })];
    expect(selectLessons(all, { options: ["vercel"], slots: [] }).map((l) => l.id)).toEqual(["l-pin", "l-a"]);
    expect(selectLessons([lesson("l-slot", { options: [], slots: ["hosting"] })], { options: ["vercel"], slots: ["hosting"] })).toHaveLength(1);
  });
});

describe("learning from outcomes", () => {
  it("counts a pass or a failure for the lessons handed out, and keeps the evidence", () => {
    const after = creditLessons([lesson("l-a"), lesson("l-b")], ["l-a"], true, "run-1");
    expect(after[0]).toMatchObject({ wins: 1, losses: 0, evidence: ["run-1"] });
    expect(after[1]).toMatchObject({ wins: 0, losses: 0 });
  });

  it("retires a lesson that keeps coming with failures, but never a pinned one", () => {
    let lessons = [lesson("l-bad"), lesson("l-kept", { status: "pinned" })];
    for (let i = 0; i < 5; i++) lessons = creditLessons(lessons, ["l-bad", "l-kept"], false, `run-${i}`);
    expect(lessons[0].status).toBe("retired");
    expect(lessons[1].status).toBe("pinned");
    expect(passRate(lessons[0])).toBeLessThan(0.35);
  });

  it("shows its record to the agent", () => {
    expect(lessonLine(lesson("l-a", { wins: 3, losses: 1 }))).toBe("Lesson l-a for the next agent. (held up in 3 of 4 runs)");
    expect(lessonLine(lesson("l-a"))).toContain("(new)");
  });
});
