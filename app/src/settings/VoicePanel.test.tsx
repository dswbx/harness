import { HarnessClient } from "@harness/api";
import { MockTransport } from "@harness/api/mock";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { parseWords, VoicePanel, voiceSettings } from "./VoicePanel";

afterEach(cleanup);

async function setup(voice?: Record<string, unknown>) {
   const transport = new MockTransport([], []);
   if (voice) transport.appSettings.voice = voice;
   const client = new HarnessClient(transport);
   const save = vi.spyOn(client, "setAppSetting");
   render(<VoicePanel client={client} />);
   const toggle = screen.getByRole("switch", { name: "Voice input" });
   await waitFor(() => expect(toggle.hasAttribute("disabled")).toBe(false));
   return { toggle, save, client, transport };
}

describe("voiceSettings", () => {
   it("fills the core's defaults; null keeps audio forever", () => {
      expect(voiceSettings(null)).toEqual({
         enabled: false,
         keep_audio_days: 30,
         vad_silence_ms: 700,
         hold_key: null,
         words: [],
      });
      expect(voiceSettings({ enabled: true, keep_audio_days: null, hold_key: "F5" })).toEqual({
         enabled: true,
         keep_audio_days: null,
         vad_silence_ms: 700,
         hold_key: "F5",
         words: [],
      });
   });
});

describe("parseWords", () => {
   it("one per line or comma, trimmed, without empty ones and repeats", () => {
      expect(parseWords(" Turso\n\nSupabase, turso ,Postgres\n")).toEqual([
         "Turso",
         "Supabase",
         "Postgres",
      ]);
   });
});

describe("VoicePanel", () => {
   it("saves the word list when the field loses focus; stored words show", async () => {
      const { save } = await setup({ enabled: true, words: ["Turso"] });
      const field = screen.getByRole("textbox", { name: "Your words" }) as HTMLTextAreaElement;
      expect(field.value).toBe("Turso");
      fireEvent.change(field, { target: { value: "Turso\nSupabase" } });
      fireEvent.blur(field);
      await waitFor(() =>
         expect(save).toHaveBeenLastCalledWith(
            "voice",
            expect.objectContaining({ words: ["Turso", "Supabase"] }),
         ),
      );
   });

   it("off: the switch with the download size in its consent text", async () => {
      const { toggle } = await setup();
      expect(toggle.getAttribute("aria-checked")).toBe("false");
      expect(screen.getByText(/about 730 MB\) once/)).toBeTruthy();
      expect(screen.queryByRole("button", { name: "Remove downloads" })).toBeNull();
   });

   it("turning it on saves the setting and shows the download, then Ready", async () => {
      const { toggle, save } = await setup();
      fireEvent.click(toggle);
      await waitFor(() =>
         expect(save).toHaveBeenCalledWith("voice", {
            enabled: true,
            keep_audio_days: 30,
            vad_silence_ms: 700,
            hold_key: null,
            words: [],
         }),
      );
      expect(
         await screen.findByText(/^Downloading helper and models · \d+ \/ 700 MB$/),
      ).toBeTruthy();
      expect(
         await screen.findByText(
            "Ready. Click the mic in a prompt box to talk.",
            {},
            { timeout: 3000 },
         ),
      ).toBeTruthy();
   });

   it("ready: Remove downloads turns it off, then removes them", async () => {
      const { save, client } = await setup({ enabled: true });
      const remove = vi.spyOn(client, "removeVoiceDownloads");
      fireEvent.click(await screen.findByRole("button", { name: "Remove downloads" }));
      await waitFor(() =>
         expect(save).toHaveBeenCalledWith("voice", expect.objectContaining({ enabled: false })),
      );
      await waitFor(() => expect(remove).toHaveBeenCalledOnce());
      expect(await screen.findByText("Downloads removed.")).toBeTruthy();
   });

   it("records the hold key, and refuses one Harness cannot use", async () => {
      const { save } = await setup({ enabled: true });
      const field = screen.getByRole("button", { name: /^Hold-to-talk key:/ });
      expect(field.getAttribute("aria-label")).toBe("Hold-to-talk key: not set. Press to record.");
      fireEvent.click(field);
      fireEvent.keyDown(field, { code: "NumpadAdd", altKey: true });
      expect(screen.getByRole("status").textContent).toMatch(/cannot use this key/);
      expect(save).not.toHaveBeenCalled();
      fireEvent.keyDown(field, { code: "Space", altKey: true });
      await waitFor(() =>
         expect(save).toHaveBeenCalledWith(
            "voice",
            expect.objectContaining({ enabled: true, hold_key: "Alt+Space" }),
         ),
      );
   });

   it("a modifier alone and an F key work; Clear empties; stored values show", async () => {
      const { save } = await setup({ enabled: true, hold_key: "AltRight" });
      const field = screen.getByRole("button", { name: /^Hold-to-talk key:/ });
      expect(field.textContent).toMatch(/Right ⌥/);
      fireEvent.click(field);
      fireEvent.keyDown(field, { code: "F5" });
      fireEvent.keyUp(field, { code: "F5" });
      await waitFor(() =>
         expect(save).toHaveBeenLastCalledWith(
            "voice",
            expect.objectContaining({ hold_key: "F5" }),
         ),
      );
      expect(screen.getByRole("button", { name: /^Hold-to-talk key:/ }).textContent).toMatch(/F5/);
      fireEvent.click(screen.getByRole("button", { name: "Clear" }));
      await waitFor(() =>
         expect(save).toHaveBeenLastCalledWith(
            "voice",
            expect.objectContaining({ hold_key: null }),
         ),
      );
      const again = await screen.findByRole("button", {
         name: "Hold-to-talk key: not set. Press to record.",
      });
      await waitFor(() => expect(again.hasAttribute("disabled")).toBe(false));
      fireEvent.click(again);
      fireEvent.keyDown(again, { code: "ShiftRight", key: "Shift", shiftKey: true });
      fireEvent.keyUp(again, { code: "ShiftRight", key: "Shift" });
      await waitFor(() =>
         expect(save).toHaveBeenLastCalledWith(
            "voice",
            expect.objectContaining({ hold_key: "ShiftRight" }),
         ),
      );
   });
});
