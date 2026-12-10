import type { ActionInput } from "@harness/frontend-kit/voice";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { messageSource, visibleText } from "./voice";

describe("messageSource", () => {
   let root: HTMLElement;
   let emitted: ActionInput[];
   let stop: () => void;

   beforeEach(() => {
      vi.useFakeTimers();
      root = document.createElement("div");
      root.innerHTML = [
         `<div data-item-id="u1" data-item-role="user"><p>Make the login page darker</p></div>`,
         `<div data-item-id="a1" data-item-role="agent"><p id="t">Done. The header is now dark grey.</p><button>Show more</button></div>`,
         `<div data-quotable data-source="plan" data-label="Plan"><p id="plan">Step one: tests</p></div>`,
         `<p id="out">Not a message</p>`,
      ].join("");
      document.body.append(root);
      emitted = [];
      stop = messageSource((a) => emitted.push(a));
   });
   afterEach(() => {
      stop();
      root.remove();
      vi.useRealTimers();
   });

   const click = (sel: string) =>
      root.querySelector(sel)!.dispatchEvent(new MouseEvent("click", { bubbles: true }));
   /** Selects `[from, to)` of the first text in `sel`, as a drag does, and lets it settle. */
   const select = (sel: string, from: number, to?: number) => {
      const text = root.querySelector(sel)!.firstChild!;
      document.getSelection()!.setBaseAndExtent(text, from, text, to ?? text.textContent!.length);
      document.dispatchEvent(new Event("selectionchange"));
      vi.advanceTimersByTime(400);
   };

   it("records a click on a message with its id, role and the start of its text", () => {
      click("[data-item-id=u1] p");
      click("[data-item-id=a1] button"); // a control in a message is no click on it
      click("#out");
      expect(emitted).toEqual([
         {
            kind: "message.select",
            target: { id: "u1", label: "Make the login page darker", type: "user message" },
         },
      ]);
   });

   it("records selected text in a message (a whole one without text) and in the plan", () => {
      select("#t", 10, 16);
      select("#t", 0);
      select("#plan", 0, 8);
      select("#out", 0, 3);
      expect(emitted.map(({ at, end, ...a }) => a)).toEqual([
         {
            kind: "message.select",
            target: {
               id: "a1",
               label: "Done. The header is now dark grey.",
               type: "agent message",
            },
            detail: { text: "header" },
         },
         {
            kind: "message.select",
            target: {
               id: "a1",
               label: "Done. The header is now dark grey.",
               type: "agent message",
            },
         },
         {
            kind: "text.select",
            target: { label: "Plan", type: "plan" },
            detail: { text: "Step one" },
         },
      ]);
      expect(emitted[0]!.at).toBeLessThanOrEqual(emitted[0]!.end!);
   });

   it("reports a selection still settling when it stops, then listens no more", () => {
      const text = root.querySelector("#t")!.firstChild!;
      document.getSelection()!.setBaseAndExtent(text, 0, text, 4);
      document.dispatchEvent(new Event("selectionchange"));
      stop();
      expect(emitted).toHaveLength(1);
      click("[data-item-id=u1] p");
      expect(emitted).toHaveLength(1);
   });

   it("reads a message's text without its buttons", () => {
      expect(visibleText(root.querySelector("[data-item-id=a1]")!)).toBe(
         "Done. The header is now dark grey.",
      );
   });
});
