import { HarnessClient } from "@harness/api";
import { MockTransport } from "@harness/api/mock";
import { TooltipProvider } from "@harness/ui";
import { createHeadlessEditor } from "@lexical/headless";
import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { $createParagraphNode, $createTextNode, $getRoot } from "lexical";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { initialState } from "../state/draft";
import { recordAction, registerActionSource } from "../voice/actions";
import { resetVoiceAvailability, setVoiceHost } from "../voice/availability";
import { type CaptureChunk, CaptureError } from "../voice/capture";
import { getVoiceChips, setVoiceChips } from "../voice/chips";
import type { VoiceCapture } from "../voice/useVoice";
import { getDraft, setDraft } from "./drafts";
import { PromptBox } from "./PromptBox";
import { PROMPT_NODES, type PromptSnapshot, snapshot } from "./promptMarkdown";
import { MIC_SETTINGS_URL } from "./usePromptVoice";

beforeEach(() => {
   const m = new Map<string, string>();
   vi.stubGlobal("localStorage", {
      getItem: (k: string) => m.get(k) ?? null,
      setItem: (k: string, v: string) => void m.set(k, v),
      removeItem: (k: string) => void m.delete(k),
   });
});

afterEach(() => {
   cleanup();
   resetVoiceAvailability();
   setVoiceChips("mock-1", []);
   setDraft("mock-1", null);
   vi.restoreAllMocks();
   vi.unstubAllGlobals();
});

/** A mic that starts at once; `chunk` sends 100 ms of audio at a level (the mock core plays its script anyway). */
function fakeMic() {
   let push: (c: CaptureChunk) => void = () => {};
   let n = 0;
   const cap: VoiceCapture = {
      device: null,
      clock: { toVoiceClock: () => ({ method: "perf-fallback" }) },
      start: async (onChunk) => {
         push = onChunk;
      },
      audioMs: (p = 0) => p,
      flush: async () => {},
      stop: async () => {},
   };
   const chunk = (rms = 0.05) =>
      act(() => {
         push({ firstSample: n * 1600, pcm: new Uint8Array(), rms, samples: 1600 });
         n++;
      });
   return { capture: async () => cap, chunk };
}

/** The editor holds `text` before the recording (a stored draft, loaded on mount). */
function draftOf(text: string): PromptSnapshot {
   const ed = createHeadlessEditor({ nodes: PROMPT_NODES });
   ed.update(() => void $getRoot().append($createParagraphNode().append($createTextNode(text))), {
      discrete: true,
   });
   return snapshot(ed);
}

function setup({
   voice = { enabled: true },
   capture = fakeMic().capture,
   draft,
}: {
   voice?: Record<string, unknown> | null;
   capture?: () => Promise<VoiceCapture>;
   draft?: string;
} = {}) {
   const mock = new MockTransport([], []);
   if (voice) mock.appSettings.voice = voice;
   const client = new HarnessClient(mock);
   const api = client.sessionApi("mock-1");
   setVoiceHost(client);
   if (draft) setDraft("mock-1", draftOf(draft));
   render(
      <TooltipProvider>
         <PromptBox
            api={api}
            state={initialState()}
            agentSwitch={{ agents: [{ id: "a", name: "Alpha" }], current: "a", onPick: () => {} }}
            voice={{ surface: "chat", main: true, capture }}
         />
      </TooltipProvider>,
   );
   return { mock, api };
}

const editor = () => screen.getByRole("textbox", { name: "Message" });
const editorText = () => editor().textContent;
const editable = () => editor().getAttribute("contenteditable") === "true";
const status = () => screen.getByRole("status", { name: "Voice input" });
const CHIP = /^Voice 0:0\d · 3 words · 0 actions: show timeline$/;

/** Records until the mock has said its first words, then stops. */
async function speak() {
   fireEvent.click(await screen.findByRole("button", { name: "Talk" }));
   await within(editor()).findByText(/^Make/, {}, { timeout: 3000 });
   fireEvent.click(screen.getByRole("button", { name: "Stop recording" }));
   await screen.findByRole("button", { name: CHIP });
}

