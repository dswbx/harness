import { describeVoiceAction } from "@harness/api";
import type { ActionInput, ActionSource } from "@harness/frontend-kit/voice";
import { renderHook } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { defaultLayout, hide, type Layout, show } from "./model";
import { useVoiceSources } from "./voice";

// A chat recording that always runs: actions go to `got`, and "stop" stops the action sources.
const got: ActionInput[] = [];
const sources: ActionSource[] = [];
vi.mock("../../lib/voice", () => ({
   recordChat: (a: ActionInput) => got.push(a),
   messageSource: () => () => {},
}));
vi.mock("@harness/frontend-kit/voice", async (orig) => ({
   ...(await orig<object>()),
   recordingActions: () => true,
   useActionSource: (_s: string, src: ActionSource) => sources.push(src),
   useHotwords: () => {},
}));

afterEach(() => {
   vi.useRealTimers();
   got.length = 0;
   sources.length = 0;
});

const base: Layout = {
   ...defaultLayout(),
   zones: {
      leftTop: ["changes"],
      leftBottom: ["artifacts"],
      bottomLeft: ["terminal"],
      bottomRight: [],
      rightBottom: ["files"],
      rightTop: ["tasks"],
   },
};
const PANELS = [
   { id: "changes", label: "Changes" },
   { id: "files", label: "Files" },
   { id: "tasks", label: "Tasks" },
];

/** Layout changes while a chat recording runs: the described actions it got. */
function record(steps: { lay: Layout; wait: number }[]) {
   vi.useFakeTimers();
   const first = show(base, "files");
   const hook = renderHook(({ lay }) => useVoiceSources(lay, PANELS), {
      initialProps: { lay: first },
   });
   for (const s of steps) {
      vi.advanceTimersByTime(s.wait);
      hook.rerender({ lay: s.lay });
   }
   for (const src of sources) src(() => {})();
   return got.map((a) => describeVoiceAction({ t_ms: 0, ...a }));
}

describe("useVoiceSources", () => {
   it("a close and an open in two changes within 100 ms are one switch", () => {
      const closed = hide(show(base, "files"), "files");
      expect(
         record([
            { lay: closed, wait: 0 },
            { lay: show(closed, "changes"), wait: 40 },
         ]),
      ).toEqual(['switched panel "Files" → "Changes"']);
   });

   it("further apart they stay two; a held one still goes in when the recording stops", () => {
      const closed = hide(show(base, "files"), "files");
      expect(
         record([
            { lay: closed, wait: 0 },
            { lay: show(closed, "changes"), wait: 300 },
         ]),
      ).toEqual(['closed panel "Files"', 'opened panel "Changes"']);
   });
});
