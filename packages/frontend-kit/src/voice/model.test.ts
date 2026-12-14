import { describe, expect, it } from "vitest";
import {
   formatVoiceDuration,
   initialVoice,
   liveItems,
   MIC_WAIT_MS,
   SILENCE_HINT_MS,
   type VoiceEvent,
   type VoiceModel,
   voiceReducer,
   wordCount,
} from "./model";

const run = (events: VoiceEvent[], from: VoiceModel = initialVoice) =>
   events.reduce(voiceReducer, from);
const recording = run([{ type: "start" }, { type: "started" }]);
const chunk = (rms: number): VoiceEvent => ({ type: "chunk", rms, ms: 100 });

describe("voiceReducer", () => {
   it("goes idle → starting → recording → stopping → done", () => {
      const s1 = run([{ type: "start" }]);
      expect(s1.phase).toBe("starting");
      expect(recording.phase).toBe("recording");
      const s3 = voiceReducer(recording, { type: "stop" });
      expect(s3.phase).toBe("stopping");
      expect(voiceReducer(s3, { type: "stopped" }).phase).toBe("done");
   });

   it("ignores a second start while busy, and allows one after done or an error", () => {
      expect(voiceReducer(recording, { type: "start" })).toBe(recording);
      const failed = run([{ type: "fail", error: { kind: "permission", message: "no" } }]);
      expect(failed).toMatchObject({ phase: "error", error: { kind: "permission" } });
      expect(voiceReducer(failed, { type: "start" })).toMatchObject({
         phase: "starting",
         error: null,
      });
   });

   it("cancel goes back to idle", () => {
      expect(voiceReducer(recording, { type: "cancel" })).toEqual(initialVoice);
   });

   it("partials replace each other; a final replaces its partial; a late partial is ignored", () => {
      const s = run(
         [
            { type: "live", live: { type: "Partial", utt: 0, text: "Make" } },
            { type: "live", live: { type: "Partial", utt: 0, text: "Make this" } },
            {
               type: "live",
               live: { type: "Final", utt: 0, text: "Make this bigger." },
            },
            { type: "live", live: { type: "Partial", utt: 0, text: "Make th" } },
            { type: "live", live: { type: "Partial", utt: 1, text: "Move it" } },
         ],
         recording,
      );
      expect(liveItems(s)).toEqual([
         { type: "words", utt: 0, text: "Make this bigger.", final: true },
         { type: "words", utt: 1, text: "Move it", final: false },
      ]);
      expect(voiceReducer(s, { type: "live", live: { type: "Error", message: "x" } }).warning).toBe(
         "x",
      );
   });

   it("live text after the recording ended is ignored", () => {
      const done = run([{ type: "cancel" }], recording);
      expect(
         voiceReducer(done, { type: "live", live: { type: "Partial", utt: 0, text: "late" } }),
      ).toBe(done);
   });
});

describe("live items: words and actions by audio time", () => {
   const vad = (t_ms: number): VoiceEvent => ({
      type: "live",
      live: { type: "Vad", speaking: true, t_ms },
   });
   const partial = (utt: number, text: string): VoiceEvent => ({
      type: "live",
      live: { type: "Partial", utt, text },
   });
   const final = (utt: number, text: string): VoiceEvent => ({
      type: "live",
      live: { type: "Final", utt, text },
   });
   const action = (t_ms: number, label: string) => ({
      t_ms,
      kind: "panel.open",
      target: { id: label.toLowerCase(), label, type: "panel" },
   });
   const order = (m: VoiceModel) =>
      liveItems(m).map((i) =>
         i.type === "words" ? `${i.final ? "" : "~"}${i.text}` : `[${i.text}]`,
      );

   it("puts each action after the utterances that started before it; partials go last", () => {
      const s = run(
         [
            vad(400),
            partial(0, "Make this"),
            final(0, "Make this bigger."),
            vad(2200),
            partial(1, "Move it"),
            {
               type: "actions",
               actions: [action(100, "Tasks"), action(1800, "Files"), action(2500, "Changes")],
            },
         ],
         recording,
      );
      expect(s.uttStart).toEqual({ 0: 400, 1: 2200 });
      expect(order(s)).toEqual([
         '[opened panel "Tasks"]',
         "Make this bigger.",
         '[opened panel "Files"]',
         "~Move it",
         '[opened panel "Changes"]',
      ]);
   });

   it("an utterance without its own speech start starts where it was first heard, never before the last", () => {
      const s = run(
         [
            vad(300),
            partial(0, "One"),
            { type: "chunk", rms: 0.05, ms: 5000 },
            partial(1, "two"),
            { type: "actions", actions: [action(4000, "Files")] },
         ],
         recording,
      );
      expect(s.uttStart).toEqual({ 0: 300, 1: 5000 });
      expect(order(s)).toEqual(["~One", '[opened panel "Files"]', "~two"]);
   });

   /** One utterance, no pause: the words come in as partials, and the actions come in between. */
   const SAID =
      "No hey, could you please um here at this one just add Lorem Ipsum and make this one with a blue background please";
   const upTo = (n: number) => SAID.split(" ").slice(0, n).join(" ");
   const acts = [3455, 6064, 9464, 12534].map((t, i) => action(t, `P${i}`));

   it("an action while an utterance has live text goes after the words shown then", () => {
      const s = run(
         [
            vad(500),
            partial(0, upTo(4)),
            { type: "actions", actions: acts.slice(0, 1) },
            partial(0, upTo(9)),
            { type: "actions", actions: acts.slice(0, 2) },
            partial(0, upTo(15)),
            { type: "actions", actions: acts.slice(0, 3) },
            partial(0, upTo(22)),
            { type: "actions", actions: acts },
            partial(0, SAID),
         ],
         recording,
      );
      expect(Object.values(s.anchors)).toEqual([
         { utt: 0, words: 4 },
         { utt: 0, words: 9 },
         { utt: 0, words: 15 },
         { utt: 0, words: 22 },
      ]);
      expect(order(s)).toEqual([
         "~No hey, could you",
         '[opened panel "P0"]',
         "~please um here at this",
         '[opened panel "P1"]',
         "~one just add Lorem Ipsum and",
         '[opened panel "P2"]',
         "~make this one with a blue background",
         '[opened panel "P3"]',
         "~please",
      ]);
      // The final keeps the places; an anchor past its words goes to its end.
      const f = voiceReducer(s, final(0, "No hey, could you please um here at this one."));
      expect(order(f)).toEqual([
         "No hey, could you",
         '[opened panel "P0"]',
         "please um here at this",
         '[opened panel "P1"]',
         "one.",
         '[opened panel "P2"]',
         '[opened panel "P3"]',
      ]);
   });

   it("an action before the utterance started, or after its speech ended, goes between utterances", () => {
      const s = run(
         [
            vad(500),
            partial(0, "Make this"),
            { type: "actions", actions: [action(200, "Early")] },
            { type: "live", live: { type: "Vad", speaking: false, t_ms: 1400 } },
            { type: "actions", actions: [action(200, "Early"), action(1500, "Late")] },
            final(0, "Make this bigger."),
         ],
         recording,
      );
      expect(Object.values(s.anchors)).toEqual([null, null]);
      expect(order(s)).toEqual([
         '[opened panel "Early"]',
         "Make this bigger.",
         '[opened panel "Late"]',
      ]);
   });

   it("actions and the context reach the model only while recording", () => {
      const s = run(
         [
            { type: "actions", actions: [action(10, "Files")] },
            { type: "chunk", rms: 0.05, ms: 100, context: "Files panel" },
         ],
         recording,
      );
      expect(s.context).toBe("Files panel");
      expect(s.actions).toHaveLength(1);
      expect(voiceReducer(initialVoice, { type: "actions", actions: [action(1, "X")] })).toBe(
         initialVoice,
      );
   });
});

