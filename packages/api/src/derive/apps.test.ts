import { describe, expect, it } from "vitest";
import type { AppDef, Event, EventKind } from "../generated";
import { appsOf, stepApps } from "./apps";

let seq = 0;
const ev = (kind: EventKind, ts_ms = 0): Event => ({
   v: 1,
   seq: seq++,
   session_id: "s",
   thread_id: null,
   ts_ms,
   kind,
});
const def = (id: string, command: string | null = "npm run dev"): AppDef => ({
   id,
   name: id,
   command,
   folder: { type: "session", path: id },
   port: null,
   env: {},
});

describe("appsOf", () => {
   it("keeps first-defined order; a redefinition replaces in place, newest wins", () => {
      const apps = appsOf([
         ev({ type: "AppDefined", app: def("todo"), created: true }, 10),
         ev({ type: "AppDefined", app: def("docs", null), created: true }, 20),
         ev({ type: "AppDefined", app: def("todo", "bun dev"), created: false }, 30),
      ]);
      expect(apps.map((a) => [a.def.id, a.def.command, a.created])).toEqual([
         ["todo", "bun dev", 10],
         ["docs", null, 20],
      ]);
   });

   it("drops a removed App; defining it again adds it at the end", () => {
      const apps = appsOf([
         ev({ type: "AppDefined", app: def("a"), created: true }, 1),
         ev({ type: "AppDefined", app: def("b"), created: true }, 2),
         ev({ type: "AppRemoved", id: "a" }),
         ev({ type: "AppDefined", app: def("a"), created: true }, 5),
      ]);
      expect(apps.map((a) => [a.def.id, a.created])).toEqual([
         ["b", 2],
         ["a", 5],
      ]);
   });

   it("an old log without `created` (or with false) never counts as created", () => {
      const apps = appsOf([ev({ type: "AppDefined", app: def("a") }, 9)]);
      expect(apps[0]!.created).toBe(0);
   });

   it("returns the same list for Events that change nothing", () => {
      const list = appsOf([ev({ type: "AppDefined", app: def("a"), created: true })]);
      expect(stepApps(list, ev({ type: "AppRemoved", id: "zz" }))).toBe(list);
      expect(stepApps(list, ev({ type: "SessionArchived", archived: true }))).toBe(list);
   });
});
