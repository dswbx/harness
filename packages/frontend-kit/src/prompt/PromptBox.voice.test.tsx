import { HarnessClient, type VoiceState } from "@harness/api";
import { MockTransport } from "@harness/api/mock";
import { TooltipProvider } from "@harness/ui";
import { createHeadlessEditor } from "@lexical/headless";
import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import {
   $createParagraphNode,
   $createTextNode,
   $getRoot,
   $getSelection,
   $selectAll,
   type LexicalEditor,
   type RangeSelection,
} from "lexical";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { initialState } from "../state/draft";
import { recordAction, registerActionSource } from "../voice/actions";
import { resetVoiceAvailability, setVoiceHost, type VoiceHost } from "../voice/availability";
import { type CaptureChunk, CaptureError } from "../voice/capture";
import { unavailable } from "../voice/MicButton";
import { getStoppedRecordings, setStoppedRecordings } from "../voice/stoppedRecordings";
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
   setStoppedRecordings("mock-1", []);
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
   /** Text, or an exact editor snapshot. */
   draft?: string | PromptSnapshot;
} = {}) {
   const mock = new MockTransport([], []);
   if (voice) mock.appSettings.voice = voice;
   const client = new HarnessClient(mock);
   const api = client.sessionApi("mock-1");
   setVoiceHost(client);
   if (draft) setDraft("mock-1", typeof draft === "string" ? draftOf(draft) : draft);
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
/** The action chips in the editor, by their full text (the hover). */
const chips = () => [...editor().querySelectorAll("[title]")].map((c) => c.getAttribute("title"));

/** Records until the mock has said its first words, then stops; waits for the text in the editor. */
async function speak() {
   fireEvent.click(await screen.findByRole("button", { name: "Talk" }));
   await within(editor()).findByText(/^Make/, {}, { timeout: 3000 });
   fireEvent.click(screen.getByRole("button", { name: "Stop recording" }));
   await waitFor(() => expect(getStoppedRecordings("mock-1")).toHaveLength(1));
   expect(editable()).toBe(true);
}

/** Changes the editor as the user would (happy-dom has no real typing). */
const edit = (f: () => void) =>
   act(() => {
      const ed = (editor() as unknown as { __lexicalEditor: LexicalEditor }).__lexicalEditor;
      ed.update(f, { discrete: true });
   });
/** Backspace at the end (removes a chip there; happy-dom cannot delete a character of text). */
const backspace = () =>
   edit(() => {
      $getRoot().selectEnd();
      ($getSelection() as RangeSelection).deleteCharacter(true);
   });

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

   it("voice on but not ready: a disabled mic that says why (starting, failed); voice off and not ready: none", async () => {
      const host = (state: VoiceState, enabled: boolean) => ({
         getVoiceStatus: async () => ({ state, installed: true, download_bytes: 0 }),
         getAppSetting: async () => ({ enabled }),
      });
      setup();
      const mic = () => screen.findByRole("button", { name: "Voice input" });
      for (const [state, why] of [
         [{ type: "Off" }, "Voice input is starting…"],
         [
            { type: "Failed", error: "no helper" },
            "Voice input failed: no helper. Settings › Voice can retry.",
         ],
      ] as const) {
         setVoiceHost(null);
         setVoiceHost(host(state, true) as unknown as VoiceHost);
         expect((await mic()).hasAttribute("disabled")).toBe(true);
         expect(unavailable(state)).toBe(why);
      }
      setVoiceHost(null);
      setVoiceHost(host({ type: "Unsupported" }, false) as unknown as VoiceHost);
      await act(async () => {});
      expect(screen.queryByRole("button", { name: "Voice input" })).toBeNull();
      expect(screen.queryByRole("button", { name: "Talk" })).toBeNull();
   });

   it("while recording the editor is read-only and shows the live words; at stop the text stays there", async () => {
      const { api } = setup();
      const prompt = vi.spyOn(api, "prompt").mockResolvedValue();
      fireEvent.click(await screen.findByRole("button", { name: "Talk" }));
      expect(editable()).toBe(false);
      await within(editor()).findByText("Listening… talk now.");
      await within(editor()).findByText(/^Make/, {}, { timeout: 3000 });
      expect(screen.queryByText("Listening… talk now.")).toBeNull();
      // No send while it records.
      expect(screen.getByRole("button", { name: "Send" }).hasAttribute("disabled")).toBe(true);
      fireEvent.click(screen.getByRole("button", { name: "Stop recording" }));
      await waitFor(() => expect(editable()).toBe(true));
      expect(editorText()).toBe("Make this bigger.");
      expect(within(editor()).queryByLabelText("Live text")).toBeNull();
      // The recording is in the text, nowhere else.
      expect(screen.queryByRole("group", { name: "Voice recording" })).toBeNull();
      expect(screen.queryByRole("button", { name: /show timeline/ })).toBeNull();
      expect(getStoppedRecordings("mock-1")).toEqual(["rec_mock1"]);
      fireEvent.click(screen.getByRole("button", { name: "Send" }));
      await waitFor(() =>
         expect(prompt).toHaveBeenCalledWith("Make this bigger.", [], null, [], ["rec_mock1"]),
      );
      expect(getStoppedRecordings("mock-1")).toEqual([]);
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
      await waitFor(() => expect(editorText()).toBe("Fix the login page: Make this bigger."));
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

   it("emptying the editor discards the recording; editing the text keeps it", async () => {
      const { api } = setup();
      const discard = vi.spyOn(api, "voiceDiscard");
      await speak();
      await edit(() => $getRoot().getAllTextNodes()[0]?.setTextContent("Make this").select());
      expect(editorText()).toBe("Make this");
      expect(getStoppedRecordings("mock-1")).toHaveLength(1);
      await edit(() => {
         $selectAll();
         ($getSelection() as RangeSelection).removeText();
      });
      await waitFor(() => expect(discard).toHaveBeenCalledWith("rec_mock1"));
      expect(editorText()).toBe("");
      expect(getStoppedRecordings("mock-1")).toEqual([]);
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
      expect(getStoppedRecordings("mock-1")).toEqual([]);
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
      await waitFor(() => expect(editorText()).toBe("Make this bigger."));
   });

   it("an action while recording shows as a chip between the words, and stays in the text after the stop; the message text has no chip text", async () => {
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
      await waitFor(() => expect(editable()).toBe(true));
      expect(stop.mock.calls[0]?.[1]?.map((a) => a.kind)).toEqual(["panel.open"]);
      // Where the timeline puts it: after the words.
      expect(editorText()).toBe('Make this bigger. opened panel "Files"');
      expect(chips()).toEqual(['opened panel "Files"']);
      expect(screen.queryByRole("button", { name: /show timeline/ })).toBeNull();
      fireEvent.click(screen.getByRole("button", { name: "Send" }));
      await waitFor(() =>
         expect(prompt).toHaveBeenCalledWith("Make this bigger.", [], null, [], ["rec_mock1"]),
      );
   });

   it("at the stop the words and chips go in at the timeline's places; one undo takes all out; a draft keeps the chips", async () => {
      const { api } = setup({ draft: "Fix:" });
      await waitFor(() => expect(editorText()).toBe("Fix:"));
      const act = (t_ms: number, action: number, text: string) => ({
         t_ms,
         kind: "action" as const,
         text,
         action_kind: "el.select",
         action,
      });
      vi.spyOn(api, "voiceStop").mockImplementation(async (id) => ({
         recording_id: id,
         text: "No hey, could you please um here at this one just add Lorem Ipsum and make this one with a blue background please",
         items: [
            { t_ms: 500, kind: "speech", text: "No hey, could you" },
            act(3455, 0, 'selected text "Title"'),
            { t_ms: 3600, kind: "speech", text: "please here at this one" },
            act(6064, 1, 'selected rect "Card"'),
            { t_ms: 6200, kind: "speech", text: "just add Lorem Ipsum and" },
            act(9464, 2, 'selected rect "Box"'),
            { t_ms: 9600, kind: "speech", text: "make this one with a blue background please" },
            act(12534, 3, 'selected rect "Box"'),
         ],
      }));
      const prompt = vi.spyOn(api, "prompt").mockResolvedValue();
      await speak();
      const SAID =
         "No hey, could you selected textplease here at this one selected rectjust add Lorem Ipsum and selected rectmake this one with a blue background please selected rect";
      expect(editorText()).toBe(`Fix: ${SAID}`);
      expect(chips()).toEqual([
         'selected text "Title"',
         'selected rect "Card"',
         'selected rect "Box"',
         'selected rect "Box"',
      ]);
      // The draft keeps the chips (no ids), and loads with them.
      const draft = getDraft("mock-1");
      expect(JSON.stringify(draft)).toContain('"type":"voice-action"');
      expect(JSON.stringify(draft)).not.toContain("#");
      // The message text: words only, single spaces.
      fireEvent.click(screen.getByRole("button", { name: "Send" }));
      await waitFor(() =>
         expect(prompt).toHaveBeenCalledWith(
            "Fix: No hey, could you please here at this one just add Lorem Ipsum and make this one with a blue background please",
            [],
            null,
            [],
            ["rec_mock1"],
         ),
      );
      cleanup();
      setup({ draft: draft! });
      await waitFor(() => expect(editorText()).toBe(`Fix: ${SAID}`));
      expect(chips()).toHaveLength(4);
   });

   it("Backspace removes a chip like any token; the recording stays, with all its actions", async () => {
      const { api } = setup();
      vi.spyOn(api, "voiceStop").mockImplementation(async (id) => ({
         recording_id: id,
         text: "Make this bigger.",
         items: [
            { t_ms: 400, kind: "speech", text: "Make this bigger." },
            {
               t_ms: 900,
               kind: "action",
               text: 'selected rect "Card"',
               action_kind: "el.select",
               action: 0,
            },
         ],
      }));
      const prompt = vi.spyOn(api, "prompt").mockResolvedValue();
      await speak();
      expect(chips()).toEqual(['selected rect "Card"']);
      await backspace();
      expect(chips()).toEqual([]);
      expect(editorText()).toBe("Make this bigger. ");
      expect(getStoppedRecordings("mock-1")).toHaveLength(1);
      fireEvent.click(screen.getByRole("button", { name: "Send" }));
      await waitFor(() =>
         expect(prompt).toHaveBeenCalledWith("Make this bigger.", [], null, [], ["rec_mock1"]),
      );
   });

   it("one undo after the stop takes the words and the chips out", async () => {
      const { api } = setup({ draft: "Fix:" });
      await waitFor(() => expect(editorText()).toBe("Fix:"));
      vi.spyOn(api, "voiceStop").mockImplementation(async (id) => ({
         recording_id: id,
         text: "Make this bigger.",
         items: [
            { t_ms: 400, kind: "speech", text: "Make this" },
            {
               t_ms: 900,
               kind: "action",
               text: 'selected rect "Card"',
               action_kind: "el.select",
               action: 0,
            },
            { t_ms: 1000, kind: "speech", text: "bigger." },
         ],
      }));
      await speak();
      expect(editorText()).toBe("Fix: Make this selected rectbigger.");
      fireEvent.keyDown(editor(), { key: "z", code: "KeyZ", ctrlKey: true });
      await waitFor(() => expect(editorText()).toBe("Fix:"));
      expect(chips()).toEqual([]);
   });
});

describe("PromptBox drafts", () => {
   it("a stored draft this build cannot read stays stored until the user writes", async () => {
      // A draft from another build, with a node this one does not know (a newer chip, say).
      const unread = JSON.parse(JSON.stringify(draftOf("Fix:"))) as {
         root: { children: { children: unknown[] }[] };
      };
      unread.root.children[0]!.children.push({ type: "voice-thing-v9", version: 1, text: "x" });
      const stored = unread as unknown as PromptSnapshot;
      setup({ voice: null, draft: stored });
      await waitFor(() => expect(editorText()).toBe(""));
      expect(getDraft("mock-1")).toEqual(stored);
      // The user writes: the draft is theirs now; emptying the box then clears it.
      edit(() => void $getRoot().selectEnd().insertText("New"));
      await waitFor(() => expect(getDraft("mock-1")).not.toEqual(stored));
      expect(JSON.stringify(getDraft("mock-1"))).toContain("New");
      edit(() => {
         $selectAll();
         ($getSelection() as RangeSelection).removeText();
      });
      await waitFor(() => expect(getDraft("mock-1")).toBeNull());
   });
});
