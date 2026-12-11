import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import { RECORDING_ATTR } from "../settings/hotkey";
import { useOverlayShortcut } from "./useOverlayShortcut";

afterEach(cleanup);

function Host({ toggle, recording }: { toggle: () => void; recording: boolean }) {
   useOverlayShortcut(toggle);
   return (
      <button type="button" {...{ [RECORDING_ATTR]: recording ? "" : undefined }}>
         field
      </button>
   );
}

it("⌘K toggles the overlay, but not while the shortcut recorder records", () => {
   const toggle = vi.fn();
   const { rerender } = render(<Host toggle={toggle} recording={false} />);
   fireEvent.keyDown(screen.getByText("field"), { key: "k", code: "KeyK", metaKey: true });
   expect(toggle).toHaveBeenCalledTimes(1);
   rerender(<Host toggle={toggle} recording />);
   fireEvent.keyDown(screen.getByText("field"), { key: "k", code: "KeyK", metaKey: true });
   expect(toggle).toHaveBeenCalledTimes(1);
});
