import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { type ActionInput, watchHover } from "./actions";

describe("watchHover", () => {
   let root: HTMLElement;
   let emitted: ActionInput[];
   let off: () => void;

   beforeEach(() => {
      vi.useFakeTimers();
      root = document.createElement("div");
      root.innerHTML = `<div data-id="a"><span>A</span></div><div data-id="b">B</div><p>none</p>`;
      document.body.append(root);
      emitted = [];
      off = watchHover(
         root,
         (el) => {
            const n = el.closest<HTMLElement>("[data-id]");
            return n ? { id: n.dataset.id!, label: n.textContent!, type: "rect" } : null;
         },
         (a) => emitted.push(a),
      );
   });
   afterEach(() => {
      off();
      root.remove();
      vi.useRealTimers();
   });

   const over = (sel: string, buttons = 0) =>
      root
         .querySelector(sel)!
         .dispatchEvent(new PointerEvent("pointerover", { bubbles: true, buttons }));

   it("reports a hover after the pointer rests 600 ms, at the time it arrived", () => {
      const at = performance.now();
      over("[data-id=a]");
      vi.advanceTimersByTime(400);
      over("[data-id=a] span"); // still on a: the dwell goes on
      vi.advanceTimersByTime(200);
      expect(emitted).toHaveLength(1);
      expect(emitted[0]).toMatchObject({
         kind: "el.hover",
         target: { id: "a" },
         detail: { dwellMs: 600 },
      });
      expect(emitted[0]!.at).toBeGreaterThanOrEqual(at);
      vi.advanceTimersByTime(2000);
      expect(emitted).toHaveLength(1); // once per stay
   });

   it("reports nothing for a short pass, a press, a drag or an element without a target", () => {
      over("[data-id=a]");
      vi.advanceTimersByTime(300);
      over("[data-id=b]");
      vi.advanceTimersByTime(300);
      root.dispatchEvent(new PointerEvent("pointerdown"));
      vi.advanceTimersByTime(1000);
      over("[data-id=a]", 1);
      over("p");
      vi.advanceTimersByTime(1000);
      expect(emitted).toEqual([]);
   });

   it("stops listening", () => {
      off();
      over("[data-id=a]");
      vi.advanceTimersByTime(1000);
      expect(emitted).toEqual([]);
   });
});
