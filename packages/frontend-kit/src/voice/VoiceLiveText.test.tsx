import { TooltipProvider } from "@harness/ui";
import { cleanup, fireEvent, render as rtlRender, screen } from "@testing-library/react";
import type { ReactElement } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { VoiceChipItem } from "./chips";
import { initialVoice, type VoiceModel } from "./model";
import {
   shortActionText,
   VoiceChip,
   VoiceTimeline,
   voiceChipLabel,
   voiceChipShort,
} from "./VoiceChip";
import { VoiceLiveContext, VoiceLiveText } from "./VoiceLiveText";

afterEach(cleanup);

/** The chips have tooltips: render inside the provider the app has. */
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

   it("with a timeline: its words and actions", () => {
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

describe("voiceChipShort", () => {
   it("length and actions; words when there are no actions", () => {
      expect(voiceChipShort(strip)).toBe("0:10 · 2 actions");
      expect(voiceChipShort({ recordingId: "r", durationMs: 4000, words: 2 })).toBe(
         "0:04 · 2 words",
      );
      expect(voiceChipShort({ ...item, actions: 1 })).toBe("0:10 · 1 action");
   });
});

describe("VoiceTimeline", () => {
   it("shows the timeline in order, actions without checkboxes or a menu; Discard calls back", () => {
      const onDiscard = vi.fn();
      render(<VoiceTimeline item={strip} onDiscard={onDiscard} />);
      const group = screen.getByRole("group", { name: "Voice recording" });
      expect(group.textContent).toContain("Voice 0:10 · 3 words · 2 actions");
      expect(screen.getByLabelText("Voice timeline").textContent).toBe(
         '“Make this”selected rect“bigger.”switched panel "Files" → "Side chats"',
      );
      expect(screen.queryAllByRole("checkbox")).toEqual([]);
      fireEvent.click(screen.getByRole("button", { name: /^Discard$/ }));
      expect(onDiscard).toHaveBeenCalledOnce();
   });
});

describe("VoiceChip", () => {
   it("short text; a click shows the timeline; X discards", async () => {
      const onDiscard = vi.fn();
      render(<VoiceChip item={strip} onDiscard={onDiscard} />);
      const chip = screen.getByRole("button", {
         name: "Voice 0:10 · 3 words · 2 actions: show timeline",
      });
      expect(chip.textContent).toBe("0:10 · 2 actions");
      expect(screen.queryByRole("group", { name: "Voice recording" })).toBeNull();
      fireEvent.click(chip);
      expect(await screen.findByRole("group", { name: "Voice recording" })).toBeTruthy();
      fireEvent.click(screen.getByRole("button", { name: "Discard voice recording" }));
      expect(onDiscard).toHaveBeenCalledOnce();
   });
});

describe("VoiceLiveText", () => {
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
   };
   const live = (m: VoiceModel | null, props = { space: false, underline: false }) =>
      render(
         <VoiceLiveContext value={m}>
            <p>
               <VoiceLiveText {...props} />
            </p>
         </VoiceLiveContext>,
      );

   it("words and short action chips in order of time; words still changing dimmed; full action text on hover", () => {
      live(model);
      const text = screen.getByLabelText("Live text");
      expect(text.textContent).toBe("Make this bigger. selected message Move it");
      expect(screen.getByText("Move it").className).toContain("text-muted-foreground");
      expect(screen.getByText("Make this bigger.").className ?? "").not.toContain("muted");
      expect(screen.getByTitle('selected message "How does it work"')).toBeTruthy();
   });

   it("a space before it when it would touch a word; the dashed underline after text", () => {
      live(model, { space: true, underline: true });
      const text = screen.getByLabelText("Live text");
      expect(text.textContent?.startsWith(" Make")).toBe(true);
      expect(text.className).toContain("border-dashed");
   });

   it("no words yet: the placeholder, only in an empty editor; nothing without a recording", () => {
      live({ ...initialVoice, phase: "starting" });
      expect(screen.getByText("Starting the mic…")).toBeTruthy();
      cleanup();
      live({ ...initialVoice, phase: "recording" });
      expect(screen.getByText("Listening… talk now.")).toBeTruthy();
      cleanup();
      live({ ...initialVoice, phase: "recording" }, { space: false, underline: true });
      expect(screen.queryByText("Listening… talk now.")).toBeNull();
      cleanup();
      const { container } = live(null);
      expect(container.querySelector("p")?.textContent).toBe("");
   });
});
