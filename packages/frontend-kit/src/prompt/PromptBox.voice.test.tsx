import { HarnessClient } from "@harness/api";
import { MockTransport } from "@harness/api/mock";
import { TooltipProvider } from "@harness/ui";
import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { initialState } from "../state/draft";
import { recordAction } from "../voice/actions";
import { resetVoiceAvailability, setVoiceHost } from "../voice/availability";
import { getVoiceChips, setVoiceChips } from "../voice/chips";
import type { VoiceCapture } from "../voice/useVoice";
import { PromptBox } from "./PromptBox";

afterEach(() => {
   cleanup();
   resetVoiceAvailability();
   setVoiceChips("mock-1", []);
   vi.restoreAllMocks();
});

/** A mic that starts at once and sends nothing (the mock core plays its script anyway). */
const silentMic = async (): Promise<VoiceCapture> => ({
   device: null,
   clock: { toVoiceClock: () => ({ method: "perf-fallback" }) },
   start: async () => {},
   audioMs: (p = 0) => p,
   flush: async () => {},
   stop: async () => {},
});

function setup(voice: Record<string, unknown> | null = { enabled: true }) {
   const mock = new MockTransport([], []);
   if (voice) mock.appSettings.voice = voice;
   const client = new HarnessClient(mock);
   const api = client.sessionApi("mock-1");
   setVoiceHost(client);
   render(
      <TooltipProvider>
         <PromptBox
            api={api}
            state={initialState()}
            voice={{ surface: "chat", main: true, capture: silentMic }}
         />
      </TooltipProvider>,
   );
   return { mock, api };
}

const editorText = () => screen.getByRole("textbox", { name: "Message" }).textContent;

/** Records until the mock has said its first words, then stops. */
async function speak() {
   fireEvent.click(await screen.findByRole("button", { name: "Talk" }));
   await screen.findByText(/^Make/, {}, { timeout: 3000 });
   fireEvent.click(screen.getByRole("button", { name: "Stop recording" }));
   await screen.findByText(/^Voice 0:0\d · 3 words · 0 actions$/);
}

describe("PromptBox voice input", () => {
   it("no mic while voice input is off", async () => {
      setup(null);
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

   it("records: live text, then the text goes into the editor with a chip; send carries the recording", async () => {
      const { api } = setup();
      const prompt = vi.spyOn(api, "prompt").mockResolvedValue();
      await speak();
      expect(editorText()).toBe("Make this bigger.");
      const [chip] = getVoiceChips("mock-1");
      expect(chip?.recordingId).toBe("rec_mock1");
      fireEvent.click(screen.getByRole("button", { name: "Send" }));
      await waitFor(() =>
         expect(prompt).toHaveBeenCalledWith("Make this bigger.", [], null, [], ["rec_mock1"]),
      );
      expect(screen.queryByText(/^Voice 0:0/)).toBeNull();
   });

   it("Discard in the strip discards the recording; the text stays", async () => {
      const { api } = setup();
      const discard = vi.spyOn(api, "voiceDiscard");
      await speak();
      fireEvent.click(screen.getByRole("button", { name: /^Discard$/ }));
      await waitFor(() => expect(discard).toHaveBeenCalledWith("rec_mock1"));
      expect(screen.queryByText(/^Voice 0:0/)).toBeNull();
      expect(editorText()).toBe("Make this bigger.");
   });

   it("Escape cancels a recording: no text, no chip", async () => {
      const { api } = setup();
      const cancel = vi.spyOn(api, "voiceCancel");
      fireEvent.click(await screen.findByRole("button", { name: "Talk" }));
      await screen.findByRole("button", { name: "Stop recording" });
      fireEvent.keyDown(window, { key: "Escape" });
      await waitFor(() => expect(cancel).toHaveBeenCalledWith("rec_mock1"));
      expect(await screen.findByRole("button", { name: "Talk" })).toBeTruthy();
      expect(editorText()).toBe("");
      expect(getVoiceChips("mock-1")).toEqual([]);
   });

   it("the hold key records while held", async () => {
      const { api } = setup({ enabled: true, hold_key: "F5" });
      const stop = vi.spyOn(api, "voiceStop");
      await screen.findByRole("button", { name: "Talk" });
      fireEvent.keyDown(window, { code: "F5" });
      await screen.findByText(/^Make/, {}, { timeout: 3000 });
      fireEvent.keyUp(window, { code: "F5" });
      await waitFor(() => expect(stop).toHaveBeenCalledOnce());
      await screen.findByText(/^Voice 0:0\d · 3 words · 0 actions$/);
   });

   it("an action while recording shows live, then in the strip; unticked, the message goes without it", async () => {
      const { api } = setup();
      const stop = vi.spyOn(api, "voiceStop");
      const prompt = vi.spyOn(api, "prompt").mockResolvedValue();
      fireEvent.click(await screen.findByRole("button", { name: "Talk" }));
      await screen.findByText(/^Make/, {}, { timeout: 3000 });
      act(() =>
         recordAction("chat", { kind: "panel.open", target: { id: "files", label: "Files" } }),
      );
      await screen.findByText('opened panel "Files"');
      fireEvent.click(screen.getByRole("button", { name: "Stop recording" }));
      await screen.findByText(/^Voice 0:0\d · 3 words · 1 of 1 action sent$/);
      expect(stop.mock.calls[0]?.[1]?.map((a) => a.kind)).toEqual(["panel.open"]);
      // In order: the words, then the action as a ticked chip.
      expect(screen.getByLabelText("Voice timeline").textContent).toBe(
         '“Make this bigger.”opened panel "Files"',
      );
      fireEvent.click(screen.getByRole("checkbox", { name: /opened panel "Files"/ }));
      await screen.findByText(/^Voice 0:0\d · 3 words · 0 of 1 action sent$/);
      fireEvent.click(screen.getByRole("button", { name: "Send" }));
      await waitFor(() =>
         expect(prompt).toHaveBeenCalledWith(
            "Make this bigger.",
            [],
            null,
            [],
            ["rec_mock1"],
            [{ recording_id: "rec_mock1", actions: [0] }],
         ),
      );
   });

   it("typing folds the strip to a chip; a click on the chip opens it again", async () => {
      setup();
      await speak();
      const editor = screen.getByRole("textbox", { name: "Message" });
      // A key that types nothing keeps it open.
      fireEvent.keyDown(editor, { key: "ArrowLeft" });
      expect(screen.getByRole("group", { name: "Voice recording" })).toBeTruthy();
      fireEvent.keyDown(editor, { key: "x" });
      await waitFor(() =>
         expect(screen.queryByRole("group", { name: "Voice recording" })).toBeNull(),
      );
      fireEvent.click(
         screen.getByRole("button", { name: /^Voice 0:0\d · 3 words · 0 actions: show timeline$/ }),
      );
      expect(screen.getByRole("group", { name: "Voice recording" })).toBeTruthy();
   });
});
