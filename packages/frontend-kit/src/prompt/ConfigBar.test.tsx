import type { AgentSwitch } from "@harness/api";
import { TooltipProvider } from "@harness/ui";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { ConfigBar } from "./ConfigBar";

afterEach(cleanup);

function open(agentSwitch: AgentSwitch, name: string) {
   render(
      <TooltipProvider>
         <ConfigBar options={[]} onChange={() => {}} agentSwitch={agentSwitch} />
      </TooltipProvider>,
   );
   fireEvent.pointerDown(screen.getByRole("button", { name }), {
      button: 0,
      ctrlKey: false,
      pointerType: "mouse",
   });
   const list = screen.getAllByRole("menuitem")[0]!.parentElement!;
   return Array.from(list.children).map((e) =>
      e.getAttribute("role") === "separator" ? "---" : e.textContent?.trim(),
   );
}

describe("Agent menu", () => {
   it("a heading before each group; the chip reads group · name", () => {
      const onPick = vi.fn();
      const rows = open(
         {
            agents: [
               { id: "b\u0000w", name: "Work", group: "Beta" },
               { id: "b\u0000h", name: "Home", group: "Beta" },
               { id: "a", name: "Alpha" },
            ],
            current: "b\u0000w",
            onPick,
         },
         "Agent: Beta · Work",
      );
      expect(rows).toEqual([
         "Agent",
         "Beta",
         expect.stringContaining("Work"),
         expect.stringContaining("Home"),
         "---",
         expect.stringContaining("Alpha"),
      ]);
      fireEvent.click(screen.getByRole("menuitem", { name: /Home/ }));
      expect(onPick).toHaveBeenCalledWith("b\u0000h");
   });

   it("no groups: no headings, the chip is the name", () => {
      const rows = open(
         {
            agents: [
               { id: "a", name: "Alpha" },
               { id: "c", name: "Gamma · Lab" },
            ],
            current: "c",
            onPick: () => {},
         },
         "Agent: Gamma · Lab",
      );
      expect(rows).toEqual([
         "Agent",
         expect.stringContaining("Alpha"),
         expect.stringContaining("Gamma · Lab"),
      ]);
   });
});