describe("silence detection", () => {
   it("shows the hint after 1.5 s of quiet chunks, keeps recording, and clears on sound", () => {
      const quiet = Array.from({ length: SILENCE_HINT_MS / 100 - 1 }, () => chunk(0.001));
      const almost = run(quiet, recording);
      expect(almost.silent).toBe(false);
      const silent = voiceReducer(almost, chunk(0));
      expect(silent).toMatchObject({ silent: true, phase: "recording", audioMs: 1500 });
      const loud = voiceReducer(silent, chunk(0.05));
      expect(loud).toMatchObject({ silent: false, quietMs: 0, level: 0.05 });
   });

   it("no hint while speech is heard, even at a very low level", () => {
      const quiet = (n: number) => Array.from({ length: n }, () => chunk(0));
      const vad = (speaking: boolean, t_ms: number): VoiceEvent => ({
         type: "live",
         live: { type: "Vad", speaking, t_ms },
      });
      // Speaking: quiet chunks do not count.
      const speaking = run([vad(true, 0), ...quiet(30)], recording);
      expect(speaking).toMatchObject({ silent: false, quietMs: 0 });
      // Speech ended: the quiet time counts again from there.
      const ended = run([vad(false, 3000), ...quiet(10)], speaking);
      expect(ended).toMatchObject({ silent: false, quietMs: 1000 });
      // Live text resets it (words were heard).
      const words = voiceReducer(ended, {
         type: "live",
         live: { type: "Partial", utt: 0, text: "Make" },
      });
      expect(words).toMatchObject({ silent: false, quietMs: 0 });
      // Without speech for the hint time: the hint.
      expect(run(quiet(15), words).silent).toBe(true);
      // A speech start takes it away at once.
      expect(voiceReducer(run(quiet(15), words), vad(true, 6000)).silent).toBe(false);
   });

   it("waits for the mic: zeros first (a headset switching), then live on the first sound", () => {
      const zeros = Array.from({ length: 20 }, () => chunk(0));
      const switching = run(zeros, recording);
      // 2 s of exact zeros: still starting, no "no sound" hint.
      expect(switching).toMatchObject({ micLive: false, silent: false, quietMs: 0, audioMs: 2000 });
      const live = voiceReducer(switching, chunk(0.0005));
      expect(live).toMatchObject({ micLive: true, silent: false, quietMs: 100 });
      // Speech heard counts as live too.
      expect(
         voiceReducer(switching, {
            type: "live",
            live: { type: "Vad", speaking: true, t_ms: 2000 },
         }),
      ).toMatchObject({ micLive: true });
   });

   it("a mic that stays at zero is live after MIC_WAIT_MS, with the hint", () => {
      const zeros = (n: number) => Array.from({ length: n }, () => chunk(0));
      expect(run(zeros(MIC_WAIT_MS / 100 - 1), recording).micLive).toBe(false);
      expect(run(zeros(MIC_WAIT_MS / 100), recording)).toMatchObject({
         micLive: true,
         silent: true,
         quietMs: MIC_WAIT_MS,
      });
   });

   it("one loud chunk resets the quiet time", () => {
      const s = run([chunk(0), chunk(0), chunk(0.01), chunk(0)], recording);
      expect(s.quietMs).toBe(100);
   });
});

describe("helpers", () => {
   it("counts words and formats durations", () => {
      expect(wordCount("  Make this   bigger. ")).toBe(3);
      expect(wordCount("")).toBe(0);
      expect(formatVoiceDuration(4400)).toBe("0:04");
      expect(formatVoiceDuration(75_000)).toBe("1:15");
   });
});