describe("PromptBox voice input", () => {
   it("no mic while voice input is off", async () => {
      setup({ voice: null });
      await screen.findByRole("button", { name: "Attach files or images" });
      await act(async () => {});
      expect(screen.queryByRole("button", { name: "Talk" })).toBeNull();
   });

   it("a disabled mic while it downloads", async () => {
      const { mock } = setup();
      mock.voiceSince = Date.now();
      setVoiceHost(null);
      setVoiceHost(new HarnessClient(mock));
      expect(
         (await screen.findByRole("button", { name: "Voice input" })).hasAttribute("disabled"),
      ).toBe(true);
   });

   it("while recording the editor is read-only and shows the live words; at stop the text stays there", async () => {
      const { api } = setup();
      const prompt = vi.spyOn(api, "prompt").mockResolvedValue();
      fireEvent.click(await screen.findByRole("button", { name: "Talk" }));
      expect(editable()).toBe(false);
      await within(editor()).findByText("Listening… talk now.");
      await within(editor()).findByText(/^Make/, {}, { timeout: 3000 });
      expect(screen.queryByText("Listening… talk now.")).toBeNull();
      // No live area above the editor and no send while it records.
      expect(screen.getByRole("button", { name: "Send" }).hasAttribute("disabled")).toBe(true);
      fireEvent.click(screen.getByRole("button", { name: "Stop recording" }));
      await screen.findByRole("button", { name: CHIP });
      expect(editable()).toBe(true);
      expect(editorText()).toBe("Make this bigger.");
      expect(within(editor()).queryByLabelText("Live text")).toBeNull();
      // No strip above the editor: the timeline is in the chip's popover.
      expect(screen.queryByRole("group", { name: "Voice recording" })).toBeNull();
      expect(getVoiceChips("mock-1")[0]?.recordingId).toBe("rec_mock1");
      fireEvent.click(screen.getByRole("button", { name: "Send" }));
      await waitFor(() =>
         expect(prompt).toHaveBeenCalledWith("Make this bigger.", [], null, [], ["rec_mock1"]),
      );
      expect(screen.queryByRole("button", { name: CHIP })).toBeNull();
   });

   it("text typed before stays; the words go after it, underlined until the stop", async () => {
      setup({ draft: "Fix the login page:" });
      await waitFor(() => expect(editorText()).toBe("Fix the login page:"));
      fireEvent.click(await screen.findByRole("button", { name: "Talk" }));
      // No placeholder after text.
      expect(screen.queryByText("Starting the mic…")).toBeNull();
      const live = await within(editor()).findByLabelText("Live text", {}, { timeout: 3000 });
      expect(editorText()).toMatch(/^Fix the login page: Make/);
      expect(live.className).toContain("border-dashed");
      // The live text is never stored with the draft.
      expect(JSON.stringify(getDraft("mock-1"))).toContain("Fix the login page:");
      expect(JSON.stringify(getDraft("mock-1"))).not.toContain("voice-live");
      fireEvent.click(screen.getByRole("button", { name: "Stop recording" }));
      await screen.findByRole("button", { name: CHIP });
      expect(editorText()).toBe("Fix the login page: Make this bigger.");
      // One undo step takes the spoken text out again.
      fireEvent.keyDown(editor(), { key: "z", code: "KeyZ", ctrlKey: true });
      await waitFor(() => expect(editorText()).toBe("Fix the login page:"));
   });

   it("footer status: starting, time and active context, no-sound hint, finishing; pickers come back", async () => {
      const mic = fakeMic();
      let open: () => void = () => {};
      const capture = () =>
         new Promise<VoiceCapture>((resolve) => {
            open = () => void mic.capture().then(resolve);
         });
      const { api } = setup({ capture });
      const off = registerActionSource(
         "chat",
         () => () => {},
         () => 'Selected rect "Login"',
      );
      const box = () => editor().closest(".rounded-2xl");
      try {
         expect(await screen.findByRole("button", { name: "Agent: Alpha" })).toBeTruthy();
         fireEvent.click(await screen.findByRole("button", { name: "Talk" }));
         expect(within(editor()).getByText("Starting the mic…")).toBeTruthy();
         expect(status().textContent).toBe("Esc cancels");
         expect(screen.queryByRole("button", { name: "Agent: Alpha" })).toBeNull();
         expect(box()?.className).not.toContain("border-destructive/45");
         await act(async () => open());
         await screen.findByRole("button", { name: "Stop recording" });
         expect(box()?.className).toContain("border-destructive/45");
         for (let i = 0; i < 70; i++) mic.chunk();
         expect(status().textContent).toBe('0:07·Selected rect "Login"');
         // 1.5 s without sound: the hint takes the place; sound brings the time back.
         for (let i = 0; i < 16; i++) mic.chunk(0);
         expect(status().textContent).toBe("No sound from the mic. Check System Settings › Sound.");
         mic.chunk();
         expect(status().textContent).toContain("0:09");
         let stopped: () => void = () => {};
         const real = api.voiceStop.bind(api);
         vi.spyOn(api, "voiceStop").mockImplementation(
            (...args) =>
               new Promise((resolve) => {
                  stopped = () => resolve(real(...args));
               }),
         );
         fireEvent.click(screen.getByRole("button", { name: "Stop recording" }));
         await waitFor(() => expect(status().textContent).toBe("Finishing…"));
         expect(box()?.className).not.toContain("border-destructive/45");
         await act(async () => stopped());
         await waitFor(() =>
            expect(screen.queryByRole("status", { name: "Voice input" })).toBeNull(),
         );
         expect(screen.getByRole("button", { name: "Agent: Alpha" })).toBeTruthy();
      } finally {
         off();
      }
   });

   it("the chip next to the mic shows the timeline in a popover; Discard there discards, the text stays", async () => {
      const { api } = setup();
      const discard = vi.spyOn(api, "voiceDiscard");
      await speak();
      const chip = screen.getByRole("button", { name: CHIP });
      expect(chip.textContent).toMatch(/^0:0\d · 3 words$/);
      fireEvent.click(chip);
      const group = await screen.findByRole("group", { name: "Voice recording" });
      expect(group.textContent).toMatch(/Voice 0:0\d · 3 words · 0 actions/);
      expect(within(group).getByLabelText("Voice timeline").textContent).toBe(
         "“Make this bigger.”",
      );
      fireEvent.click(within(group).getByRole("button", { name: /Discard$/ }));
      await waitFor(() => expect(discard).toHaveBeenCalledWith("rec_mock1"));
      expect(screen.queryByRole("button", { name: CHIP })).toBeNull();
      expect(editorText()).toBe("Make this bigger.");
   });

   it("X on the chip discards the recording", async () => {
      const { api } = setup();
      const discard = vi.spyOn(api, "voiceDiscard");
      await speak();
      fireEvent.click(screen.getByRole("button", { name: "Discard voice recording" }));
      await waitFor(() => expect(discard).toHaveBeenCalledWith("rec_mock1"));
      expect(getVoiceChips("mock-1")).toEqual([]);
   });

   it("Escape cancels: the box is as before, editable; the footer says so for a moment", async () => {
      const { api } = setup({ draft: "Fix the login page:" });
      const cancel = vi.spyOn(api, "voiceCancel");
      await waitFor(() => expect(editorText()).toBe("Fix the login page:"));
      fireEvent.click(await screen.findByRole("button", { name: "Talk" }));
      await within(editor()).findByText(/^Make/, {}, { timeout: 3000 });
      fireEvent.keyDown(window, { key: "Escape" });
      await waitFor(() => expect(cancel).toHaveBeenCalledWith("rec_mock1"));
      expect(await screen.findByRole("button", { name: "Talk" })).toBeTruthy();
      expect(editorText()).toBe("Fix the login page:");
      expect(editable()).toBe(true);
      expect(getVoiceChips("mock-1")).toEqual([]);
      expect(status().textContent).toBe("Recording cancelled");
      await waitFor(
         () => expect(screen.queryByRole("status", { name: "Voice input" })).toBeNull(),
         { timeout: 3000 },
      );
   });

   it("no mic access: the error line says so, where to allow it, and opens that page; the editor stays editable", async () => {
      setup({
         capture: async () => {
            throw new CaptureError("permission", "not allowed");
         },
      });
      fireEvent.click(await screen.findByRole("button", { name: "Talk" }));
      const open = vi.spyOn(window, "open").mockReturnValue(null);
      const alert = await screen.findByRole("alert");
      expect(alert.textContent).toBe(
         "Harness has no mic access. Allow it in System Settings › Privacy & Security › Microphone.Open System Settings",
      );
      fireEvent.click(within(alert).getByRole("button", { name: "Open System Settings" }));
      expect(open).toHaveBeenCalledWith(MIC_SETTINGS_URL, "_blank", "noopener,noreferrer");
      expect(editable()).toBe(true);
      expect(screen.queryByRole("status", { name: "Voice input" })).toBeNull();
   });

   it("the hold key records while held", async () => {
      const { api } = setup({ voice: { enabled: true, hold_key: "F5" } });
      const stop = vi.spyOn(api, "voiceStop");
      await screen.findByRole("button", { name: "Talk" });
      fireEvent.keyDown(window, { code: "F5" });
      await within(editor()).findByText(/^Make/, {}, { timeout: 3000 });
      fireEvent.keyUp(window, { code: "F5" });
      await waitFor(() => expect(stop).toHaveBeenCalledOnce());
      await screen.findByRole("button", { name: CHIP });
   });

   it("an action while recording shows as a chip between the words, then in the timeline; the message goes with it", async () => {
      const { api } = setup();
      const stop = vi.spyOn(api, "voiceStop");
      const prompt = vi.spyOn(api, "prompt").mockResolvedValue();
      fireEvent.click(await screen.findByRole("button", { name: "Talk" }));
      await within(editor()).findByText(/^Make/, {}, { timeout: 3000 });
      act(() =>
         recordAction("chat", { kind: "panel.open", target: { id: "files", label: "Files" } }),
      );
      expect(
         (await within(editor()).findByText('opened panel "Files"'))
            .closest("[title]")
            ?.getAttribute("title"),
      ).toBe('opened panel "Files"');
      fireEvent.click(screen.getByRole("button", { name: "Stop recording" }));
      const chip = await screen.findByRole("button", {
         name: /^Voice 0:0\d · 3 words · 1 action: show timeline$/,
      });
      expect(chip.textContent).toMatch(/^0:0\d · 1 action$/);
      // The action leaves the text: only the words go in.
      expect(editorText()).toBe("Make this bigger.");
      expect(stop.mock.calls[0]?.[1]?.map((a) => a.kind)).toEqual(["panel.open"]);
      fireEvent.click(chip);
      // In order: the words, then the action as a chip.
      expect((await screen.findByLabelText("Voice timeline")).textContent).toBe(
         '“Make this bigger.”opened panel "Files"',
      );
      fireEvent.click(screen.getByRole("button", { name: "Send" }));
      await waitFor(() =>
         expect(prompt).toHaveBeenCalledWith("Make this bigger.", [], null, [], ["rec_mock1"]),
      );
   });
});
