import { HarnessClient } from "@harness/api";
import { MockTransport } from "@harness/api/mock";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { VoicePanel, voiceSettings } from "./VoicePanel";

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
      });
      expect(voiceSettings({ enabled: true, keep_audio_days: null, hold_key: "F5" })).toEqual({
         enabled: true,
         keep_audio_days: null,
         vad_silence_ms: 700,
         hold_key: "F5",
      });
   });
});

describe("VoicePanel", () => {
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

   it("saves the hold key, and refuses one it does not know", async () => {
      const { save } = await setup({ enabled: true });
      const field = screen.getByRole("textbox", { name: "Hold-to-talk key" });
      fireEvent.change(field, { target: { value: "Hyper+K" } });
      expect(screen.getByRole("alert").textContent).toMatch(/does not know this key/);
      expect(screen.getByRole("button", { name: "Save" }).hasAttribute("disabled")).toBe(true);
      fireEvent.change(field, { target: { value: "Alt+Space" } });
      fireEvent.click(screen.getByRole("button", { name: "Save" }));
      await waitFor(() =>
         expect(save).toHaveBeenCalledWith(
            "voice",
            expect.objectContaining({ enabled: true, hold_key: "Alt+Space" }),
         ),
      );
   });
});
