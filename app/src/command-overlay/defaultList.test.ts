import { describe, expect, it } from "vitest";
import { defaultList, type ListSource, queryList } from "./defaultList";
import { command, hit, session } from "./testData";

const src = (o: Partial<ListSource> = {}): ListSource => ({
   sessions: [],
   current: null,
   panels: [],
   commands: [],
   recent: [],
   hits: [],
   ...o,
});
const keys = (gs: ReturnType<typeof defaultList>) =>
   gs.map((g) => `${g.id}: ${g.items.map((i) => i.key).join(" ")}`);

describe("defaultList", () => {
   const sessions = [
      session("idle-old", { updated_ms: 1 }),
      session("run", { status: "working", updated_ms: 5 }),
      session("wait-old", { status: "needs_attention", updated_ms: 2 }),
      session("idle-new", { updated_ms: 9 }),
      session("wait-new", { status: "needs_attention", updated_ms: 8 }),
      session("gone", { archived: true, status: "needs_attention", updated_ms: 99 }),
      session("draft", { unused: true, quick: true, updated_ms: 99 }),
   ];
   const current = sessions[3]!;
   const commands = [command("new-session"), command("settings"), command("back")];

   it("needs you, running, recent, this Session's panels, recent Commands", () => {
      const gs = defaultList(
         src({
            sessions,
            current,
            panels: [{ id: "files", title: "Files" }],
            commands,
            recent: ["back", "unknown", "settings"],
         }),
      );
      expect(keys(gs)).toEqual([
         "needs: session:wait-new session:wait-old",
         "running: session:run",
         "recent: session:idle-new session:idle-old",
         "panels: panel:files",
         "commands: command:back command:settings",
      ]);
      expect(gs.map((g) => g.heading)).toEqual([
         "Needs you",
         "Running",
         "Recent",
         "Panels in this session",
         "Commands",
      ]);
   });

   it("no recent Commands: all of them; no Session shown: no panels; empty groups go", () => {
      const gs = defaultList(src({ commands, panels: [{ id: "files", title: "Files" }] }));
      expect(keys(gs)).toEqual(["commands: command:new-session command:settings command:back"]);
   });

   it("recent holds at most eight Sessions, all of them with @", () => {
      const many = Array.from({ length: 12 }, (_, i) => session(`s${i}`, { updated_ms: i }));
      expect(defaultList(src({ sessions: many }))[0]!.items).toHaveLength(8);
      expect(defaultList(src({ sessions: many }), "sessions")[0]!.items).toHaveLength(12);
   });

   it("a prefix alone lists its scope only", () => {
      const s = src({ sessions, current, panels: [{ id: "files", title: "Files" }], commands });
      expect(defaultList(s, "commands").map((g) => g.id)).toEqual(["commands"]);
      expect(defaultList(s, "panels").map((g) => g.id)).toEqual(["panels"]);
      expect(defaultList(s, "messages")).toEqual([]);
   });
});

describe("queryList", () => {
   const s = src({
      sessions: [
         session("a", { title: "Agent apps port mapping" }),
         session("b", { title: "Release notes", folder: "/work/port-tools" }),
      ],
      current: session("a"),
      panels: [{ id: "files", title: "Files" }],
      commands: [command("new-session", "New Session")],
      hits: [hit()],
   });

   it("Sessions by fuzzy match with the field that matched, then hits, panels, Commands", () => {
      const gs = queryList(s, "all", "port");
      expect(gs.map((g) => g.id)).toEqual(["sessions", "hits"]);
      const rows = gs[0]!.items.map((i) => (i.kind === "session" ? [i.session.id, i.match] : []));
      expect(rows).toEqual([
         ["a", "title"],
         ["b", "folder"],
      ]);
   });

   it("a scope keeps its group, plus the hits `useSearch` found in that scope", () => {
      expect(queryList(s, "commands", "new").map((g) => g.id)).toEqual(["commands"]);
      expect(queryList(s, "panels", "fil").map((g) => g.id)).toEqual(["hits", "panels"]);
      expect(queryList(s, "messages", "port").map((g) => g.id)).toEqual(["hits"]);
      expect(queryList({ ...s, hits: [] }, "panels", "fil").map((g) => g.id)).toEqual(["panels"]);
   });

   it("a Session the index found by its title shows once, as the hit", () => {
      const gs = queryList(
         { ...s, hits: [hit({ kind: "session", sessionId: "a", match: "title" })] },
         "all",
         "port",
      );
      const ids = gs.flatMap((g) =>
         g.items.map((i) => (i.kind === "session" ? `s:${i.session.id}` : i.kind)),
      );
      expect(ids).toEqual(["s:b", "hit"]);
   });

   it("an empty query is the default list", () => {
      expect(queryList(s, "all", "  ")).toEqual(defaultList(s));
   });
});
