import type { SessionApi } from "@harness/api";
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { PanelPreview } from "./PanelPreview";

afterEach(cleanup);

/** A Session with these panel files and state; spies on every write. */
function fakeApi(files: Record<string, string>, state: unknown) {
   const writes = {
      patchState: vi.fn(async () => {}),
      prompt: vi.fn(async () => {}),
      reportFrontendError: vi.fn(async () => {}),
      openInEditor: vi.fn(async () => {}),
   };
   const api = {
      sessionId: `preview-${Math.random()}`,
      getState: async () => state,
      frontendReadImage: async () => ({ mime: "image/png", data: "" }),
      panelSourceRead: async (name: string) => {
         const content = files[name];
         if (content === undefined) throw new Error("missing");
         return { content, hash: content, mtime_ms: 1 };
      },
      ...writes,
   } as unknown as SessionApi;
   return { api, writes };
}

describe("PanelPreview", () => {
   it("renders a .md panel as Markdown", async () => {
      const { api } = fakeApi({ "notes.md": "# Plan\n\n- **first** step\n" }, {});
      const { container } = render(<PanelPreview api={api} path="notes.md" />);
      expect((await screen.findByRole("heading")).textContent).toBe("Plan");
      expect(container.querySelector("strong")?.textContent).toBe("first");
      expect(container.textContent).not.toContain("**");
   });

   it("shows a .json tree with the Session State, and its actions write nothing", async () => {
      const tree = {
         root: {
            type: "Stack",
            props: {},
            children: [
               { type: "Badge", props: { text: { $template: "Status: ${/status}" } } },
               {
                  type: "Button",
                  props: { label: "Mark done" },
                  on: {
                     press: [
                        { action: "setState", params: { statePath: "/status", value: "done" } },
                        { action: "sendMessage", params: { text: "Marked done." } },
                     ],
                  },
               },
            ],
         },
      };
      const { api, writes } = fakeApi({ "board.json": JSON.stringify(tree) }, { status: "open" });
      render(<PanelPreview api={api} path="board.json" />);
      expect(await screen.findByText("Status: open")).toBeTruthy();
      await act(async () => {
         fireEvent.click(screen.getByRole("button", { name: "Mark done" }));
      });
      // The press ran (this preview shows it) but reached no Session.
      expect(await screen.findByText("Status: done")).toBeTruthy();
      expect(writes.patchState).not.toHaveBeenCalled();
      expect(writes.prompt).not.toHaveBeenCalled();
      expect(writes.reportFrontendError).not.toHaveBeenCalled();
   });
});
