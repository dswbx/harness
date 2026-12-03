import { applyStatePatch, type StatePatchOp } from "@harness/api";
import { buildSrcdoc, HTML_CSP, themeCss } from "@harness/frontend-kit/htmlFrame";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import {
   isVisible,
   repeatScopes,
   resolveNode,
   resolveValue,
   runActions,
   stackClasses,
   tableRows,
} from "./RenderUi";
import { JS_LIMIT_MS, loadJs, runJs, setJsLimit } from "./sandbox";
import { calculatorExample, components, formatErrors, renderUiSchema, shortError } from "./tools";

describe("render_ui binding", () => {
   const state = {
      quiz: {
         answers: { q1: "a", q2: "b" },
         results: { q1: true, q2: false, q3: true },
         points: [1, 2, "3"],
      },
   };
   it("resolves $state, $template and $computed", () => {
      expect(resolveValue({ $state: "/quiz/answers/q1" }, state)).toBe("a");
      expect(
         resolveValue({ $template: "Q1: ${/quiz/answers/q1}, Q9: ${/quiz/answers/q9}" }, state),
      ).toBe("Q1: a, Q9: ");
      expect(
         resolveValue(
            { $computed: "count", args: { values: { $state: "/quiz/results" }, eq: true } },
            state,
         ),
      ).toBe(2);
      expect(
         resolveValue(
            { $computed: "count", args: { values: { $state: "/quiz/results" }, eq: false } },
            state,
         ),
      ).toBe(1);
      expect(
         resolveValue(
            { $computed: "length", args: { values: { $state: "/quiz/answers" } } },
            state,
         ),
      ).toBe(2);
      expect(
         resolveValue({ $computed: "sum", args: { values: { $state: "/quiz/points" } } }, state),
      ).toBe(6);
      expect(
         resolveValue({ $computed: "length", args: { values: { $state: "/missing" } } }, state),
      ).toBe(0);
   });
   it("evaluates json-render visibility conditions", () => {
      expect(isVisible(undefined, state)).toBe(true);
      expect(isVisible({ $state: "/quiz/answers/q1" }, state)).toBe(true);
      expect(isVisible({ $state: "/quiz/answers/q9" }, state)).toBe(false);
      expect(isVisible({ $state: "/quiz/answers/q9", not: true }, state)).toBe(true);
      expect(isVisible({ $state: "/quiz/answers/q2", eq: "b" }, state)).toBe(true);
      expect(isVisible({ $state: "/quiz/answers/q2", neq: "b" }, state)).toBe(false);
      expect(
         isVisible(
            { $and: [{ $state: "/quiz/results/q1" }, { $state: "/quiz/results/q2" }] },
            state,
         ),
      ).toBe(false);
      expect(
         isVisible(
            { $or: [{ $state: "/quiz/results/q1" }, { $state: "/quiz/results/q2" }] },
            state,
         ),
      ).toBe(true);
      expect(isVisible({ $state: "/quiz/points" }, state)).toBe(true);
   });
   it("binds $bindState props to their path", () => {
      const n = resolveNode(
         { type: "Choice", props: { value: { $bindState: "/quiz/answers/q2" }, options: [] } },
         state,
      );
      expect([n.props.value, n.bindings]).toEqual(["b", { value: "/quiz/answers/q2" }]);
   });
   it("runs state actions as one patch, then messages", async () => {
      const patches: StatePatchOp[][] = [];
      const sent: string[] = [];
      await runActions(
         [
            {
               action: "setState",
               params: { statePath: "/a", value: { $state: "/quiz/answers/q1" } },
            },
            { action: "pushState", params: { statePath: "/log", value: 1 } },
            { action: "removeState", params: { statePath: "/quiz/answers", index: 0 } },
            {
               action: "sendMessage",
               params: { text: { $template: "Answer: ${/quiz/answers/q1}" } },
            },
         ],
         {
            state,
            patch: async (ops) => void patches.push(ops),
            send: async (t) => void sent.push(t),
         },
      );
      expect(patches).toEqual([
         [
            { op: "replace", path: "/a", value: "a" },
            { op: "add", path: "/log", value: [] },
            { op: "add", path: "/log/-", value: 1 },
            { op: "remove", path: "/quiz/answers/0" },
         ],
      ]);
      expect(sent).toEqual(["Answer: a"]);
   });
   it("every gallery example is valid render_ui input", () => {
      for (const [name, c] of Object.entries(components)) {
         expect(renderUiSchema.validate({ root: c.example.node }).valid, name).toBe(true);
      }
   });
});

