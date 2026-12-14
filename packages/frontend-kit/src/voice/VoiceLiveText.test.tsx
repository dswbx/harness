import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";
import { shortActionText } from "./ActionChip";
import { initialVoice, type VoiceModel } from "./model";
import { VoiceLiveContext, VoiceLiveText } from "./VoiceLiveText";

afterEach(cleanup);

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
      // A space before the chip, its margin after it.
      expect(text.textContent).toBe("Make this bigger. selected messageMove it");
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
      // Recording, but the mic gives only zeros so far (a headset switching).
      live({ ...initialVoice, phase: "recording" });
      expect(screen.getByText("Starting the mic…")).toBeTruthy();
      cleanup();
      live({ ...initialVoice, phase: "recording", micLive: true });
      expect(screen.getByText("Listening… talk now.")).toBeTruthy();
      cleanup();
      live({ ...initialVoice, phase: "recording" }, { space: false, underline: true });
      expect(screen.queryByText("Listening… talk now.")).toBeNull();
      cleanup();
      const { container } = live(null);
      expect(container.querySelector("p")?.textContent).toBe("");
   });
});
