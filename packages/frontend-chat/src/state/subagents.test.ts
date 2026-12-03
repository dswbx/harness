import { type Event, type EventKind, groupSubagents, subagentState } from "@harness/api";
import { initialState } from "@harness/frontend-kit/state";
import { describe, expect, it } from "vitest";
import { reduce } from "../features/renderUi/chatReducer";

let seq = 0;
const ev = (kind: EventKind): Event => ({
   v: 1,
   seq: seq++,
   session_id: "s",
   thread_id: "main",
   ts_ms: 0,
   kind,
});
const call = (id: string, title: string, parent?: string, report?: string): Event =>
   ev({
      type: "ToolCall",
      tool_call_id: id,
      title,
      kind: null,
      status: null,
      content: [],
      locations: [],
      raw_input: {},
      parent_tool_call_id: parent ?? null,
      report: report ?? null,
   });
const done = (id: string, background = false): Event =>
   ev({
      type: "ToolCallUpdate",
      tool_call_id: id,
      title: null,
      kind: null,
      status: "completed",
      content: [],
      locations: null,
      raw_input: null,
      raw_output: null,
      background,
   });
const fold = (events: Event[]) =>
   groupSubagents(
      events.reduce(reduce, initialState()).items,
      (i) => (i.type === "tool" ? i : null),
      (i) => (i.type === "thought" || i.type === "agent" ? i.parent : null),
   );
const at = (e: Event, ts_ms: number): Event => ({ ...e, ts_ms });

describe("subagents", () => {
   it("moves a background subagent's calls under its Task call; its report ends it", () => {
      const events = [
         call("task", "Research S3"),
         done("task", true),
         ev({ type: "AgentMessageChunk", text: "Research agent is running." }),
         call("s1", "WebSearch", "task"),
         done("s1"),
      ];
      const before = fold(events);
      const t = before.rows[0]!;
      expect(t.type === "tool" && subagentState(t, before.subagents.get("task")!)).toBe("running");

      const after = fold([
         ...events,
         call("hb", "SubagentHandback", "task", "Short answer: No."),
         done("hb"),
         ev({ type: "AgentMessageChunk", text: "No." }),
      ]);
      expect(after.rows.map((r) => r.type)).toEqual(["tool", "agent", "agent"]);
      const s = after.subagents.get("task")!;
      expect([s.calls.map((c) => c.title), s.report]).toEqual([["WebSearch"], "Short answer: No."]);
      const t2 = after.rows[0]!;
      expect(t2.type === "tool" && subagentState(t2, s)).toBe("done");
   });

   it("a foreground subagent is done when its Task call ends; updates keep the parent", () => {
      const events = [call("task", "T"), call("s1", "Read", "task"), done("s1")];
      const running = fold(events);
      expect(running.rows).toHaveLength(1);
      const t = running.rows[0]!;
      expect(t.type === "tool" && subagentState(t, running.subagents.get("task")!)).toBe("running");
      const finished = fold([...events, done("task")]);
      const t2 = finished.rows[0]!;
      expect(t2.type === "tool" && subagentState(t2, finished.subagents.get("task")!)).toBe("done");
   });

   it("keeps a subagent's thoughts, text and calls in order as its steps", () => {
      const { rows, subagents } = fold([
         ev({ type: "AgentThoughtChunk", text: "plan" }),
         at(call("task", "T"), 10),
         ev({ type: "AgentThoughtChunk", text: "sub thinks", parent_tool_call_id: "task" }),
         call("s1", "Read", "task"),
         done("s1"),
         ev({ type: "AgentMessageChunk", text: "sub says", parent_tool_call_id: "task" }),
         call("hb", "SubagentHandback", "task", "R"),
         at(done("task"), 42),
      ]);
      expect(rows.map((r) => r.type)).toEqual(["thought", "tool"]);
      const s = subagents.get("task")!;
      expect(s.steps.map((i) => (i.type === "tool" ? i.id : `${i.type}`))).toEqual([
         "thought",
         "s1",
         "agent",
      ]);
      expect(s.calls.map((c) => c.id)).toEqual(["s1"]);
      expect([s.report, s.endedAt]).toEqual(["R", 42]);
   });

   it("a background subagent ends with its report", () => {
      const { subagents } = fold([
         call("task", "T"),
         at(done("task", true), 5),
         call("s1", "Read", "task"),
         at(call("hb", "SubagentHandback", "task", "R"), 77),
      ]);
      expect(subagents.get("task")!.endedAt).toBe(77);
      const running = fold([call("task", "T"), done("task", true), call("s1", "Read", "task")]);
      expect(running.subagents.get("task")!.endedAt).toBeNull();
   });

   it("leaves calls in place when their parent is unknown", () => {
      const { rows, subagents } = fold([call("x", "Read", "gone")]);
      expect(rows).toHaveLength(1);
      expect(subagents.size).toBe(0);
   });
});