describe("render_ui Repeat (json-render's repeat scope)", () => {
   const state = {
      tickets: [
         { id: "T-1", title: "Refund", priority: "high", done: false },
         { id: "T-2", title: "Email", priority: "low", done: true },
      ],
   };
   const repeat = {
      type: "Repeat" as const,
      props: { items: { $state: "/tickets" } },
      children: [],
   };
   const scopes = repeatScopes(repeat, state);
   it("gives one scope per item, with the item's state path", () => {
      expect(scopes.map((s) => [s.index, s.path])).toEqual([
         [0, "/tickets/0"],
         [1, "/tickets/1"],
      ]);
      expect(repeatScopes({ ...repeat, props: { items: { $state: "/missing" } } }, state)).toEqual(
         [],
      );
      // Nested: an item field of the outer item.
      expect(
         repeatScopes({ ...repeat, props: { items: { $item: "tags" } } }, state, {
            item: { tags: ["a"] },
            index: 3,
            path: "/x/3",
         }),
      ).toEqual([{ item: "a", index: 0, path: "/x/3/tags/0" }]);
   });
   it("reads item fields and the index in props and templates", () => {
      const s = scopes[1];
      expect(resolveValue({ $item: "title" }, state, s)).toBe("Email");
      expect(resolveValue({ $item: "" }, state, s)).toEqual(state.tickets[1]);
      expect(resolveValue({ $index: true }, state, s)).toBe(1);
      expect(resolveValue({ $template: "${id}: ${title} of ${/tickets/0/id}" }, state, s)).toBe(
         "T-2: Email of T-1",
      );
      expect(resolveValue({ $item: "title" }, state)).toBeUndefined();
      const n = resolveNode({ type: "Text", props: { text: { $item: "title" } } }, state, s);
      expect(n.props).toEqual({ text: "Email" });
   });
   it("binds $bindItem to the item's path", () => {
      const n = resolveNode(
         { type: "Checkbox", props: { label: "Done", value: { $bindItem: "done" } } },
         state,
         scopes[0],
      );
      expect([n.props.value, n.bindings]).toEqual([false, { value: "/tickets/0/done" }]);
      // Outside a Repeat it binds nothing.
      expect(
         resolveNode(
            { type: "Checkbox", props: { label: "Done", value: { $bindItem: "done" } } },
            state,
         ).bindings,
      ).toEqual({});
   });
   it("evaluates visible on item fields and the index", () => {
      expect(scopes.map((s) => isVisible({ $item: "priority", eq: "high" }, state, s))).toEqual([
         true,
         false,
      ]);
      expect(scopes.map((s) => isVisible({ $item: "done" }, state, s))).toEqual([false, true]);
      expect(scopes.map((s) => isVisible({ $index: true, neq: 0 }, state, s))).toEqual([
         false,
         true,
      ]);
   });
   it("runs actions on the item: $item paths and $index indexes", async () => {
      const patches: StatePatchOp[][] = [];
      await runActions(
         [
            { action: "setState", params: { statePath: { $item: "done" }, value: true } },
            { action: "removeState", params: { statePath: "/tickets", index: { $index: true } } },
         ],
         { state, patch: async (ops) => void patches.push(ops), send: async () => {} },
         scopes[1],
      );
      expect(patches).toEqual([
         [
            { op: "replace", path: "/tickets/1/done", value: true },
            { op: "remove", path: "/tickets/1" },
         ],
      ]);
   });
});

