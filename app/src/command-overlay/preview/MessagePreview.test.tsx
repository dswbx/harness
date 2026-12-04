import { cleanup, render } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { TurnList } from "./MessagePreview";

afterEach(() => {
   cleanup();
   vi.unstubAllGlobals();
});

const turns = [
   {
      seq: 1,
      messages: [
         { seq: 1, role: "user" as const, text: "add a **4th** card" },
         {
            seq: 2,
            role: "agent" as const,
            text: "Done:\n\n- **Blue cards:** set `#1e40af`\n- 4th card",
         },
      ],
   },
];

describe("TurnList", () => {
   it("renders messages as Markdown", () => {
      const { container } = render(<TurnList turns={turns} query="" />);
      expect(container.querySelector("strong")?.textContent).toBe("4th");
      expect([...container.querySelectorAll("li")].map((l) => l.textContent)).toEqual([
         "Blue cards: set #1e40af",
         "4th card",
      ]);
      expect(container.querySelector("code")?.textContent).toBe("#1e40af");
      expect(container.textContent).not.toContain("**");
   });

   it("marks the query's words in the rendered text", () => {
      const set = vi.fn();
      class FakeHighlight {
         ranges: Range[];
         constructor(...r: Range[]) {
            this.ranges = r;
         }
      }
      vi.stubGlobal("Highlight", FakeHighlight);
      vi.stubGlobal("CSS", { highlights: { set, delete: vi.fn() } });
      render(<TurnList turns={turns} query="card" />);
      const [name, h] = set.mock.calls[0] as [string, FakeHighlight];
      expect(name).toBe("overlay-query");
      expect(h.ranges.map((r) => r.toString())).toEqual(["card", "card", "card"]);
   });
});
