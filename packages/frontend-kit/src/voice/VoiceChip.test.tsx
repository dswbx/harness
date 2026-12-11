import { TooltipProvider } from "@harness/ui";
import { cleanup, fireEvent, render as rtlRender, screen } from "@testing-library/react";
import type { ReactElement } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { VoiceChipItem } from "./chips";
import { initialVoice, type VoiceModel } from "./model";
import { shortActionText, VoiceChip, VoiceStrip, voiceChipLabel } from "./VoiceChip";
import { VoiceLiveText } from "./VoiceLiveText";

afterEach(cleanup);

/** The strip has tooltips: render inside the provider the app has. */
const render = (ui: ReactElement) => rtlRender(<TooltipProvider>{ui}</TooltipProvider>);

const item: VoiceChipItem = {
   recordingId: "rec_1",
   durationMs: 10_000,
   words: 12,
   actions: 3,
   timeline: '[00:00.4] "Make this bigger."\n[00:01.8] → opened panel "Files"',
};

const strip: VoiceChipItem = {
   recordingId: "rec_1",
   durationMs: 10_000,
   words: 6,
   actions: 2,
   items: [
      { t_ms: 400, kind: "speech", text: "Make this" },
      {
         t_ms: 900,
         kind: "action",
         text: 'selected rect "Login" (#r1)',
         action_kind: "el.select",
         action: 0,
      },
      { t_ms: 1200, kind: "speech", text: "bigger." },
      {
         t_ms: 1800,
         kind: "action",
         text: 'switched panel "Files" → "Side chats"',
         action_kind: "panel.switch",
         action: 1,
      },
   ],
};

describe("voiceChipLabel", () => {
   it("counts words and actions", () => {
      expect(voiceChipLabel(item)).toBe("Voice 0:10 · 12 words · 3 actions");
      expect(voiceChipLabel({ ...item, words: 1, actions: 1 })).toBe(
         "Voice 0:10 · 1 word · 1 action",
      );
      expect(voiceChipLabel({ recordingId: "r", durationMs: 4000, words: 2 })).toBe(
         "Voice 0:04 · 2 words",
      );
   });

   it("with a timeline: its words, and the actions sent", () => {
      expect(voiceChipLabel(strip, true)).toBe("Voice 0:10 · 3 words · 2 of 2 actions sent");
      expect(voiceChipLabel({ ...strip, excluded: [1] })).toBe(
         "Voice 0:10 · 3 words · 1 of 2 actions",
      );
      expect(voiceChipLabel(strip)).toBe("Voice 0:10 · 3 words · 2 actions");
   });
});

describe("shortActionText", () => {
   it("keeps what was done and to what kind of thing; panels keep their names", () => {
      expect(shortActionText('selected rect "banana"', "el.select")).toBe("selected rect");
      expect(shortActionText('moved rect "banana" (+40, -12)', "el.move")).toBe("moved rect");
      expect(shortActionText('hover note "API notes"', "el.hover")).toBe("hover note");
      expect(
         shortActionText('selected text "retry" in message "How does…"', "message.select"),
      ).toBe("selected text");
      expect(shortActionText('switched panel "Files" → "Side chats"', "panel.switch")).toBe(
         'switched panel "Files" → "Side chats"',
      );
      expect(shortActionText("pinned the note", "canvas.pin")).toBe("pinned the note");
   });
});

describe("VoiceStrip", () => {
   it("shows the timeline in order; unticking an action and Discard call back", () => {
      const onToggle = vi.fn();
      const onDiscard = vi.fn();
      render(<VoiceStrip item={strip} sessionId="s1" onToggle={onToggle} onDiscard={onDiscard} />);
      const group = screen.getByRole("group", { name: "Voice recording" });
      expect(group.textContent).toContain("Voice 0:10 · 3 words · 2 of 2 actions sent");
      expect(screen.getByLabelText("Voice timeline").textContent).toBe(
         '“Make this”selected rect“bigger.”switched panel "Files" → "Side chats"',
      );
      const boxes = screen.getAllByRole("checkbox");
      expect(boxes.map((b) => b.getAttribute("aria-checked"))).toEqual(["true", "true"]);
      fireEvent.click(screen.getByRole("checkbox", { name: /Side chats/ }));
      expect(onToggle).toHaveBeenCalledWith(1);
      fireEvent.click(screen.getByRole("button", { name: /^Discard$/ }));
      expect(onDiscard).toHaveBeenCalledOnce();
      expect(screen.getByRole("button", { name: "More voice actions" })).toBeTruthy();
   });

   it("an unticked action shows unticked", () => {
      render(
         <VoiceStrip
            item={{ ...strip, excluded: [0] }}
            sessionId="s1"
            onToggle={() => {}}
            onDiscard={() => {}}
         />,
      );
      expect(screen.getByRole("checkbox", { name: /Login/ }).getAttribute("aria-checked")).toBe(
         "false",
      );
      expect(screen.getByRole("group").textContent).toContain("1 of 2 actions sent");
   });
});

describe("VoiceChip", () => {
   it("a click opens the strip; X discards", () => {
      const onOpen = vi.fn();
      const onDiscard = vi.fn();
      render(<VoiceChip item={item} onOpen={onOpen} onDiscard={onDiscard} />);
      fireEvent.click(screen.getByRole("button", { name: /Voice 0:10 · 12 words · 3 actions/ }));
      expect(onOpen).toHaveBeenCalledOnce();
      fireEvent.click(screen.getByRole("button", { name: "Discard voice recording" }));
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
