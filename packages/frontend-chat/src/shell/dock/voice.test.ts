import { describe, expect, it } from "vitest";
import { defaultLayout, expand, type Layout, move, show } from "./model";
import { layoutActions } from "./voice";

const base: Layout = {
   ...defaultLayout(),
   zones: {
      leftTop: ["changes"],
      leftBottom: ["artifacts"],
      bottomLeft: ["terminal"],
      bottomRight: [],
      rightBottom: ["files"],
      rightTop: ["tasks"],
   },
};
const LABELS: Record<string, string> = { changes: "Changes", files: "Files", tasks: "Tasks" };
const actions = (a: Layout, b: Layout) =>
   layoutActions(a, b, (id) => LABELS[id] ?? id).map(
      (x) => x.text ?? `${x.kind} ${x.target?.label}`,
   );

describe("layoutActions", () => {
   it("names the panels opened and closed (a zone switching panels is both)", () => {
      const a = show(base, "files");
      expect(actions(base, a)).toEqual(["panel.open Files"]);
      const b = show(show(a, "changes"), "tasks");
      expect(actions(a, b)).toEqual(["panel.open Changes", "panel.open Tasks"]);
      expect(actions(b, show(base, "changes"))).toEqual([
         'closed panel "Files"',
         'closed panel "Tasks"',
      ]);
   });

   it("names a moved, expanded and restored panel; sizes are no action", () => {
      const a = show(base, "files");
      expect(actions(a, move(a, "files", "leftBottom"))).toEqual([
         'moved panel "Files" to left bottom',
      ]);
      const big = expand(a, "files");
      expect(actions(a, big)).toEqual(['expanded panel "Files"']);
      expect(actions(big, a)).toEqual(['restored panel "Files" to its size']);
      expect(actions(a, { ...a, sizes: { ...a.sizes, left: 400 } })).toEqual([]);
   });
});
