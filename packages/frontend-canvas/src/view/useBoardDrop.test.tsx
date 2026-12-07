import type { DragEvent as ReactDragEvent } from "react";
import { describe, expect, it, vi } from "vitest";
import type { Board } from "../board/board";
import { useBoardDrop } from "./useBoardDrop";

vi.mock("@xyflow/react", () => ({
   useReactFlow: () => ({ screenToFlowPosition: (p: { x: number; y: number }) => p }),
}));
vi.mock("@harness/frontend-kit/prompt", () => ({ registerDropZone: () => () => {} }));
// With `useReactFlow` and the drop zone effect mocked, the hook runs as a plain function.
vi.mock("react", async (orig) => ({
   ...(await orig<typeof import("react")>()),
   useEffect: () => {},
   useRef: <T,>(current: T) => ({ current }),
}));

function setup(editing = false) {
   const addLinks = vi.fn();
   const board = {
      ui: {
         get: () => ({ editing: editing ? { id: "a" } : null, fileOver: false }),
         set: () => {},
      },
      addLinks,
   } as unknown as Board;
   // biome-ignore lint/correctness/useHookAtTopLevel: its React hooks are mocked (above), so a plain call is safe.
   return { drop: useBoardDrop(board, { current: null }), addLinks };
}

/** A text drag of `url` over `target`. */
const textEvent = (target: EventTarget, url = "https://example.com/a") => {
   const e = {
      target,
      clientX: 10,
      clientY: 20,
      preventDefault: vi.fn(),
      dataTransfer: {
         types: ["text/plain"],
         files: [],
         dropEffect: "none",
         getData: (t: string) => (t === "text/plain" ? url : ""),
      },
   };
   return e as typeof e & ReactDragEvent;
};

const el = (html: string, selector: string) => {
   const host = document.createElement("div");
   host.innerHTML = html;
   return host.querySelector(selector)!;
};

describe("useBoardDrop text", () => {
   it("a link dropped on the board becomes a link element", () => {
      const { drop, addLinks } = setup();
      const over = textEvent(el("<div>board</div>", "div"));
      drop.onDragOver(over);
      expect(over.preventDefault).toHaveBeenCalled();
      const e = textEvent(el("<div>board</div>", "div"));
      drop.onDrop(e);
      expect(e.preventDefault).toHaveBeenCalled();
      expect(addLinks).toHaveBeenCalledWith(["https://example.com/a"], { x: 10, y: 20 });
   });
   it("text dropped into an edited text, a note editor or an input is left to the browser", () => {
      const { drop, addLinks } = setup();
      for (const target of [
         el('<div contenteditable="plaintext-only"><span>x</span></div>', "span"),
         el('<div contenteditable="true"><p>x</p></div>', "p"),
         el("<input />", "input"),
      ]) {
         const over = textEvent(target);
         drop.onDragOver(over);
         const e = textEvent(target);
         drop.onDrop(e);
         expect(over.preventDefault).not.toHaveBeenCalled();
         expect(e.preventDefault).not.toHaveBeenCalled();
      }
      expect(addLinks).not.toHaveBeenCalled();
   });
   it("while an element is being edited, text drops are left to the browser", () => {
      const { drop, addLinks } = setup(true);
      const e = textEvent(el("<div>board</div>", "div"));
      drop.onDragOver(e);
      drop.onDrop(e);
      expect(e.preventDefault).not.toHaveBeenCalled();
      expect(addLinks).not.toHaveBeenCalled();
   });
});

describe("useBoardDrop under an open subcanvas", () => {
   const setupOpen = (frame: string | null) => {
      const addLinks = vi.fn();
      const board = {
         ui: { get: () => ({ editing: null, fileOver: false, openFrame: "f1" }), set: () => {} },
         addLinks,
      } as unknown as Board;
      return { drop: useBoardDrop(board, { current: null }, { frame }), addLinks };
   };

   it("the board's own zone takes no drop while a subcanvas is open (and blocks the browser's)", () => {
      const { drop, addLinks } = setupOpen(null);
      const e = textEvent(el("<div>board</div>", "div"));
      drop.onDrop(e);
      expect(addLinks).not.toHaveBeenCalled();
      expect(e.preventDefault).toHaveBeenCalled();
      expect(e.dataTransfer.dropEffect).toBe("none");
   });

   it("the open subcanvas's zone takes it", () => {
      const { drop, addLinks } = setupOpen("f1");
      drop.onDrop(textEvent(el("<div>board</div>", "div")));
      expect(addLinks).toHaveBeenCalledWith(["https://example.com/a"], { x: 10, y: 20 });
   });
});
