import { existsSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";
import {
   apiEntryViolation,
   apiViolation,
   appViolation,
   canvasLayerViolation,
   importedNames,
   importSpecs,
   importViolation,
   kitViolation,
   knownDuplicates,
   layerViolation,
   leaks,
   PORTABLE_FILES,
   portableViolation,
   stripComments,
   uiViolation,
   usesWebStorage,
} from "./boundaries";

describe("layerViolation", () => {
   it("keeps shell/ out of features, state, panels and lib", () => {
      for (const f of ["features/a/B.tsx", "state/reducer.ts", "panels/P.tsx", "lib/time.ts"])
         expect(layerViolation(f, "shell/View"), f).not.toBeNull();
   });

   it("keeps features/ out of state, panels and lib", () => {
      for (const f of ["state/reducer.ts", "panels/P.tsx", "lib/time.ts"])
         expect(layerViolation(f, "features/a/b"), f).not.toBeNull();
   });

   it("allows the downward and sideways imports", () => {
      expect(layerViolation("shell/View.tsx", "features/a/b")).toBeNull();
      expect(layerViolation("shell/View.tsx", "state/reducer")).toBeNull();
      expect(layerViolation("features/a/B.tsx", "features/c/d")).toBeNull();
      expect(layerViolation("features/a/B.tsx", "state/reducer")).toBeNull();
      expect(layerViolation("features/a/B.tsx", "panels/PanelHeader")).toBeNull();
      expect(layerViolation("features/a/B.tsx", "lib/time")).toBeNull();
      expect(layerViolation("panels/P.tsx", "lib/time")).toBeNull();
      expect(layerViolation("state/reducer.ts", "lib/time")).toBeNull();
      expect(layerViolation("index.ts", "shell/View")).toBeNull();
   });
});

describe("canvasLayerViolation", () => {
   it("keeps doc/ free of the rest of the package", () => {
      for (const t of [
         "store",
         "notes",
         "tools",
         "board/board",
         "elements/nodes",
         "view/BoardView",
      ])
         expect(canvasLayerViolation("doc/ops.ts", t), t).not.toBeNull();
      expect(canvasLayerViolation("doc/ops.ts", "doc/schema")).toBeNull();
   });

   it("keeps store, notes, board/ and agent/ out of view/", () => {
      for (const f of ["store.ts", "notes.ts", "board/board.ts", "agent/edit.ts"])
         expect(canvasLayerViolation(f, "view/BoardView"), f).not.toBeNull();
   });

   it("rejects upward and sideways imports", () => {
      expect(canvasLayerViolation("store.ts", "board/board")).not.toBeNull();
      expect(canvasLayerViolation("notes.ts", "store")).not.toBeNull();
      expect(canvasLayerViolation("board/board.ts", "elements/nodes")).not.toBeNull();
      expect(canvasLayerViolation("agent/edit.ts", "chat/receipts")).not.toBeNull();
      expect(canvasLayerViolation("chat/Chats.tsx", "side/SideChats")).not.toBeNull();
      expect(canvasLayerViolation("side/nearby.ts", "finder/search")).not.toBeNull();
      expect(canvasLayerViolation("finder/Finder.tsx", "side/SideChats")).not.toBeNull();
   });

   it("allows downward imports and the root files above all", () => {
      expect(canvasLayerViolation("store.ts", "doc/ops")).toBeNull();
      expect(canvasLayerViolation("store.ts", "notes")).toBeNull();
      expect(canvasLayerViolation("index.ts", "../manifest.json")).toBeNull();
      expect(canvasLayerViolation("board/board.ts", "store")).toBeNull();
      expect(canvasLayerViolation("elements/nodes.tsx", "board/board")).toBeNull();
      expect(canvasLayerViolation("agent/StaticBoard.tsx", "elements/FileCard")).toBeNull();
      expect(canvasLayerViolation("side/PinChat.tsx", "chat/ReceiptRow")).toBeNull();
      expect(canvasLayerViolation("view/BoardView.tsx", "side/SideChats")).toBeNull();
      expect(canvasLayerViolation("View.tsx", "view/BoardView")).toBeNull();
      expect(canvasLayerViolation("index.ts", "agent/Request")).toBeNull();
      expect(canvasLayerViolation("view/BoardView.tsx", "View")).not.toBeNull();
   });
});

describe("apiViolation", () => {
   it("rejects the kit and every Frontend, allows the rest", () => {
      for (const s of ["@harness/frontend-kit", "@harness/frontend-chat/src/x"])
         expect(apiViolation(s), s).not.toBeNull();
      for (const s of ["@harness/ui", "react", "./x"]) expect(apiViolation(s), s).toBeNull();
   });
});

describe("apiEntryViolation", () => {
   it("rejects the mock, allows the rest", () => {
      for (const s of ["./mock", "./mock/mock", "./mock/index"])
         expect(apiEntryViolation(s), s).not.toBeNull();
      for (const s of ["./client/client", "./mockery", "./generated"])
         expect(apiEntryViolation(s), s).toBeNull();
   });
});

describe("importViolation: @harness/api subpaths", () => {
   it("rejects @harness/api/mock in Frontend source", () => {
      expect(importViolation("@harness/api/mock", "/r/src/a.ts", "/r", new Set())).not.toBeNull();
      expect(importViolation("@harness/api", "/r/src/a.ts", "/r", new Set())).toBeNull();
   });
});

describe("kitViolation", () => {
   it("rejects every Frontend package, the kit's own entries too", () => {
      for (const s of [
         "@harness/frontend-chat",
         "@harness/frontend-canvas/src/x",
         "@harness/frontend-kit/prompt",
      ])
         expect(kitViolation(s), s).not.toBeNull();
   });
   it("allows the rest", () => {
      for (const s of ["@harness/api", "@harness/ui", "react", "./x", "lucide-react"])
         expect(kitViolation(s), s).toBeNull();
   });
});

describe("uiViolation", () => {
   it("rejects @harness/api and Frontends", () => {
      for (const s of ["@harness/api", "@harness/api/x", "@harness/frontend-chat"])
         expect(uiViolation(s), s).not.toBeNull();
   });

   it("allows everything else", () => {
      for (const s of ["react", "./a", "@radix-ui/react-slot", "@harness/ui"])
         expect(uiViolation(s), s).toBeNull();
   });
});

describe("importedNames", () => {
   it("reads the names each import takes", () => {
      const src = `import { frontend } from "a";\nimport type { T, type U as V } from "b";\nimport def, { x as y } from "c";\nimport * as ns from "d";\nexport * from "e";\nexport { z } from "f";\nimport "g";\nconst m = await import("h");\nimport {\n  p,\n  q,\n} from "i";\n`;
      expect(importedNames(src)).toEqual([
         ["a", ["frontend"]],
         ["b", ["T", "U"]],
         ["c", ["x", "default"]],
         ["d", ["*"]],
         ["e", ["*"]],
         ["f", ["z"]],
         ["g", []],
         ["h", null],
         ["i", ["p", "q"]],
      ]);
   });
});

describe("appViolation", () => {
   const repo = "/repo";
   const f = "/repo/app/src/a/b.tsx";
   const check = (spec: string, names: string[] | null) => appViolation(spec, names, f, repo);

   it("allows the frontend object from a root entry, and anything not a Frontend", () => {
      expect(check("@harness/frontend-chat", ["frontend"])).toBeNull();
      expect(check("@harness/frontend-chat", [])).toBeNull();
      expect(check("@harness/api", ["Event"])).toBeNull();
      expect(check("@harness/frontend-kit/markdown", ["Markdown"])).toBeNull();
      expect(check("../c", ["x"])).toBeNull();
      expect(check("../../../vite.config", ["x"])).toBeNull();
   });

   it("rejects other names, deep paths and relative paths into packages/", () => {
      expect(check("@harness/frontend-chat", ["frontend", "RenderUiGallery"])).not.toBeNull();
      expect(check("@harness/frontend-chat", ["default"])).not.toBeNull();
      expect(check("@harness/frontend-chat", ["*"])).not.toBeNull();
      expect(check("@harness/frontend-chat", null)).not.toBeNull();
      expect(check("@harness/frontend-chat/src/x", ["frontend"])).not.toBeNull();
      expect(check("@harness/frontend-kit", ["x"])).not.toBeNull();
      expect(check("../../../packages/frontend-chat/src/f.jsonl?raw", ["default"])).not.toBeNull();
      expect(check("../../../packages/ui/src/index", ["x"])).not.toBeNull();
   });
});

const root = "/repo/packages/frontend-x";
const file = `${root}/src/a/b.tsx`;
const declared = new Set(["lucide-react", "@lexical/react"]);
const check = (spec: string) => importViolation(spec, file, root, declared);

describe("importViolation", () => {
   it("allows own files, @harness/api, @harness/ui, react and declared deps", () => {
      for (const s of [
         "./c",
         "../d",
         "@harness/api",
         "@harness/ui",
         "@harness/frontend-kit/markdown",
         "react",
         "react-dom",
         "react/jsx-runtime",
         "lucide-react",
         "@lexical/react/LexicalComposer",
      ])
         expect(check(s), s).toBeNull();
   });

   it("rejects another Frontend, deep paths and declared ones too", () => {
      const withChat = new Set([...declared, "@harness/frontend-chat"]);
      for (const s of [
         "@harness/frontend-chat",
         "@harness/frontend-chat/src/features/markdown/Markdown",
         "@harness/frontend-inspector/src/View",
      ])
         expect(importViolation(s, file, root, withChat), s).not.toBeNull();
   });

   it("rejects everything else", () => {
      for (const s of [
         "../../../x/y",
         "@tauri-apps/api/core",
         "@harness/app",
         "@harness/frontend-chat",
         "node:fs",
         "undeclared",
         "@lexical/other",
      ])
         expect(check(s), s).not.toBeNull();
   });
});

describe("importSpecs", () => {
   it("finds imports, re-exports and dynamic imports, not prose", () => {
      const src = `import a from "x";\nimport {\n  b,\n} from "y";\nexport * from "z";\nimport "w";\nconst m = await import("v");\nconst t = "read from \\"nowhere\\"";\n// import q from "commented";\n`;
      expect(importSpecs(src)).toEqual(["x", "y", "z", "w", "v"]);
   });
});

describe("leaks", () => {
   it("flags raw payload reads and Agent names in code", () => {
      expect(leaks("const p = call.rawInput.plan;")).toEqual([[1, "reads rawInput"]]);
      expect(leaks("x = k.raw_output;")).toEqual([[1, "reads raw_output"]]);
      expect(leaks('if (id === "Codex") {}')).toEqual([[1, "names an Agent"]]);
   });

   it("flags reads of rawInput/rawOutput through casts, arguments and checks", () => {
      expect(leaks("const q = (tool.rawInput as { query?: unknown })?.query;")).toEqual([
         [1, "reads rawInput"],
      ]);
      expect(leaks("Array.isArray(tool.rawOutput)")).toEqual([[1, "reads rawOutput"]]);
      expect(leaks("commandOf(tool.rawInput, tool.title)")).toEqual([[1, "reads rawInput"]]);
      expect(leaks("const cmd = (rawInput as { command?: unknown } | null)?.command;")).toEqual([
         [1, "reads rawInput"],
      ]);
      expect(leaks("present(tool.rawOutput)")).toEqual([[1, "reads rawOutput"]]);
   });

   it("flags the mcp__ tool-title convention", () => {
      expect(leaks('title.startsWith("mcp__")')).toEqual([
         [1, "parses an Agent's MCP tool-title convention"],
      ]);
   });

   it("does not flag defining rawInput/rawOutput", () => {
      expect(leaks("rawInput: unknown;\nrawOutput?: unknown;")).toEqual([]);
      expect(leaks("function f(rawInput: unknown, title: string) {}")).toEqual([]);
      expect(leaks("const { rawInput, rawOutput } = x;")).toEqual([]);
      expect(leaks("const { rawInput,\n rawOutput } = x;")).toEqual([]);
   });

   it("ignores comments", () => {
      expect(leaks("// Claude Code has /btw\nconst a = 1; // codex too")).toEqual([]);
      expect(leaks("/* rawInput.plan\n claude */ const a = 1; // mcp__x")).toEqual([]);
      expect(stripComments("a /* x\ny */ b")).toBe("a \n b");
   });
});

describe("portableViolation", () => {
   it("keeps portable modules free of React and state/", () => {
      const f = "features/prRefs/prMenu.ts";
      expect(portableViolation(f, "@harness/api")).toBeNull();
      expect(portableViolation(f, "./prChip")).toBeNull();
      expect(portableViolation(f, "../../lib/time")).toBeNull();
      expect(portableViolation(f, "react")).not.toBeNull();
      expect(portableViolation(f, "react/jsx-runtime")).not.toBeNull();
      expect(portableViolation(f, "../../state/reducer")).not.toBeNull();
   });
   it("lists only existing files", () => {
      for (const f of PORTABLE_FILES) expect(existsSync(resolve("packages", f))).toBe(true);
   });
});

describe("usesWebStorage", () => {
   it("flags direct localStorage / sessionStorage use", () => {
      expect(usesWebStorage('localStorage.getItem("k")')).toBe(true);
      expect(usesWebStorage("globalThis.localStorage")).toBe(true);
      expect(usesWebStorage('vi.stubGlobal("sessionStorage", s)')).toBe(true);
   });
   it("ignores comments and a name in a string list", () => {
      expect(usesWebStorage("// kept in localStorage\nconst a = 1;")).toBe(false);
      expect(usesWebStorage("/** localStorage key */ const a = 1;")).toBe(false);
      expect(usesWebStorage('grep "sqlite|localStorage|sessionStorage|indexedDB"')).toBe(false);
   });
});

describe("knownDuplicates", () => {
   const app = "app/src/x.ts";
   it("flags the inline error-text ternary in its variants", () => {
      for (const src of [
         "setError(e instanceof Error ? e.message : String(e));",
         'x(err instanceof Error ? err.message : typeof err === "string" ? err : JSON.stringify(err))',
      ])
         expect(knownDuplicates(src, app)).toHaveLength(1);
   });
   it("allows other uses of instanceof Error", () => {
      expect(knownDuplicates("if (r instanceof Error) fail(r);", app)).toEqual([]);
      expect(knownDuplicates("e instanceof Error ? e : new Error(String(e))", app)).toEqual([]);
   });
   it("flags a local definition of a helper with a home, not in the home", () => {
      expect(knownDuplicates("const basename = (p: string) => p;", app)).toHaveLength(1);
      expect(knownDuplicates("function baseName(p: string) {}", app)).toHaveLength(1);
      expect(knownDuplicates("export function relativeTime(ms: number) {}", app)).toHaveLength(1);
      expect(knownDuplicates("const errText = (e: unknown) => '';", app)).toHaveLength(1);
      const home = "packages/api/src/derive/paths.ts";
      expect(knownDuplicates("export const baseName = (p: string) => p;", home)).toEqual([]);
   });
   it("ignores comments, calls and imports", () => {
      expect(knownDuplicates("// function basename(p) {}", app)).toEqual([]);
      expect(knownDuplicates("const n = baseName(p);", app)).toEqual([]);
      expect(knownDuplicates('import { baseName } from "@harness/api";', app)).toEqual([]);
   });
});
