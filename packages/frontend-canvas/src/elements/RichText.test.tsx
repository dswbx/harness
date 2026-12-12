import { cleanup, render } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";
import { RichText } from "./RichText";

afterEach(cleanup);

describe("RichText", () => {
   it("draws the plain string without runs", () => {
      const { container } = render(<RichText text="Hello" />);
      expect(container.innerHTML).toBe("Hello");
   });

   it("draws a span per run with its marks and size", () => {
      const { container } = render(
         <RichText
            text="a b c d"
            runs={[
               { text: "a ", bold: true },
               { text: "b ", italic: true },
               { text: "c ", underline: true, strike: true },
               { text: "d", size: "xl" },
            ]}
         />,
      );
      const spans = [...container.querySelectorAll("span")] as HTMLElement[];
      expect(spans.map((s) => s.textContent).join("")).toBe("a b c d");
      expect(spans[0]!.style.fontWeight).toBe("700");
      expect(spans[1]!.style.fontStyle).toBe("italic");
      expect(spans[2]!.style.textDecorationLine).toBe("underline line-through");
      expect(spans[3]!.style.fontSize).toBe("44px");
   });
});
