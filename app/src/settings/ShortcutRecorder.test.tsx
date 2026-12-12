import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { ShortcutRecorder } from "./ShortcutRecorder";

afterEach(cleanup);

function setup(value = "CmdOrCtrl+Shift+K", error: string | null = null) {
   const onChange = vi.fn((_: string | null) => Promise.resolve());
   render(
      <ShortcutRecorder
         aria-label="Shortcut"
         value={value}
         defaultValue="Alt+Space"
         error={error}
         onChange={onChange}
      />,
   );
   const field = screen.getByRole("button", { name: /^Shortcut:/ });
   return { field, onChange };
}

const keycaps = (el: HTMLElement) => Array.from(el.querySelectorAll("kbd"), (k) => k.textContent);

describe("ShortcutRecorder", () => {
   it("shows the value as keycaps in macOS order", () => {
      const { field } = setup();
      expect(keycaps(field)).toEqual(["⇧", "⌘", "K"]);
      expect(field.getAttribute("aria-label")).toBe("Shortcut: ⇧ ⌘ K. Press to record.");
   });

   it("click starts recording; held modifiers show; a key with a modifier saves", async () => {
      const { field, onChange } = setup();
      fireEvent.click(field);
      expect(field.getAttribute("aria-label")).toMatch(/recording/);
      expect(screen.getByText("Press the new shortcut…")).toBeTruthy();
      fireEvent.keyDown(field, { code: "AltLeft", key: "Alt", altKey: true });
      expect(keycaps(field)).toEqual(["⌥", "", "esc"]);
      fireEvent.keyDown(field, { code: "Space", key: " ", altKey: true });
      expect(onChange).toHaveBeenCalledWith("Alt+Space");
      expect(field.getAttribute("aria-label")).toMatch(/Press to record/);
      expect(await screen.findByText("Saved.")).toBeTruthy();
   });

   it("the keyup of the saving Space does not start recording again", () => {
      const { field } = setup();
      fireEvent.click(field);
      fireEvent.keyDown(field, { code: "Space", key: " ", altKey: true });
      fireEvent.keyUp(field, { code: "Space", key: " " });
      fireEvent.click(field);
      expect(field.getAttribute("aria-label")).toMatch(/Press to record/);
   });

   it("a plain key asks for a modifier and keeps recording", () => {
      const { field, onChange } = setup();
      fireEvent.click(field);
      fireEvent.keyDown(field, { code: "KeyA", key: "a" });
      expect(onChange).not.toHaveBeenCalled();
      expect(screen.getByText("Add ⌘, ⌥ or ⌃ (⇧ alone is not enough).")).toBeTruthy();
      expect(field.getAttribute("aria-label")).toMatch(/recording/);
   });

   it("Escape cancels without saving", () => {
      const { field, onChange } = setup();
      fireEvent.click(field);
      expect(field.hasAttribute("data-keep-escape")).toBe(true);
      fireEvent.keyDown(field, { code: "Escape", key: "Escape" });
      expect(onChange).not.toHaveBeenCalled();
      expect(field.getAttribute("aria-label")).toMatch(/Press to record/);
      expect(field.hasAttribute("data-keep-escape")).toBe(false);
   });

   it("Reset saves the default; hidden when the value is the default", () => {
      const { onChange } = setup();
      fireEvent.click(screen.getByRole("button", { name: "Reset to ⌥ Space" }));
      expect(onChange).toHaveBeenCalledWith("Alt+Space");
      cleanup();
      setup("Alt+Space");
      expect(screen.queryByRole("button", { name: /Reset/ })).toBeNull();
   });

   it("no layout shift: one hint slot, Reset stays rendered (invisible) while recording (ADR 0046)", () => {
      const { field } = setup();
      const reset = () => screen.getByText("Reset to ⌥ Space");
      const slot = reset().parentElement;
      const shape = () => [slot?.childElementCount, reset().classList.contains("invisible")];
      expect(shape()).toEqual([2, false]);
      fireEvent.click(field);
      expect(reset().parentElement).toBe(slot);
      expect(shape()).toEqual([2, true]);
      fireEvent.keyDown(field, { code: "KeyA" });
      expect(shape()).toEqual([2, true]);
   });

   it("Reset is hidden when the value is the default in another spelling", () => {
      setup("alt+space");
      expect(screen.getByText("Reset to ⌥ Space").classList.contains("invisible")).toBe(true);
   });

   it("shows the error and no Saved", async () => {
      setup("Alt+Space", "Another app uses this shortcut.");
      await waitFor(() =>
         expect(screen.getByRole("status").textContent).toBe("Another app uses this shortcut."),
      );
      expect(screen.queryByText("Saved.")).toBeNull();
   });
});
