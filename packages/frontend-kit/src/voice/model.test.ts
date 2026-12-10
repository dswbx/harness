import { describe, expect, it } from "vitest";
import {
   formatVoiceDuration,
   initialVoice,
   liveText,
   SILENCE_HINT_MS,
   type VoiceEvent,
   type VoiceModel,
   voiceReducer,
   wordCount,
} from "./model";

const run = (events: VoiceEvent[], from: VoiceModel = initialVoice) =>
   events.reduce(voiceReducer, from);
const recording = run([{ type: "start" }, { type: "started", recordingId: "rec_1" }]);
const chunk = (rms: number): VoiceEvent => ({ type: "chunk", rms, ms: 100 });

describe("voiceReducer", () => {
   it("goes idle → starting → recording → stopping → done", () => {
      const s1 = run([{ type: "start" }]);
      expect(s1.phase).toBe("starting");
      expect(recording).toMatchObject({ phase: "recording", recordingId: "rec_1" });
      const s3 = voiceReducer(recording, { type: "stop" });
      expect(s3.phase).toBe("stopping");
      const result = { recordingId: "rec_1", text: "Hi.", durationMs: 1200 };
      expect(voiceReducer(s3, { type: "stopped", result })).toMatchObject({
         phase: "done",
         result,
      });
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
               live: { type: "Final", utt: 0, text: "Make this bigger.", lang: "eng" },
            },
            { type: "live", live: { type: "Partial", utt: 0, text: "Make th" } },
            { type: "live", live: { type: "Partial", utt: 1, text: "Move it" } },
         ],
         recording,
      );
      expect(liveText(s)).toEqual({ final: "Make this bigger.", partial: "Move it" });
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
