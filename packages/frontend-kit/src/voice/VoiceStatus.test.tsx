import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";
import { initialVoice, type VoiceModel } from "./model";
import { VoiceStatus } from "./VoiceStatus";

afterEach(cleanup);

const text = (model: Partial<VoiceModel>, cancelled = false) => {
   render(<VoiceStatus model={{ ...initialVoice, ...model }} cancelled={cancelled} />);
   const t = screen.getByRole("status", { name: "Voice input" }).textContent;
   cleanup();
   return t;
};

describe("VoiceStatus", () => {
   it("says what the recording does, one phase at a time", () => {
      expect(text({ phase: "starting" })).toBe("Esc cancels");
      expect(text({ phase: "recording", micLive: true, audioMs: 7000 })).toBe("0:07·Esc cancels");
      expect(
         text({
            phase: "recording",
            micLive: true,
            audioMs: 7000,
            context: 'Selected rect "Login"',
         }),
      ).toBe('0:07·Selected rect "Login"');
      expect(
         text({ phase: "recording", micLive: true, audioMs: 2000, warning: "Audio was lost: x" }),
      ).toBe("0:02·Audio was lost: x");
      expect(text({ phase: "recording", micLive: true, silent: true })).toBe(
         "No sound from the mic. Check System Settings › Sound.",
      );
      // The mic gives only zeros so far (a headset switching).
      expect(text({ phase: "recording", audioMs: 2000 })).toBe("Starting the mic…");
      expect(text({ phase: "stopping" })).toBe("Finishing…");
      expect(text({ phase: "idle" }, true)).toBe("Recording cancelled");
      expect(text({ phase: "idle" })).toBe("");
   });
});
