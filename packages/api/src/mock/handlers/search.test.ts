import { describe, expect, it } from "vitest";
import { MockTransport } from "../mock";
import { mockSearch, SEMANTIC_WALK, semanticState } from "./search";

/** A mock with only made-up Tasks to find. */
function mockWith(tasks: { title: string; body: string; ts: number }[]) {
   const mock = new MockTransport([], []);
   mock.sessions = [];
   mock.shared = new Map();
   const base = [...mock.tasks.values()][0]!;
   mock.tasks = new Map(
      tasks.map((t, i) => [
         `t${i}`,
         { ...base, id: `t${i}`, title: t.title, body: t.body, updated_ms: t.ts },
      ]),
   );
   return mock;
}

const tasks = [
   { title: "Dev server port", body: "the dev server listens on 8787", ts: 3 },
   { title: "Port clash", body: "another app took it", ts: 2 },
   { title: "Staging host", body: "the server for staging", ts: 1 },
   { title: "Grocery list", body: "apples and pears", ts: 4 },
];

describe("mock search: semantic", () => {
   it("is Off without the setting, Ready when it was on from the start", () => {
      const mock = mockWith(tasks);
      expect(mockSearch(mock, "").semantic).toEqual({ type: "Off" });
      mock.appSettings.search = { semantic: true };
      expect(mockSearch(mock, "").semantic).toEqual({ type: "Ready" });
   });

   it("Smart adds docs with some but not all words after the full-text hits, marked semantic", () => {
      const mock = mockWith(tasks);
      mock.appSettings.search = { semantic: true };
      const r = mockSearch(mock, "server port", [], {}, null, true);
      expect(r.hits.map((h) => [h.title, h.match])).toEqual([
         ["Dev server port", "title"],
         ["Port clash", "semantic"],
         ["Staging host", "semantic"],
      ]);
      const meaning = r.hits.find((h) => h.match === "semantic")!;
      expect(meaning.title_ranges).toEqual([]);
      expect(meaning.snippet_ranges).toEqual([]);
   });

   it("full text, or semantic search off: no semantic hits", () => {
      const mock = mockWith(tasks);
      mock.appSettings.search = { semantic: true };
      expect(mockSearch(mock, "server port").hits.map((h) => h.match)).toEqual(["title"]);
      mock.appSettings.search = { semantic: false };
      const off = mockSearch(mock, "server port", [], {}, null, true);
      expect(off.hits.map((h) => h.match)).toEqual(["title"]);
   });

   it("turning it on walks Downloading, Loading, Embedding, then Ready", async () => {
      const mock = mockWith(tasks);
      await mock.execute({ type: "SetAppSetting", key: "search", value: { semantic: true } });
      const since = mock.semanticSince!;
      const { download, load, embed } = SEMANTIC_WALK;
      expect(semanticState(mock, since + 1).type).toBe("Downloading");
      expect(semanticState(mock, since + download).type).toBe("Loading");
      expect(semanticState(mock, since + download + load)).toMatchObject({
         type: "Embedding",
         done: 0,
         total: 4,
      });
      expect(semanticState(mock, since + download + load + embed).type).toBe("Ready");
      await mock.execute({ type: "SetAppSetting", key: "search", value: { semantic: false } });
      expect(semanticState(mock).type).toBe("Off");
   });

   it("?semantic= holds a state until the setting changes", async () => {
      const mock = mockWith(tasks);
      mock.seedSemantic("failed");
      expect(semanticState(mock).type).toBe("Failed");
      mock.seedSemantic("embedding");
      expect(semanticState(mock)).toEqual({ type: "Embedding", done: 1240, total: 8000 });
      await mock.execute({ type: "SetAppSetting", key: "search", value: { semantic: true } });
      expect(semanticState(mock).type).toBe("Downloading");
   });
});
