import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { initialVoice, type VoiceModel } from "./model";
import { VoiceChip, voiceChipLabel } from "./VoiceChip";
import { VoiceLiveText } from "./VoiceLiveText";

afterEach(cleanup);

const item = {
   recordingId: "rec_1",
   durationMs: 10_000,
   words: 12,
   actions: 3,
   timeline: '[00:00.4] "Make this bigger."\n[00:01.8] → opened panel "Files"',
};

describe("VoiceChip", () => {
   it("counts words and actions", () => {
      expect(voiceChipLabel(item)).toBe("Voice 0:10 · 12 words · 3 actions");
      expect(voiceChipLabel({ ...item, words: 1, actions: 1 })).toBe(
         "Voice 0:10 · 1 word · 1 action",
      );
      expect(voiceChipLabel({ recordingId: "r", durationMs: 4000, words: 2 })).toBe(
         "Voice 0:04 · 2 words",
      );
   });

   it("a click shows the timeline the Agent gets, with copy and discard", () => {
      const onDiscard = vi.fn();
      render(<VoiceChip item={item} sessionId="s1" onDiscard={onDiscard} />);
      fireEvent.click(screen.getByRole("button", { name: /Voice 0:10 · 12 words · 3 actions/ }));
      const dialog = screen.getByRole("dialog", { name: "Voice timeline" });
      expect(dialog.textContent).toContain('[00:00.4] "Make this bigger."');
      expect(dialog.textContent).toContain('[00:01.8] → opened panel "Files"');
      // One line per timeline row (breaks), not one run of text.
      expect(dialog.querySelectorAll("br").length).toBe(1);
      expect(screen.getByRole("button", { name: /Copy debug reference/ })).toBeTruthy();
      fireEvent.click(screen.getByRole("button", { name: /^Discard$/ }));
      expect(onDiscard).toHaveBeenCalledOnce();
   });
});

describe("VoiceLiveText", () => {
   it("shows words and action markers in order of time, and the active context", () => {
      const model: VoiceModel = {
         ...initialVoice,
         phase: "recording",
         finals: { 0: "Make this bigger." },
         partials: { 1: "Move it" },
         uttStart: { 0: 400, 1: 2200 },
         actions: [
            {
               t_ms: 1800,
               kind: "message.select",
               target: { id: "m1", label: "How does it work", type: "agent message" },
            },
         ],
         context: "Files panel",
      };
      render(<VoiceLiveText model={model} />);
      const live = screen.getByLabelText("Live text");
      expect(live.querySelector("p")?.textContent).toBe(
         'Make this bigger. selected message "How does it work" Move it ',
      );
      expect(screen.getByLabelText("Active: Files panel")).toBeTruthy();
   });
});