describe("render_ui Table and Stack", () => {
   const rows = [
      ["b", { text: "**9**", tone: "success" }],
      { cells: ["a", { text: "10", mono: true }], tone: "error" },
      ["c", "2"],
   ];
   it("filters and sorts on the cell text, keeping row tones", () => {
      expect(tableRows(rows, "", { col: 1, desc: false }).map((r) => r.cells[0])).toEqual([
         "c",
         "b",
         "a",
      ]);
      expect(tableRows(rows, "", { col: 0, desc: true }).map((r) => [r.cells[0], r.tone])).toEqual([
         ["c", undefined],
         ["b", undefined],
         ["a", "error"],
      ]);
      expect(tableRows(rows, "10", null).map((r) => r.cells[0])).toEqual(["a"]);
   });
   it("keeps the old Stack layout by default", () => {
      const same = (a: string | null, b: string) =>
         expect(a?.split(" ").sort()).toEqual(b.split(" ").sort());
      same(stackClasses({}, "Card").box, "flex min-w-0 flex-col gap-3");
      const row = stackClasses({ direction: "horizontal" }, "Card");
      same(row.box, "flex min-w-0 flex-row flex-wrap items-center gap-3");
      same(row.cell, "flex min-w-48 flex-1 basis-0 flex-col self-stretch [&>*]:flex-1");
      expect(stackClasses({ direction: "horizontal" }, "Badge").cell).toBeNull();
   });
   it("applies align, justify, wrap and fill", () => {
      const p = {
         direction: "horizontal",
         align: "start",
         justify: "between",
         wrap: false,
      } as const;
      const { box, cell } = stackClasses(p, "Card");
      expect(box.split(" ")).toEqual(
         expect.arrayContaining(["items-start", "justify-between", "flex-nowrap"]),
      );
      expect(cell?.split(" ")).toEqual(expect.arrayContaining(["min-w-0"]));
      expect(cell).not.toContain("self-stretch");
      expect(stackClasses({ ...p, fill: false }, "Card").cell).toBeNull();
      expect(stackClasses({ align: "center" }, "Card").box.split(" ")).toContain("items-center");
   });
   it("accepts old and new Table rows, and Repeat bindings, in the schema", () => {
      const ok = (root: unknown) => renderUiSchema.validate({ root }).valid;
      expect(
         ok({
            type: "Table",
            props: {
               columns: ["A"],
               rows: [["x"], { cells: [{ text: "y", tone: "error" }], tone: "warning" }],
            },
         }),
      ).toBe(true);
      expect(ok({ type: "Table", props: { columns: ["A"], rows: [[{ tone: "error" }]] } })).toBe(
         false,
      );
      expect(
         ok({
            type: "Repeat",
            props: { items: { $state: "/t" } },
            children: [
               {
                  type: "Checkbox",
                  props: { label: { $item: "title" }, value: { $bindItem: "done" } },
                  visible: { $index: true, eq: 0 },
               },
            ],
         }),
      ).toBe(true);
      expect(
         ok({
            type: "Button",
            props: { label: "x" },
            on: {
               press: {
                  action: "removeState",
                  params: { statePath: { $item: "" }, index: { $index: true } },
               },
            },
         }),
      ).toBe(true);
      expect(
         ok({
            type: "Button",
            props: { label: "x" },
            on: {
               press: { action: "setState", params: { statePath: { $index: true }, value: 1 } },
            },
         }),
      ).toBe(false);
   });
});

describe("render_ui JavaScript (sandboxed)", () => {
   // The time limit is for endless loops; a loaded machine must not fail normal runs on it.
   beforeEach(() => setJsLimit(5000));
   afterEach(() => setJsLimit());
   it("evaluates $js against the state, without host globals", async () => {
      await loadJs();
      expect(resolveValue({ $js: "state.a * 2" }, { a: 21 })).toBe(42);
      expect(resolveValue({ $js: "const x = state.a; return { x };" }, { a: 1 })).toEqual({ x: 1 });
      expect(runJs("typeof fetch + typeof window + typeof setTimeout", {})).toEqual({
         value: "undefinedundefinedundefined",
      });
      expect(runJs("nope(", {})).toMatchObject({ error: expect.stringContaining("SyntaxError") });
   });
   it("interrupts an endless loop at the production limit", async () => {
      await loadJs();
      setJsLimit();
      expect(JS_LIMIT_MS).toBe(50);
      const t0 = performance.now();
      expect(runJs("(() => { while (true) {} })()", {})).toMatchObject({
         error: expect.stringContaining("interrupted"),
      });
      // Stopped by the limit, not left running.
      expect(performance.now() - t0).toBeLessThan(2000);
   });
   it("runs a calculator: each press builds on the last, = evaluates", async () => {
      let state: unknown = { calc: { expr: "" } };
      const patch = async (ops: StatePatchOp[]) => void (state = applyStatePatch(state, ops));
      const keys = Object.fromEntries(
         calculatorExample().children[1].children!.map((k) => [k.props.label, k.on.press]),
      );
      const press = (...ls: string[]) =>
         Promise.all(
            ls.map(async (l) => runActions(keys[l], { state, patch, send: async () => {} })),
         );
      for (const l of ["1", "2", "+", "3", "×", "4", "="]) await press(l);
      expect(state).toEqual({ calc: { expr: "24" } });
      for (const l of ["⌫", "%"]) await press(l);
      expect(state).toEqual({ calc: { expr: "0.02" } });
      for (const l of ["AC", "÷", "="]) await press(l);
      expect(state).toEqual({ calc: { expr: "Error" } });
   });
   it("a failing js action changes nothing and reports", async () => {
      const patches: StatePatchOp[][] = [];
      const errors: string[] = [];
      await runActions(
         [
            { action: "setState", params: { statePath: "/a", value: 1 } },
            { action: "js", params: { statePath: "/b", code: "state.x.y" } },
         ],
         {
            state: {},
            patch: async (ops) => void patches.push(ops),
            send: async () => {},
            onError: (m) => void errors.push(m),
         },
      );
      expect(patches).toEqual([]);
      expect(errors[0]).toContain("TypeError");
   });
});

