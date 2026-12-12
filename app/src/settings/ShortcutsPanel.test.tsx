import { HarnessClient, setShortcutBindings } from "@harness/api";
import { MockTransport } from "@harness/api/mock";
import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { ShortcutsPanel } from "./ShortcutsPanel";

afterEach(() => {
   cleanup();
   setShortcutBindings({});
});

async function setup(bindings: Record<string, string | null> = {}) {
   const transport = new MockTransport([], []);
   transport.appSettings.shortcuts = { bindings };
   const client = new HarnessClient(transport);
   const save = vi.spyOn(client, "setAppSetting");
   render(<ShortcutsPanel client={client} />);
   // The bindings arrive from the setting.
   await screen.findByRole("button", { name: /^Toggle sidebar:/ });
   await waitFor(() =>
      expect(screen.getByRole("button", { name: /^Toggle sidebar:/ })).toBeTruthy(),
   );
   return { save };
}

const rowOf = (label: string) => screen.getByText(label).closest("div.flex.items-center.gap-3");
const recorder = (label: string) => screen.getByRole("button", { name: new RegExp(`^${label}:`) });
const press = (el: HTMLElement, init: KeyboardEventInit) => {
   fireEvent.keyDown(el, init);
   fireEvent.keyUp(el, { code: init.code });
};

describe("ShortcutsPanel", () => {
   it("lists the groups; fixed entries show both keys; unset ones read Not set", async () => {
      await setup();
      for (const g of ["Global", "Voice", "App", "Session"])
         expect(screen.getByRole("region", { name: g })).toBeTruthy();
      expect(screen.getByText("Only in the desktop app.")).toBeTruthy();
      expect(recorder("Open Quick overlay").hasAttribute("disabled")).toBe(true);
      expect(rowOf("Back")?.textContent).toMatch(/or/);
      expect(rowOf("Back")?.textContent).toMatch(/Fixed/);
      expect(recorder("Archive session").textContent).toMatch(/Not set/);
      expect(recorder("Toggle sidebar").textContent).toBe("⌘B");
   });

   it("Changed and Not set filter, with counts; search matches the name only", async () => {
      await setup({ toggleSidebar: "CmdOrCtrl+Shift+B" });
      const changed = screen.getByRole("radio", { name: "Changed" });
      expect(changed.textContent).toBe("Changed1");
      fireEvent.click(changed);
      expect(screen.getByText("Toggle sidebar")).toBeTruthy();
      expect(screen.queryByText("New session")).toBeNull();
      fireEvent.click(screen.getByRole("radio", { name: "Not set" }));
      expect(screen.getByText("Archive session")).toBeTruthy();
      expect(screen.queryByText("Toggle sidebar")).toBeNull();
      fireEvent.click(screen.getByRole("radio", { name: "All" }));
      fireEvent.change(screen.getByPlaceholderText("Search shortcuts by name"), {
         target: { value: "terminal" },
      });
      expect(screen.getByText("Toggle Terminal")).toBeTruthy();
      expect(screen.queryByText("New session")).toBeNull();
      // The hint "Down the sidebar list" is not searched.
      fireEvent.change(screen.getByPlaceholderText("Search shortcuts by name"), {
         target: { value: "down the" },
      });
      expect(screen.getByText("No shortcuts match.")).toBeTruthy();
   });

   it("records a free key and saves it", async () => {
      const { save } = await setup();
      const field = recorder("Toggle sidebar");
      fireEvent.click(field);
      press(field, { code: "KeyY", ctrlKey: true });
      await waitFor(() =>
         expect(save).toHaveBeenCalledWith("shortcuts", {
            bindings: { toggleSidebar: "Ctrl+Y" },
         }),
      );
      await waitFor(() => expect(recorder("Toggle sidebar").textContent).toBe("⌃Y"));
   });

   it("a taken key asks; Replace takes it from the other, Cancel keeps both", async () => {
      const { save } = await setup();
      let field = recorder("Toggle sidebar");
      fireEvent.click(field);
      press(field, { code: "KeyJ", metaKey: true });
      expect(screen.getByText("⌘J is used by Toggle Terminal.")).toBeTruthy();
      expect(save).not.toHaveBeenCalled();
      fireEvent.click(screen.getByRole("button", { name: "Cancel" }));
      await new Promise((r) => setTimeout(r, 5));
      expect(screen.queryByText("⌘J is used by Toggle Terminal.")).toBeNull();
      expect(save).not.toHaveBeenCalled();

      field = recorder("Toggle sidebar");
      fireEvent.click(field);
      press(field, { code: "KeyJ", metaKey: true });
      fireEvent.click(screen.getByRole("button", { name: "Replace" }));
      await waitFor(() =>
         expect(save).toHaveBeenLastCalledWith("shortcuts", {
            bindings: { toggleTerminal: null, toggleSidebar: "CmdOrCtrl+J" },
         }),
      );
      await waitFor(() => expect(recorder("Toggle Terminal").textContent).toMatch(/Not set/));
   });

   it("Reset goes back to the default; hidden (invisible) when unchanged", async () => {
      const { save } = await setup({ toggleSidebar: "CmdOrCtrl+Shift+B" });
      const row = rowOf("Toggle sidebar") as HTMLElement;
      const reset = within(row).getByRole("button", { name: "Reset to ⌘B" });
      expect(reset.classList.contains("invisible")).toBe(false);
      const other = rowOf("New session") as HTMLElement;
      expect(
         other.querySelector('[aria-label="Reset to ⌘N"]')?.classList.contains("invisible"),
      ).toBe(true);
      fireEvent.click(reset);
      await waitFor(() => expect(save).toHaveBeenCalledWith("shortcuts", { bindings: {} }));
      await waitFor(() => expect(recorder("Toggle sidebar").textContent).toBe("⌘B"));
   });
});
