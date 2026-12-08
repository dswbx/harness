import { describe, expect, it } from "vitest";
import type { CanvasDoc, CanvasElement } from "./schema";
import {
   elementName,
   openSubcanvas,
   selectedElements,
   selectionAttachment,
   selectionLabel,
   selectionMarkdown,
   subcanvasMarkdown,
} from "./selection";

const base = { style: {}, createdAt: 1, createdBy: "user" };
const doc: CanvasDoc = {
   version: 1,
   elements: [
      { ...base, id: "q", type: "rect", x: 10.4, y: 20, w: 200, h: 80, label: "Session token?" },
      {
         ...base,
         id: "n",
         type: "note",
         x: 400,
         y: 20,
         w: 240,
         h: 160,
         path: "notes/Notes.md",
      },
      {
         ...base,
         id: "t",
         type: "text",
         x: 0,
         y: 300,
         w: 0,
         h: 24,
         text: "Pack the\ntent",
         fontSize: 20,
         weight: "normal",
         align: "start",
         measured: { w: 90, h: 50 },
      },
      {
         ...base,
         id: "a1",
         type: "arrow",
         x: 210,
         y: 50,
         w: 190,
         h: 20,
         from: { element: "q" },
         to: { element: "n" },
         bend: 0,
         heads: "end",
         label: "asks",
      },
      {
         ...base,
         id: "a2",
         type: "arrow",
         x: 0,
         y: 100,
         w: 20,
         h: 200,
         from: { x: 5, y: 300 },
         to: { element: "q" },
         bend: 0,
         heads: "end",
         label: "",
      },
   ] as CanvasElement[],
};
const visible = { x: -100.2, y: 0, w: 1200, h: 800.6 };

describe("selection chip", () => {
   it("lists the selected elements that are still there, in selection order", () => {
      expect(selectedElements(doc, ["n", "gone", "q"]).map((e) => e.id)).toEqual(["n", "q"]);
      expect(selectionLabel(selectedElements(doc, ["q", "n"]))).toBe(
         "2 selected: Session token?, Notes.md",
      );
      expect(selectionLabel(selectedElements(doc, ["q", "n", "t", "a2"]))).toBe(
         "4 selected: Session token?, Notes.md, +2",
      );
      expect(selectionLabel([])).toBeNull();
   });

   it("names an element by its text on one line, else its type", () => {
      const [t, a2] = selectedElements(doc, ["t", "a2"]);
      expect(elementName(t!)).toBe("Pack the tent");
      expect(elementName(a2!)).toBe("arrow");
      expect(elementName({ ...t!, text: "x".repeat(60) } as CanvasElement)).toHaveLength(28);
   });
});

describe("selectionMarkdown", () => {
   it("describes each element, its arrows and the visible area", () => {
      const md = selectionMarkdown(doc, selectedElements(doc, ["q", "a1", "t"]), visible);
      expect(md).toBe(`# Canvas selection

The user has 3 elements selected on the board. Positions and sizes are canvas px.

Visible area: x -100, y 0, w 1200, h 801

## \`q\` rect

- Label: "Session token?"
- Bounds: x 10, y 20, w 200, h 80
- Arrow \`a1\` label "asks" to \`n\` (note "Notes.md")
- Arrow \`a2\` from point x 5, y 300

## \`a1\` arrow

- Label: "asks"
- Bounds: x 210, y 50, w 190, h 20
- From: \`q\` (rect "Session token?")
- To: \`n\` (note "Notes.md")

## \`t\` text

- Text: "Pack the\\ntent"
- Bounds: x 0, y 300, w 90, h 50
`);
   });

   it("gives a file's path and says one element in the singular", () => {
      const md = selectionMarkdown(doc, selectedElements(doc, ["n"]), visible);
      expect(md).toContain("The user has 1 element selected");
      expect(md).toContain('- Name: "Notes.md"\n- Path: `notes/Notes.md`');
   });

   it("is sent as a Markdown file, UTF-8 safe", () => {
      const emoji = { ...doc.elements[0]!, label: "Zürich ✈" } as CanvasElement;
      const a = selectionAttachment({ version: 1, elements: [emoji] }, [emoji], visible);
      expect(a).toMatchObject({ type: "data", name: "canvas-selection.md", mime: "text/markdown" });
      if (a.type !== "data") throw new Error("not data");
      const text = new TextDecoder().decode(Uint8Array.from(atob(a.data), (c) => c.charCodeAt(0)));
      expect(text).toContain('- Label: "Zürich ✈"');
   });
});

describe("open subcanvas", () => {
   const sub: CanvasDoc = {
      version: 1,
      elements: [
         {
            ...base,
            id: "f",
            type: "frame",
            x: 400,
            y: 200,
            w: 240,
            h: 160,
            name: "Login flow",
            collapsed: true,
         },
         {
            ...base,
            id: "a",
            type: "rect",
            x: 420,
            y: 230,
            w: 100,
            h: 40,
            label: "Sign in",
            frameId: "f",
         },
         {
            ...base,
            id: "b",
            type: "rect",
            x: 900,
            y: 600,
            w: 100,
            h: 40,
            label: "Reset",
            frameId: "f",
         },
         { ...base, id: "plain", type: "frame", x: 0, y: 0, w: 100, h: 100, name: "Open" },
      ],
   };
   const view = { x: 400, y: 200, w: 800, h: 600 };

   it("finds only collapsed frames", () => {
      expect(openSubcanvas(sub, "f")?.id).toBe("f");
      expect(openSubcanvas(sub, "plain")).toBeNull();
      expect(openSubcanvas(sub, "a")).toBeNull();
      expect(openSubcanvas(sub, null)).toBeNull();
   });

   it("writes a selection inside it in local px, with `in`", () => {
      const f = openSubcanvas(sub, "f");
      const md = selectionMarkdown(sub, selectedElements(sub, ["a"]), view, f);
      expect(md).toContain('selected in the open subcanvas. Subcanvas `f` "Login flow" is open');
      expect(md).toContain('pass "in": "f"');
      expect(md).toContain("Visible area: x 0, y 0, w 800, h 600");
      expect(md).toContain("- Bounds: x 20, y 30, w 100, h 40");
   });

   it("writes the subcanvas when nothing is selected", () => {
      const md = subcanvasMarkdown(sub, openSubcanvas(sub, "f")!, view);
      expect(md).toBe(
         [
            "# Open subcanvas",
            "",
            'Subcanvas `f` "Login flow" is open: a collapsed frame shown in its own window over the board. The user sees only its elements, not the board. Positions and sizes are local to it (its top left is 0, 0): pass "in": "f" to canvas_get, canvas_view and canvas_edit.',
            "",
            "Elements: 2",
            "Visible area: x 0, y 0, w 800, h 600",
            "",
         ].join("\n"),
      );
   });
});