describe("render_ui Html", () => {
   it("accepts an Html node and rejects children or a missing html", () => {
      const ok = { root: { type: "Html", props: { html: "<svg></svg>", height: 200 } } };
      expect(renderUiSchema.validate(ok).valid).toBe(true);
      const kids = { root: { type: "Html", props: { html: "x" }, children: [ok.root] } };
      expect(renderUiSchema.validate(kids).valid).toBe(false);
      expect(renderUiSchema.validate({ root: { type: "Html", props: {} } }).valid).toBe(false);
   });
   it("builds a frame document with CSP, theme, state and bridge first", () => {
      const doc = buildSrcdoc(
         "<!doctype html><html><body class='x'><p>hi</p></body></html>",
         ":root { --foreground: red; }",
         { a: "</script>" },
      );
      expect(doc).toContain(`content="${HTML_CSP}"`);
      expect(doc).toContain("--foreground: red;");
      expect(doc).toContain("\\u003c/script>");
      expect(doc.indexOf("window.harness")).toBeLessThan(doc.indexOf("<p>hi</p>"));
      expect(doc.match(/<body/g)).toHaveLength(1);
   });
   it("reads the theme tokens into a :root block", () => {
      const css = themeCss((n) => (n === "--primary" ? " oklch(0.2 0 0) " : ""), "dark");
      expect(css).toBe(":root { --primary: oklch(0.2 0 0); color-scheme: dark; }");
   });
});

describe("render_ui validation errors", () => {
   it("names the path and the node type", () => {
      const input = {
         root: {
            type: "Stack",
            children: [
               { type: "Text", props: { text: "x" } },
               { type: "Text", props: { text: "y" } },
               { type: "Accordion", props: {} },
            ],
         },
      };
      const r = renderUiSchema.validate(input);
      expect(r.valid).toBe(false);
      const errors = formatErrors(r.errors, input);
      expect(errors.length).toBeLessThanOrEqual(6);
      expect(errors.some((e) => e.startsWith("/root/children/2 (Accordion)"))).toBe(true);
      const paths = errors.map((e) => e.split(":")[0]);
      expect(new Set(paths).size).toBe(paths.length);
   });
   it("caps at 5 errors", () => {
      const errs = Array.from({ length: 8 }, (_, i) => ({
         instanceLocation: `#/a/${i}`,
         error: "bad",
      }));
      const out = formatErrors(errs, {});
      expect(out).toHaveLength(6);
      expect(out[5]).toBe("(3 more)");
      expect(out[0]).toBe("/a/0: bad");
   });
});

describe("shortError", () => {
   it("cuts enum lists; names the bad type only at a type path", () => {
      expect(shortError('/root/type (Diagram): Expected enum: ["Stack","Card"]')).toBe(
         '/root/type: "Diagram" is not a known component type',
      );
      expect(shortError('/root/props/variant (Badge): Expected enum: ["a","b"]')).toBe(
         "/root/props/variant (Badge): not an allowed value",
      );
      expect(shortError("/root/props (Card): missing title")).toBe(
         "/root/props (Card): missing title",
      );
   });
});
