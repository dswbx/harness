// @vitest-environment happy-dom
import { createSessionApi, HarnessClient } from "@harness/api";
import { MockTransport } from "@harness/api/mock";
import { TooltipProvider } from "@harness/ui";
import { cleanup, render, screen } from "@testing-library/react";
import { act } from "react";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { Board } from "../board/board";
import { DEFAULT_STYLE } from "../doc/look";
import { makeShape } from "../doc/make";
import { CanvasStore } from "../store";
import { StylePanel } from "./StylePanel";

let store: CanvasStore;
let board: Board;

beforeEach(async () => {
   const mock = new MockTransport([], []);
   const sid = await new HarnessClient(mock).createSession({
      folder: "/tmp/trips",
      agentId: "codex",
      frontendId: "canvas",
   });
   store = new CanvasStore(createSessionApi(mock, sid));
   await store.load();
   board = new Board(store);
});

afterEach(() => {
   cleanup();
   board.dispose();
   store.dispose();
});

describe("StylePanel Text row", () => {
   it("stays rendered but is off while the element is edited: the format bar does it there", () => {
      const t = {
         ...makeShape("text", { x: 0, y: 0, w: 100, h: 40 }, DEFAULT_STYLE),
         text: "Tent",
      };
      board.apply([{ op: "create", element: t as never }]);
      board.select([t.id]);
      render(
         <TooltipProvider>
            <StylePanel board={board} />
         </TooltipProvider>,
      );
      const bold = () => screen.getByRole("button", { name: "Bold" }) as HTMLButtonElement;
      expect(bold().disabled).toBe(false);
      act(() => board.startEditing(t.id));
      expect(bold().disabled).toBe(true);
      act(() => board.stopEditing());
      expect(bold().disabled).toBe(false);
   });
});

describe("StylePanel shape icon rows", () => {
   const show = (fields: Record<string, unknown>) => {
      const r = { ...makeShape("rect", { x: 0, y: 0, w: 160, h: 110 }, DEFAULT_STYLE), ...fields };
      board.apply([{ op: "create", element: r as never }]);
      board.select([r.id]);
      render(
         <TooltipProvider>
            <StylePanel board={board} />
         </TooltipProvider>,
      );
      return r.id;
   };

   it("shows the label grid and only Add icon while the rect has no icon", () => {
      show({});
      expect(screen.getByRole("radiogroup", { name: "Label position" })).toBeTruthy();
      expect(screen.getByRole("button", { name: "Add icon" })).toBeTruthy();
      expect(screen.queryByRole("radiogroup", { name: "Icon position" })).toBeNull();
   });

   it("shows the icon's rows once it has one; the label grid sets align and valign", () => {
      const id = show({ icon: "server" });
      expect(screen.queryByRole("button", { name: "Add icon" })).toBeNull();
      expect(screen.getByRole("radiogroup", { name: "Icon position" })).toBeTruthy();
      expect(screen.getByRole("radiogroup", { name: "Icon fill" })).toBeTruthy();
      act(() => screen.getByRole("radio", { name: "Label position: Bottom left" }).click());
      expect(board.doc().elements.find((e) => e.id === id)).toMatchObject({
         align: "start",
         valign: "bottom",
      });
      act(() => screen.getByRole("button", { name: "Remove icon" }).click());
      expect(screen.getByRole("button", { name: "Add icon" })).toBeTruthy();
   });
});

describe("StylePanel visibility", () => {
   it("hides while a Dependency Line is selected: the line has no style to change", () => {
      render(
         <TooltipProvider>
            <StylePanel board={board} />
         </TooltipProvider>,
      );
      expect(screen.queryByText("Style for new elements")).not.toBeNull();
      act(() => board.selectDepLine("dep:t1>t2"));
      expect(screen.queryByText("Style for new elements")).toBeNull();
      act(() => board.selectDepLine(null));
      expect(screen.queryByText("Style for new elements")).not.toBeNull();
   });
});
