import { describe, expect, it } from "vitest";
import { isOutsideSide } from "./outside";

const html = (markup: string, pick: string) => {
   document.body.innerHTML = markup;
   return document.querySelector(pick);
};

describe("isOutsideSide", () => {
   it("a press on the board, or in an open subcanvas, is outside", () => {
      expect(isOutsideSide(html('<div class="react-flow__pane"></div>', "div"))).toBe(true);
      expect(
         isOutsideSide(
            html('<div role="dialog" class="cv-frame-overlay"><div id="in"></div></div>', "#in"),
         ),
      ).toBe(true);
   });

   it("a press on the card, a pin, a menu or a real dialog is not", () => {
      expect(isOutsideSide(html('<div data-side-card><p id="t"></p></div>', "#t"))).toBe(false);
      expect(isOutsideSide(html("<button data-pin></button>", "button"))).toBe(false);
      expect(
         isOutsideSide(html('<div data-radix-popper-content-wrapper><i id="m"></i></div>', "#m")),
      ).toBe(false);
      expect(isOutsideSide(html('<div role="dialog"><b id="d"></b></div>', "#d"))).toBe(false);
      // A dialog opened over the subcanvas still keeps the chat open.
      expect(
         isOutsideSide(
            html(
               '<div role="dialog" class="cv-frame-overlay"><div role="dialog"><b id="d"></b></div></div>',
               "#d",
            ),
         ),
      ).toBe(false);
      expect(isOutsideSide(null)).toBe(false);
   });
});
