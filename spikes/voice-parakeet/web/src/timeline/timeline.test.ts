import { expect, test } from "bun:test";
import { frameToMs, perfToAudioMs } from "../audio/clock";
import type { Action } from "../actions/types";
import type { Word } from "../ws";
import { suggestLabelFixes } from "./labelFix";
import { fmtTime, joinWords, timelineToMarkdown } from "./markdown";
import { mergeTimeline } from "./merge";

const w = (t: string, startMs: number): Word => ({ w: t, startMs, endMs: startMs + 200 });
const act = (tMs: number, id = "r1"): Action => ({
  tMs,
  kind: "el.select",
  target: { id, label: "Login", type: "rect" },
  detail: {},
});

test("merge: action goes after last word with startMs <= tMs", () => {
  const items = mergeTimeline([w("a", 0), w("b", 500), w("c", 1000)], [act(500), act(1200)]);
  const seq = items.map((i) => (i.type === "word" ? i.word.w : "ACT"));
  expect(seq).toEqual(["a", "b", "ACT", "c", "ACT"]);
});

test("merge: sorts unsorted input, keeps leading and trailing items", () => {
  const items = mergeTimeline([w("b", 500), w("a", 0)], [act(900), act(-5)]);
  const seq = items.map((i) => (i.type === "word" ? i.word.w : "ACT"));
  expect(seq).toEqual(["ACT", "a", "b", "ACT"]);
});

test("markdown: groups words between actions", () => {
  const items = mergeTimeline(
    [w("make", 1200), w("this", 1500), w("bigger", 2000)],
    [act(1800)],
  );
  expect(timelineToMarkdown(items)).toBe(
    ['[00:01.2] "make this"', '[00:01.8] → selected rect "Login" (#r1)', '[00:02.0] "bigger"'].join("\n"),
  );
});

test("markdown: move and label fixes", () => {
  const move: Action = {
    tMs: 3400,
    kind: "el.move",
    target: { id: "r12", label: "Login", type: "rect" },
    detail: { fromX: 10, fromY: 20, toX: 250, toY: 20 },
  };
  const md = timelineToMarkdown(mergeTimeline([], [move]), [
    { from: "log in", to: "Login", id: "r12", score: 0, startMs: 0 },
  ]);
  expect(md).toContain("[00:03.4] → moved #r12 (+240, +0)");
  expect(md).toContain('- "log in" → "Login" (#r12)');
});

test("fmtTime", () => {
  expect(fmtTime(0)).toBe("00:00.0");
  expect(fmtTime(65_450)).toBe("01:05.4");
});

test("label fix: 2-word phrase and near typo", () => {
  const words = [w("open", 0), w("log", 300), w("in.", 600), w("the", 900), w("databse", 1200)];
  const fixes = suggestLabelFixes(words, [
    { id: "r1", label: "Login" },
    { id: "r2", label: "Database" },
  ]);
  expect(fixes.map((f) => [f.from, f.to])).toContainEqual(["log in", "Login"]);
  expect(fixes.map((f) => [f.from, f.to])).toContainEqual(["databse", "Database"]);
});

test("label fix: exact match and unrelated words give nothing", () => {
  const words = [w("login", 0), w("banana", 300)];
  expect(suggestLabelFixes(words, [{ id: "r1", label: "Login" }])).toEqual([]);
});

test("label fix: no fix next to an exact label or for stopword phrases", () => {
  const words = [w("Move", 0), w("it", 200), w("to", 400), w("API", 600), w("notes.", 800), w("Open", 1000), w("the", 1200), w("Changes", 1400), w("panel.", 1600)];
  const fixes = suggestLabelFixes(words, [
    { id: "n1", label: "API notes" },
    { id: "t1", label: "Write API notes" },
    { id: "p1", label: "Changes" },
  ]);
  expect(fixes).toEqual([]);
});

test("label fix: joined words still match a two-word label", () => {
  const words = [w("the", 0), w("Signupflow", 300)];
  const fixes = suggestLabelFixes(words, [{ id: "r3", label: "Signup flow" }]);
  expect(fixes.map((f) => [f.from, f.to])).toEqual([["Signupflow", "Signup flow"]]);
});

test("clock: frame and perf mapping", () => {
  expect(frameToMs(16000 + 1600, 16000)).toBe(100);
  const state = {
    sampleRate: 16000,
    startFrame: 16000,
    exact: true,
    ts: { contextTime: 2, performanceTime: 5000 },
    perfAtStart: 4000,
  };
  const r = perfToAudioMs(state, 5500); // ctx time 2.5 s => frame 40000
  expect(r.method).toBe("output-timestamp");
  expect(r.tMs).toBe(1500);
  expect(perfToAudioMs({ ...state, ts: null }, 5500)).toEqual({
    tMs: 1500,
    method: "perf-fallback",
  });
});

test("agent output drops filler words", () => {
  const words = [w("Could", 0), w("you", 100), w("uh", 200), w("change", 300), w("this", 400), w("äh,", 500), w("box?", 600)];
  expect(joinWords(words)).toBe("Could you change this, box?");
  expect(joinWords([w("Uh.", 0)])).toBe("");
});
