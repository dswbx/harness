import { readFileSync } from "node:fs";
import type { Event, EventKind } from "@harness/api";
import { diffLines } from "@harness/frontend-kit/changes";
import { defaultApproveOption } from "@harness/frontend-kit/plan";
import { initialState, permissionTitle, type ThreadState } from "@harness/frontend-kit/state";
import { describe, expect, it } from "vitest";
import { reduce, reduceBatch } from "../features/renderUi/chatReducer";

/** The state of a Thread: the Main Thread is `state` itself. Null for an unknown id. */
const threadState = (state: ThreadState, threadId: string | null): ThreadState | null =>
   threadId === null || threadId === state.mainThreadId ? state : (state.threads[threadId] ?? null);

const fold = (events: Event[]): ThreadState => events.reduce(reduce, initialState());
const load = (name: string): Event[] =>
   readFileSync(new URL(`../fixtures/${name}`, import.meta.url), "utf8")
      .trim()
      .split("\n")
      .map((l) => JSON.parse(l) as Event);

let seq = 0;
const ev = (kind: EventKind, thread_id: string | null = "main", ts_ms = 0): Event => ({
   v: 1,
   seq: seq++,
   session_id: "s",
   thread_id,
   ts_ms,
   kind,
});
const started = () => ev({ type: "ThreadStarted", agent_id: "a", main: true });

describe("golden: codex-basic (recorded with Codex)", () => {
   const events = load("codex-basic.jsonl");
   const s = fold(events);

   it("coalesces ~token chunks into few agent blocks, split by tool calls", () => {
      const chunks = events.filter((e) => e.kind.type === "AgentMessageChunk").length;
      const agents = s.items.filter((i) => i.type === "agent");
      expect(chunks).toBeGreaterThan(30);
      expect(agents.length).toBe(2);
      expect(agents[1]!.type === "agent" && agents[1]!.text).toContain("Created `hello.txt`");
   });

   it("builds one tool card per tool_call_id, merged with its update", () => {
      const tools = s.items.filter((i) => i.type === "tool");
      expect(tools).toHaveLength(3);
      expect(tools.every((t) => t.type === "tool" && t.status === "completed")).toBe(true);
      expect(
         tools.some(
            (t) => t.type === "tool" && t.kind === "execute" && t.title.includes("hello.txt"),
         ),
      ).toBe(true);
   });

   it("derives turn, user message, config, commands, usage, title", () => {
      expect(s.items[0]).toMatchObject({ type: "user" });
      expect(s.turnId).toBeNull();
      expect(s.configOptions.map((o) => o.id)).toContain("mode");
      expect(s.configOptions.find((o) => o.id === "model")?.options.length).toBeGreaterThan(1);
      expect(s.commands.length).toBeGreaterThan(0);
      expect(s.usage?.size).toBe(475000);
      expect(s.title).toMatch(/hello\.txt/);
      expect(s.process?.state).toBe("ready");
   });

   it("is replay-deterministic: any prefix folded in two steps equals one pass", () => {
      const cut = 30;
      const stepped = events.slice(cut).reduce(reduce, fold(events.slice(0, cut)));
      expect(stepped).toEqual(s);
   });
});

describe("loaded", () => {
   it("is false before any Event and true from the first one (every log starts with SessionCreated)", () => {
      expect(initialState().loaded).toBe(false);
      const created = ev(
         { type: "SessionCreated", title: "t", frontend_id: "chat", agent_id: "a", folder: "/f" },
         null,
      );
      const s = fold([created]);
      expect(s.loaded).toBe(true);
      expect(s.items).toEqual([]);
      expect(reduceBatch(initialState(), [created]).loaded).toBe(true);
      // No Events: still not loaded.
      expect(reduceBatch(initialState(), []).loaded).toBe(false);
   });

   it("a Side Thread's state is loaded once it exists", () => {
      const s = fold([
         started(),
         ev({ type: "ThreadStarted", agent_id: "a", main: false }, "side"),
      ]);
      expect(threadState(s, "side")?.loaded).toBe(true);
   });
});

describe("turns", () => {
   it("keeps the Harness context sent with a prompt (null without one)", () => {
      const s = fold([
         started(),
         ev({
            type: "TurnStarted",
            turn_id: "t1",
            text: "hi",
            context: "<harness_context>\nx\n</harness_context>",
         }),
         ev({ type: "TurnStarted", turn_id: "t2", text: "again" }),
      ]);
      expect(s.items.map((i) => i.type === "user" && i.context)).toEqual([
         "<harness_context>\nx\n</harness_context>",
         null,
      ]);
   });
   it("marks a prompt another Session sent (from its origin; null for the user's)", () => {
      const s = fold([
         started(),
         ev({
            type: "TurnStarted",
            turn_id: "t1",
            text: "hi",
            origin: { session_id: "p1", title: "Parent" },
         }),
         ev({ type: "TurnStarted", turn_id: "t2", text: "again" }),
         ev({
            type: "TurnStarted",
            turn_id: "t3",
            text: "done",
            origin: {
               session_id: "c1",
               title: "Child",
               kind: "sub_session",
               reports: [{ session_id: "c1", title: "Child", kind: "ended", reply: "here" }],
            },
         }),
      ]);
      expect(s.items.map((i) => i.type === "user" && i.from)).toEqual([
         { sessionId: "p1", title: "Parent", subSession: false, reports: [] },
         null,
         {
            sessionId: "c1",
            title: "Child",
            subSession: true,
            reports: [{ session_id: "c1", title: "Child", kind: "ended", reply: "here" }],
         },
      ]);
   });
   it("tracks a running turn and shows non-end_turn stop reasons", () => {
      let s = fold([started(), ev({ type: "TurnStarted", turn_id: "t1", text: "hi" })]);
      expect(s.turnId).toBe("t1");
      s = reduce(s, ev({ type: "TurnEnded", turn_id: "t1", stop_reason: "cancelled" }));
      expect(s.turnId).toBeNull();
      expect(s.items.at(-1)).toMatchObject({ type: "notice", text: "Turn stopped: cancelled" });
   });

   it("a message sent mid-Turn: the older Turn's end does not stop the newer one", () => {
      let s = fold([
         started(),
         ev({ type: "TurnStarted", turn_id: "t1", text: "first" }, "main", 1000),
         ev({ type: "AgentMessageChunk", text: "a" }),
         ev({ type: "TurnStarted", turn_id: "t2", text: "also this" }, "main", 2000),
         ev({ type: "AgentMessageChunk", text: "b" }),
         ev({ type: "TurnEnded", turn_id: "t1", stop_reason: "end_turn" }, "main", 3000),
      ]);
      expect(s.turnId).toBe("t2");
      expect(s.turnStartedAt).toBe(2000);
      expect(s.items.some((i) => i.type === "agent" && i.durationMs !== undefined)).toBe(false);
      s = reduce(
         s,
         ev({ type: "TurnEnded", turn_id: "t2", stop_reason: "end_turn" }, "main", 5000),
      );
      expect(s.turnId).toBeNull();
      expect(s.items.at(-1)).toMatchObject({ type: "agent", text: "b", durationMs: 3000 });
   });

   it("a log repaired after a kill mid-Turn shows no running Turn and no open permission", () => {
      // What the core appends when it opens a log that ends mid-Turn with an unanswered request.
      const s = fold([
         started(),
         ev({ type: "TurnStarted", turn_id: "t1", text: "hi" }),
         ev({
            type: "PermissionRequested",
            request_id: "r1",
            tool_call: { title: "Edit" },
            options: [],
         }),
         ev({ type: "AgentProcessState", state: "stopped", message: "app_restart" }),
         ev({ type: "PermissionResolved", request_id: "r1", option_id: null, by: "cancelled" }),
         ev({ type: "TurnEnded", turn_id: "t1", stop_reason: "cancelled" }),
      ]);
      expect(s.turnId).toBeNull();
      expect(s.turnStartedAt).toBeNull();
      expect(s.items.find((i) => i.type === "permission")).toMatchObject({ resolved: true });
   });

   it("end_turn adds no notice; thought and message chunks stay separate blocks", () => {
      const s = fold([
         started(),
         ev({ type: "TurnStarted", turn_id: "t1", text: "q" }),
         ev({ type: "AgentThoughtChunk", text: "hm" }),
         ev({ type: "AgentThoughtChunk", text: "m" }),
         ev({ type: "AgentMessageChunk", text: "a" }),
         ev({ type: "AgentMessageChunk", text: "b" }),
         ev({ type: "TurnEnded", turn_id: "t1", stop_reason: "end_turn" }),
      ]);
      expect(s.items.map((i) => i.type)).toEqual(["user", "thought", "agent"]);
      expect(s.items[1]).toMatchObject({ text: "hmm" });
      expect(s.items[2]).toMatchObject({ text: "ab" });
   });

   it("messages keep the time of their first Event", () => {
      const at = (ts_ms: number, kind: EventKind) => ({ ...ev(kind), ts_ms });
      const s = fold([
         started(),
         at(100, { type: "TurnStarted", turn_id: "t1", text: "q" }),
         at(200, { type: "AgentMessageChunk", text: "a" }),
         at(300, { type: "AgentMessageChunk", text: "b" }),
      ]);
      expect(s.items.map((i) => i.type !== "tool" && "ts" in i && i.ts)).toEqual([100, 200]);
   });

   it("shows boundaries (not initial) and errors", () => {
      const s = fold([
         ev({ type: "AgentSessionStarted", acp_session_id: "x", boundary: "initial" }),
         ev({ type: "AgentSessionStarted", acp_session_id: "y", boundary: "agent_switched" }),
         ev({ type: "Error", message: "boom" }),
      ]);
      expect(s.items).toHaveLength(2);
      expect(s.items[0]).toMatchObject({
         level: "boundary",
         text: "Switched to a different Agent in a new session",
      });
      expect(s.items[1]).toMatchObject({ level: "error", text: "boom" });
   });

   it("main ignores Side Thread events", () => {
      const s = fold([
         started(),
         ev({ type: "AgentMessageChunk", text: "side" }, "other"),
         ev({ type: "AgentMessageChunk", text: "main" }),
      ]);
      expect(s.items).toHaveLength(1);
      expect(s.items[0]).toMatchObject({ text: "main" });
      expect(s.threads.other!.items[0]).toMatchObject({ text: "side" });
   });

   it("keeps Side Thread events apart from the Main Thread", () => {
      const s = fold([
         started(),
         ev(
            {
               type: "ThreadStarted",
               agent_id: "a",
               main: false,
               forked_from: { thread_id: "main", turn: 2, seq: 7 },
            },
            "side",
         ),
         ev({ type: "AgentSessionStarted", acp_session_id: "f", boundary: "forked" }, "side"),
         ev({ type: "TurnStarted", turn_id: "t", text: "why?" }, "side"),
         ev({ type: "AgentMessageChunk", text: "because" }, "side"),
         ev({ type: "AgentMessageChunk", text: " main" }),
      ]);
      const side = s.threads.side!;
      expect(s.items).toHaveLength(1);
      expect(s.turnId).toBeNull();
      expect(side.items.map((i) => i.type)).toEqual(["notice", "user", "agent"]);
      expect(side.items[2]).toMatchObject({ text: "because" });
      expect(side.turnId).toBe("t");
      expect(side.forkedFrom).toMatchObject({ turn: 2 });
      expect(side.startBoundary).toBe("forked");
      expect(side.items[0]).toMatchObject({
         type: "notice",
         level: "boundary",
         text: "Forked from main at turn 2",
      });
      expect(threadState(s, "side")).toBe(side);
      expect(threadState(s, "main")).toBe(s);
   });

   it("a seeded Side Thread opens with a summary divider, once; nothing before its Agent Session starts", () => {
      const seeded = ev(
         {
            type: "ThreadStarted",
            agent_id: "a",
            main: false,
            forked_from: { thread_id: "main", turn: 2, seq: 7 },
         },
         "side",
      );
      const pending = fold([started(), seeded]);
      expect(pending.threads.side!.items).toEqual([]);
      const s = fold([
         started(),
         seeded,
         ev({ type: "AgentSessionStarted", acp_session_id: "f", boundary: "initial" }, "side"),
         ev({ type: "AgentSessionStarted", acp_session_id: "g", boundary: "resumed" }, "side"),
      ]);
      expect(s.threads.side!.items.map((i) => i.type === "notice" && i.text)).toEqual([
         "Started with a summary of main",
      ]);
      expect(s.items).toHaveLength(0);
   });

   it("a fresh Side Thread (no forked_from) says it started without the conversation", () => {
      const s = fold([
         started(),
         ev({ type: "ThreadStarted", agent_id: "a", main: false }, "side"),
         ev({ type: "AgentSessionStarted", acp_session_id: "f", boundary: "initial" }, "side"),
      ]);
      expect(s.threads.side!.items.map((i) => i.type === "notice" && i.text)).toEqual([
         "Started fresh, without the conversation",
      ]);
   });

   it("keeps the Agent's asking mode from ConfigOptionsChanged (null when absent)", () => {
      const withMode = fold([
         started(),
         ev({ type: "ConfigOptionsChanged", options: [], side_mode: "plan" }),
      ]);
      expect(withMode.sideMode).toBe("plan");
      const old = fold([
         started(),
         ev({ type: "ConfigOptionsChanged", options: [], side_mode: "plan" }),
         ev({ type: "ConfigOptionsChanged", options: [] }),
      ]);
      expect(old.sideMode).toBeNull();
      expect(fold([started()]).sideMode).toBeNull();
   });

   it("Side Thread: permission requests pend as cards, config options are its own, Main untouched", () => {
      const opts = [{ option_id: "allow", name: "Allow", kind: "allow_once" }];
      const s = fold([
         started(),
         ev({ type: "ThreadStarted", agent_id: "a", main: false }, "side"),
         ev(
            {
               type: "ConfigOptionsChanged",
               options: [
                  {
                     id: "mode",
                     name: "Mode",
                     category: "mode",
                     currentValue: "read-only",
                     options: [],
                  },
               ],
            },
            "side",
         ),
         ev(
            {
               type: "PermissionRequested",
               request_id: "r",
               tool_call: { title: "Edit" },
               options: opts,
            },
            "side",
         ),
      ]);
      expect(s.threads.side!.items[0]).toMatchObject({ type: "permission", resolved: false });
      expect(s.threads.side!.configOptions[0]).toMatchObject({ currentValue: "read-only" });
      expect(s.items).toHaveLength(0);
      expect(s.configOptions).toHaveLength(0);
   });

   it("batching Side Thread events equals folding one by one", () => {
      const events = [
         started(),
         ev({ type: "ThreadStarted", agent_id: "a", main: false }, "side"),
         ev({ type: "AgentMessageChunk", text: "a" }, "side"),
         ev({ type: "AgentMessageChunk", text: "b" }, "side"),
         ev({ type: "AgentMessageChunk", text: "c" }),
      ];
      expect(reduceBatch(initialState(), events)).toEqual(fold(events));
   });

   it("ignores events of a Side Thread started later, keeps session-level events", () => {
      const s = fold([
         started(),
         ev({ type: "ThreadStarted", agent_id: "a", main: false }, "side"),
         ev({ type: "ThreadReadOnly", reason: "x" }, "side"),
         ev({ type: "TurnStarted", turn_id: "t", text: "hi" }, "side"),
         ev({ type: "SessionInfoUpdated", title: "T" }, null),
      ]);
      expect(s.mainThreadId).toBe("main");
      expect(s.readOnly).toBe(false);
      expect(s.turnId).toBeNull();
      expect(s.title).toBe("T");
   });
});

describe("continuity", () => {
   it("a retryable failure offers recovery without blocking the prompt box, until restored", () => {
      let s = fold([started(), ev({ type: "AgentSessionRestoring", attempt: 1, of: 3 })]);
      expect(s.restoring).toEqual({ attempt: 1, of: 3 });
      s = [
         ev({
            type: "ThreadReadOnly",
            reason: "gone",
            retryable: true,
            errors: ["resume: x"],
            transcript: { kept_turns: 1, total_turns: 2 },
         }),
      ].reduce(reduce, s);
      expect(s.restoring).toBeNull();
      expect(s.readOnly).toBe(false);
      expect(s.recovery).toEqual({
         retryable: true,
         errors: ["resume: x"],
         transcript: { kept_turns: 1, total_turns: 2 },
      });
      s = [ev({ type: "AgentSessionStarted", acp_session_id: "n", boundary: "resumed" })].reduce(
         reduce,
         s,
      );
      expect(s.recovery).toBeNull();
   });

   it("continued_with_summary explains what the new Agent Session got", () => {
      const s = fold([
         started(),
         ev({
            type: "AgentSessionStarted",
            acp_session_id: "n",
            boundary: "continued_with_summary",
            transcript: { kept_turns: 18, total_turns: 42 },
         }),
      ]);
      expect(s.items.at(-1)).toMatchObject({
         text: "Continued from transcript",
         info: expect.stringContaining("the last 18 of 42 turns"),
      });
   });

   it("read-only is set by ThreadReadOnly and cleared by continued_with_summary", () => {
      let s = fold([started(), ev({ type: "ThreadReadOnly", reason: "gone" })]);
      expect(s.readOnly).toBe(true);
      s = [
         ev({
            type: "AgentSessionStarted",
            acp_session_id: "n",
            boundary: "continued_with_summary",
         }),
      ].reduce(reduce, s);
      expect(s.readOnly).toBe(false);
      expect(s.items.at(-1)).toMatchObject({
         level: "boundary",
         text: "Continued from transcript",
      });
   });

   it("friendly boundary text for resumed and loaded", () => {
      const s = fold([
         ev({ type: "AgentSessionStarted", acp_session_id: "a", boundary: "resumed" }),
         ev({ type: "AgentSessionStarted", acp_session_id: "b", boundary: "loaded" }),
      ]);
      expect(s.items.filter((i) => i.type === "notice")).toHaveLength(0);
   });

   it("stopped adds no notice: the status dot shows it", () => {
      const s = fold([ev({ type: "AgentProcessState", state: "stopped", message: "idle" })]);
      expect(s.process?.state).toBe("stopped");
      expect(s.items).toHaveLength(0);
   });

   it("crash mid-turn shows an error notice", () => {
      const s = fold([
         started(),
         ev({ type: "TurnStarted", turn_id: "t", text: "go" }),
         ev({ type: "Error", message: "agent died" }),
         ev({ type: "TurnEnded", turn_id: "t", stop_reason: "error" }),
         ev({ type: "AgentProcessState", state: "exited", message: null }),
      ]);
      expect(s.items.at(-1)).toMatchObject({
         level: "error",
         text: "Agent process ended unexpectedly",
      });
   });

   it("exit with nothing running shows no notice", () => {
      const s = fold([
         started(),
         ev({ type: "TurnStarted", turn_id: "t", text: "go" }),
         ev({ type: "TurnEnded", turn_id: "t", stop_reason: "end_turn" }),
         ev({ type: "AgentProcessState", state: "exited", message: null }),
      ]);
      expect(s.items.filter((i) => i.type === "notice")).toHaveLength(0);
   });
});

describe("tool calls (synthetic)", () => {
   it("a subagent's tool call does not split the parent's thought", () => {
      const call = (id: string, parent?: string): Event =>
         ev({
            type: "ToolCall",
            tool_call_id: id,
            title: id,
            kind: "execute",
            status: "pending",
            content: [],
            locations: [],
            raw_input: {},
            ...(parent ? { parent_tool_call_id: parent } : {}),
         });
      const s = fold([
         call("task"),
         ev({ type: "AgentThoughtChunk", text: "Mark revi" }),
         call("sub1", "task"),
         call("sub2", "task"),
         ev({ type: "AgentThoughtChunk", text: "ewed" }),
         call("own"),
         ev({ type: "AgentThoughtChunk", text: "next" }),
      ]);
      expect(s.items.map((i) => (i.type === "thought" ? i.text : i.id))).toEqual([
         "task",
         "Mark reviewed",
         "sub1",
         "sub2",
         "own",
         "next",
      ]);
   });

   it("a subagent's tagged thought goes into the subagent, not the parent's thought", () => {
      const call = (id: string, parent?: string): Event =>
         ev({
            type: "ToolCall",
            tool_call_id: id,
            title: id,
            kind: "think",
            status: "pending",
            content: [],
            locations: [],
            raw_input: {},
            ...(parent ? { parent_tool_call_id: parent } : {}),
         });
      const s = fold([
         ev({ type: "AgentThoughtChunk", text: "Let me " }),
         call("task"),
         ev({ type: "AgentThoughtChunk", text: "Sub ", parent_tool_call_id: "task" }),
         ev({ type: "AgentThoughtChunk", text: "thinks", parent_tool_call_id: "task" }),
         call("sub1", "task"),
         ev({ type: "AgentThoughtChunk", text: "again", parent_tool_call_id: "task" }),
         ev({ type: "AgentThoughtChunk", text: "wait" }),
      ]);
      expect(
         s.items.map((i) => (i.type === "thought" ? `${i.parent ?? "-"}:${i.text}` : i.id)),
      ).toEqual(["-:Let me ", "task", "task:Sub thinks", "sub1", "task:again", "-:wait"]);
   });

   it("a subagent's tagged message does not extend the parent's reply", () => {
      const s = fold([
         ev({ type: "AgentMessageChunk", text: "Starting." }),
         ev({
            type: "ToolCall",
            tool_call_id: "task",
            title: "task",
            kind: "think",
            status: "pending",
            content: [],
            locations: [],
            raw_input: {},
         }),
         ev({ type: "AgentMessageChunk", text: "sub reply", parent_tool_call_id: "task" }),
         ev({ type: "AgentMessageChunk", text: " Done.", parent_tool_call_id: null }),
      ]);
      const agents = s.items.filter((i) => i.type === "agent");
      expect(agents.map((a) => [a.parent, a.text])).toEqual([
         [null, "Starting."],
         ["task", "sub reply"],
         [null, " Done."],
      ]);
   });

   it("a Task call snapshots the subagent's type, model and effort when it starts", () => {
      const options = (model: string, effort: string) =>
         ev({
            type: "ConfigOptionsChanged",
            options: [
               {
                  id: "model",
                  name: "Model",
                  category: "model",
                  type: "select",
                  currentValue: model,
                  options: [
                     { value: "opus", name: "Opus" },
                     { value: "sonnet", name: "Sonnet" },
                  ],
               },
               {
                  id: "effort",
                  name: "Effort",
                  category: "thought_level",
                  type: "select",
                  currentValue: effort,
                  options: [
                     { value: "high", name: "High" },
                     { value: "low", name: "Low" },
                  ],
               },
            ],
         });
      const task = (id: string, input: Record<string, unknown>, ts: number) =>
         ev(
            {
               type: "ToolCall",
               tool_call_id: id,
               title: id,
               kind: "think",
               status: "pending",
               content: [],
               locations: [],
               raw_input: { description: "d", prompt: "P", ...input },
            },
            "main",
            ts,
         );
      const done = (id: string, ts: number) =>
         ev(
            {
               type: "ToolCallUpdate",
               tool_call_id: id,
               title: null,
               kind: null,
               status: "completed",
               content: null,
               locations: null,
               raw_input: null,
               raw_output: null,
            },
            "main",
            ts,
         );
      const s = fold([
         options("opus", "high"),
         task("a", { subagent_type: "Explore" }, 10),
         task("b", { subagent_type: "Plan", model: "haiku" }, 11),
         // A later change does not move a started subagent's meta.
         options("sonnet", "low"),
         task("a", { subagent_type: "Explore" }, 12),
         done("a", 20),
         done("a", 30),
      ]);
      expect(s.items[0]).toMatchObject({
         id: "a",
         ts: 10,
         endedAt: 20,
         subagentMeta: { type: "Explore", model: "Opus", modelInherited: true, effort: "High" },
      });
      expect(s.items[1]).toMatchObject({
         id: "b",
         endedAt: null,
         subagentMeta: { type: "Plan", model: "haiku", modelInherited: false, effort: "High" },
      });
   });

   it("merges updates: status, content replaced, title kept", () => {
      const s = fold([
         ev({
            type: "ToolCall",
            tool_call_id: "c1",
            title: "Editing files",
            kind: "edit",
            status: "pending",
            content: [],
            locations: [],
            raw_input: { a: 1 },
         }),
         ev({
            type: "ToolCallUpdate",
            tool_call_id: "c1",
            title: null,
            kind: null,
            status: "completed",
            content: [{ type: "diff", path: "a.txt", oldText: "x", newText: "y" }],
            locations: null,
            raw_input: null,
            raw_output: "ok",
         }),
      ]);
      expect(s.items).toHaveLength(1);
      expect(s.items[0]).toMatchObject({
         title: "Editing files",
         status: "completed",
         rawInput: { a: 1 },
         rawOutput: "ok",
      });
      expect((s.items[0] as { content: unknown[] }).content).toHaveLength(1);
   });

   it("takes the full input from a later update (call streamed with {})", () => {
      const s = fold([
         ev({
            type: "ToolCall",
            tool_call_id: "c2",
            title: "Bash",
            kind: "execute",
            status: "pending",
            content: [],
            locations: [],
            raw_input: {},
         }),
         ev({
            type: "ToolCallUpdate",
            tool_call_id: "c2",
            title: null,
            kind: null,
            status: null,
            content: null,
            locations: null,
            raw_input: { command: "ls" },
            raw_output: null,
         }),
      ]);
      expect(s.items[0]).toMatchObject({ rawInput: { command: "ls" } });
   });

   it("splits agent text around a notice", () => {
      const s = fold([
         ev({ type: "AgentMessageChunk", text: "a" }),
         ev({
            type: "AgentNotice",
            severity: "info",
            title: "UserPromptSubmit says",
            description: "hi",
         }),
         ev({ type: "AgentMessageChunk", text: "b" }),
      ]);
      expect(s.items.map((i) => i.type)).toEqual(["agent", "agent_notice", "agent"]);
   });

   it("creates a card for an update with no preceding call", () => {
      const s = fold([
         ev({
            type: "ToolCallUpdate",
            tool_call_id: "z",
            title: "T",
            kind: null,
            status: "failed",
            content: null,
            locations: null,
            raw_input: null,
            raw_output: null,
         }),
      ]);
      expect(s.items[0]).toMatchObject({ type: "tool", title: "T", status: "failed" });
   });
});

describe("task list, config, usage (synthetic)", () => {
   it("usage: typed numbers win, raw usage is the old-log fallback", () => {
      const u = (e: object) => ev({ type: "UsageUpdated", usage: null, ...e } as EventKind);
      expect(fold([started(), u({ used: 1, size: 2, usage: { used: 9, size: 9 } })]).usage).toEqual(
         {
            used: 1,
            size: 2,
         },
      );
      expect(fold([started(), u({ usage: { used: 3, size: 4 } })]).usage).toEqual({
         used: 3,
         size: 4,
      });
      expect(fold([started(), u({})]).usage).toBeNull();
   });

   it("keeps the latest Task List", () => {
      const s = fold([
         ev({
            type: "TaskListUpdated",
            entries: [{ content: "a", priority: "medium", status: "pending" }],
         }),
         ev({
            type: "TaskListUpdated",
            entries: [
               { content: "a", priority: "medium", status: "completed" },
               { content: "b", priority: "medium", status: "in_progress" },
            ],
         }),
      ]);
      expect(s.taskList.map((t) => t.status)).toEqual(["completed", "in_progress"]);
      expect(s.taskListAt).toBe(0);
   });

   it("places the Task List before the closing message once its Turn ends, and keeps it there", () => {
      const list = (status: "in_progress" | "completed") =>
         ev({ type: "TaskListUpdated", entries: [{ content: "a", priority: "medium", status }] });
      let s = fold([
         started(),
         ev({ type: "TurnStarted", turn_id: "t1", text: "q" }),
         list("in_progress"),
         ev({ type: "AgentMessageChunk", text: "working on it." }),
         list("completed"),
         // The closing text lands in the message that started before the last change.
         ev({ type: "AgentMessageChunk", text: " Done." }),
      ]);
      expect(s.taskListTurn).toBe("t1");
      s = reduce(s, ev({ type: "TurnEnded", turn_id: "t1", stop_reason: "end_turn" }));
      expect(s.taskListTurn).toBeNull();
      expect(s.items.map((i) => i.type)).toEqual(["user", "agent"]);
      expect(s.taskListAt).toBe(1);
      // A later Turn does not move it.
      s = reduce(s, ev({ type: "TurnStarted", turn_id: "t2", text: "ping" }));
      s = reduce(s, ev({ type: "AgentMessageChunk", text: "pong" }));
      s = reduce(s, ev({ type: "TurnEnded", turn_id: "t2", stop_reason: "end_turn" }));
      expect(s.taskListAt).toBe(1);
      expect(s.taskListTurn).toBeNull();
   });
});

describe("permissions (synthetic, shape from codex plan spike)", () => {
   const plan = ev({
      type: "PermissionRequested",
      request_id: "r1",
      tool_call: {
         toolCallId: "plan-review:1",
         kind: "switch_mode",
         title: "Implement this plan?",
         rawInput: { plan: "# Plan\n- step" },
      },
      options: [
         { option_id: "implement_plan", name: "Implement", kind: "allow_once" },
         { option_id: "revise_plan", name: "Revise", kind: "reject_once" },
      ],
   });

   it("surfaces a plan approval and hides it once resolved", () => {
      let s = fold([plan]);
      const p = s.items[0]!;
      expect(p.type === "permission" && p.plan).toBe("# Plan\n- step");
      expect(p).toMatchObject({ resolved: false });
      s = reduce(
         s,
         ev({
            type: "PermissionResolved",
            request_id: "r1",
            option_id: "implement_plan",
            by: "view",
         }),
      );
      expect(s.items[0]).toMatchObject({ resolved: true });
   });

   it("an ordinary permission request has no plan, even with a plan-shaped input", () => {
      const s = fold([
         ev({
            type: "PermissionRequested",
            request_id: "r2",
            tool_call: { kind: "execute", rawInput: { plan: "x" } },
            options: [],
         }),
         ev({
            type: "PermissionRequested",
            request_id: "r3",
            tool_call: { kind: "switch_mode", rawInput: {} },
            options: [],
         }),
      ]);
      expect(s.items.map((i) => i.type === "permission" && i.plan)).toEqual([null, null]);
   });

   it("takes the plan from the typed field, and from rawInput in old logs", () => {
      const typed = fold([
         ev({
            type: "PermissionRequested",
            request_id: "r4",
            tool_call: { kind: "switch_mode" },
            options: [],
            plan: "typed",
         }),
      ]);
      expect(typed.items[0]).toMatchObject({ plan: "typed" });
      const old = fold([
         ev({
            type: "PermissionRequested",
            request_id: "r5",
            tool_call: { kind: "switch_mode", rawInput: { plan: "from raw" } },
            options: [],
         }),
      ]);
      expect(old.items[0]).toMatchObject({ plan: "from raw" });
   });
});

describe("plans", () => {
   const claudeOptions = [
      {
         option_id: "c",
         name: "Yes, clear context and use auto mode",
         kind: "allow_always",
         plan_mode: "auto",
         clears_context: true,
      },
      {
         option_id: "a",
         name: "Yes, and use auto mode",
         kind: "allow_always",
         plan_mode: "auto",
         clears_context: false,
      },
      {
         option_id: "m",
         name: "Yes, manually approve edits",
         kind: "allow_once",
         plan_mode: "default",
         clears_context: false,
      },
      { option_id: "k", name: "No, keep planning", kind: "reject_once" },
   ];
   const modes = (current: string) =>
      ev({
         type: "ConfigOptionsChanged",
         options: [
            {
               id: "mode",
               name: "Mode",
               category: "mode",
               type: "select",
               currentValue: current,
               options: [
                  { value: "default", name: "Default" },
                  { value: "plan", name: "Plan" },
                  { value: "auto", name: "Auto" },
               ],
            },
         ],
      });
   const req = (id: string, plan: string, ts = 0) =>
      ev(
         {
            type: "PermissionRequested",
            request_id: id,
            tool_call: { kind: "switch_mode", title: "Ready to code?" },
            options: claudeOptions,
            plan,
         },
         "main",
         ts,
      );
   const res = (id: string, option_id: string | null, ts = 0) =>
      ev({ type: "PermissionResolved", request_id: id, option_id, by: "view" }, "main", ts);
   const prompt = (text: string) => ev({ type: "TurnStarted", turn_id: `t${seq}`, text });

   it("versions plans, links revisions and counts plan comments sent in between", () => {
      const s = fold([
         started(),
         req("p1", "# Refactor\n\n## Steps\n\n1. a\n2. b", 100),
         res("p1", "k", 200),
         prompt("Comments on the plan (Plan v1):\n\n> a\n\nsplit it"),
         req("p2", "# Refactor\n\n## Steps\n\n1. a1\n2. a2\n3. b", 300),
      ]);
      expect(s.plans).toMatchObject([
         {
            requestId: "p1",
            version: 1,
            title: "Refactor",
            steps: 2,
            prev: null,
            status: "revised",
            optionId: "k",
            resolvedAt: 200,
         },
         {
            requestId: "p2",
            version: 2,
            steps: 3,
            prev: "p1",
            status: "pending",
            commentsSent: 1,
            requestedAt: 300,
         },
      ]);
   });

   it("sets status from the answer, and clearsContext from the option", () => {
      const approved = fold([started(), req("p1", "# A"), res("p1", "c")]);
      expect(approved.plans[0]).toMatchObject({
         status: "approved",
         optionId: "c",
         clearsContext: true,
      });
      const dismissed = fold([started(), req("p1", "# A"), res("p1", null)]);
      expect(dismissed.plans[0]).toMatchObject({ status: "dismissed", optionId: null });
      // The permission item stays (resolved) for the chat row.
      expect(dismissed.items[0]).toMatchObject({ type: "permission", resolved: true });
   });

   it("a plan after an approved one starts a new series (no prev)", () => {
      const s = fold([started(), req("p1", "# A"), res("p1", "a"), req("p2", "# B")]);
      expect(s.plans[1]).toMatchObject({ version: 2, prev: null });
   });

   it("modeBefore is the last mode that was not plan", () => {
      const s = fold([started(), modes("auto"), modes("plan"), req("p1", "# A")]);
      expect(s.plans[0]!.modeBefore).toBe("auto");
      expect(fold([started(), req("p1", "# A")]).plans[0]!.modeBefore).toBeNull();
   });

   describe("modeBefore", () => {
      const planReq = (mode_before?: string) =>
         ev({
            type: "PermissionRequested",
            request_id: "p1",
            tool_call: { kind: "switch_mode" },
            options: claudeOptions,
            plan: "# A",
            ...(mode_before ? { mode_before } : {}),
         });
      const legacy = (mode_id: string) => ev({ type: "ModeChanged", mode_id });
      const typed = (id: string, plan = false) =>
         ev({ type: "ModeChanged", mode_id: id, mode: { id, plan } });
      const approveOption = (s: ThreadState) =>
         defaultApproveOption(claudeOptions, s.plans[0]!.modeBefore)?.option_id;

      it("new logs: reads the core's mode_before, no memory of past modes", () => {
         const s = fold([started(), planReq("auto")]);
         expect(s.plans[0]!.modeBefore).toBe("auto");
         expect(approveOption(s)).toBe("a");
         // Typed mode announcements do not feed the old-log fallback.
         const t = fold([started(), typed("auto"), typed("plan", true), planReq("default")]);
         expect(t.plans[0]!.modeBefore).toBe("default");
         expect(fold([started(), typed("auto"), planReq()]).plans[0]!.modeBefore).toBeNull();
      });

      it("old logs: legacy ModeChanged is folded (an Agent without a mode option)", () => {
         const s = fold([started(), legacy("auto"), legacy("plan"), planReq()]);
         expect(s.plans[0]!.modeBefore).toBe("auto");
         // Before: modeBefore was null and the default fell through to the first allow_once.
         expect(approveOption(s)).toBe("a");
      });

      it("a mixed log: old untyped part, then typed part with mode_before", () => {
         const s = fold([
            started(),
            legacy("auto"),
            planReq(),
            res("p1", "k"),
            // From here the core wrote the typed fields.
            typed("default"),
            typed("plan", true),
            ev({
               type: "PermissionRequested",
               request_id: "p2",
               tool_call: { kind: "switch_mode" },
               options: claudeOptions,
               plan: "# B",
               mode_before: "default",
            }),
         ]);
         expect(s.plans.map((p) => p.modeBefore)).toEqual(["auto", "default"]);
      });

      it("an empty mode_before or mode id is absent", () => {
         const s = fold([started(), legacy("auto"), legacy(""), planReq("")]);
         expect(s.plans[0]!.modeBefore).toBe("auto");
         expect(fold([started(), legacy(""), planReq()]).plans[0]!.modeBefore).toBeNull();
      });

      it("keeps the names the core reports for modes, by id", () => {
         const s = fold([
            started(),
            ev({
               type: "ModeChanged",
               mode_id: "plan",
               mode: { id: "plan", name: "Plan", plan: true },
            }),
            ev({ type: "ModeChanged", mode_id: "default", mode: { id: "default", plan: false } }),
            legacy("old"),
         ]);
         expect(s.modeNames).toEqual({ plan: "Plan" });
      });

      it("old logs: the mode option is found by id as well as by category", () => {
         const byId = ev({
            type: "ConfigOptionsChanged",
            options: [
               {
                  id: "mode",
                  currentValue: "auto",
                  options: [{ value: "auto" }, { value: "plan" }],
               },
            ],
         });
         expect(fold([started(), byId, planReq()]).plans[0]!.modeBefore).toBe("auto");
      });
   });

   it("ordinary permissions add no plan", () => {
      const s = fold([
         started(),
         ev({
            type: "PermissionRequested",
            request_id: "x",
            tool_call: { kind: "execute" },
            options: [],
         }),
      ]);
      expect(s.plans).toEqual([]);
   });
});

describe("permission policy", () => {
   const req = () =>
      ev({
         type: "PermissionRequested",
         request_id: "r2",
         tool_call: { toolCallId: "t", kind: "execute", title: "echo hi" },
         options: [
            { option_id: "a", name: "Allow", kind: "allow_once" },
            { option_id: "d", name: "Reject", kind: "reject_once" },
         ],
      });

   it("policy resolution marks auto allow/deny, with rule or default", () => {
      let s = fold([req()]);
      s = reduce(
         s,
         ev({
            type: "PermissionResolved",
            request_id: "r2",
            option_id: "a",
            by: "policy",
            rule_id: "rule-1",
         }),
      );
      expect(s.items[0]).toMatchObject({
         resolved: true,
         auto: { allowed: true, ruleId: "rule-1" },
      });
      s = reduce(
         fold([req()]),
         ev({
            type: "PermissionResolved",
            request_id: "r2",
            option_id: "d",
            by: "policy",
            rule_id: null,
         }),
      );
      expect(s.items[0]).toMatchObject({ resolved: true, auto: { allowed: false, ruleId: null } });
   });

   it("view resolution has no auto note", () => {
      const s = reduce(
         fold([req()]),
         ev({ type: "PermissionResolved", request_id: "r2", option_id: "a", by: "view" }),
      );
      expect(s.items[0]).toMatchObject({ resolved: true });
      expect((s.items[0] as { auto?: unknown }).auto).toBeUndefined();
   });

   it("PermissionRuleAdded renders a system note", () => {
      const rule = (tool_kind: string | null, pattern: string | null) => ({
         type: "PermissionRuleAdded" as const,
         rule: {
            id: "x",
            scope: { type: "session" as const, session_id: "s" },
            tool_kind,
            pattern,
            decision: "allow" as const,
         },
      });
      let s = reduce(initialState(), ev(rule("execute", "echo hi")));
      s = reduce(s, ev(rule("edit", null)));
      s = reduce(
         s,
         ev({
            ...rule("edit", null),
            rule: { ...rule("edit", null).rule, scope: { type: "global" } },
         }),
      );
      expect(s.items.map((i) => i.type === "notice" && i.text)).toEqual([
         "Remembered for this session: allow `echo hi`",
         "Remembered for this session: allow all edit",
         "Remembered for all Sessions: allow all edit",
      ]);
   });
});

describe("Harness tool approval on the step", () => {
   const call = (id: string, tool = "git_push", status: string | null = null) =>
      ev({
         type: "ToolCall",
         tool_call_id: id,
         title: `mcp__harness__${tool}`,
         kind: null,
         status,
         content: [],
         locations: null,
         raw_input: {},
         harness_tool: tool,
      });
   const req = (id = "r1", tool = "git_push") =>
      ev({
         type: "PermissionRequested",
         request_id: id,
         tool_call: { toolCallId: `harness-${id}`, kind: tool },
         harness_tool: tool,
         options: [
            { option_id: "allow", name: "Allow", kind: "allow_once" },
            { option_id: "always", name: "Always", kind: "allow_always" },
            { option_id: "reject", name: "Reject", kind: "reject_once" },
         ],
      });
   const resolved = (
      option_id: string | null,
      by: "view" | "policy" | "cancelled",
      rule_id: string | null = null,
   ) => ev({ type: "PermissionResolved", request_id: "r1", option_id, by, rule_id });
   const tool = (s: ThreadState) => s.items.find((i) => i.type === "tool") as { approval?: string };
   const perm = (s: ThreadState) =>
      s.items.find((i) => i.type === "permission") as { stepId: string | null };

   it("links the request to the latest unfinished call of the same Harness tool", () => {
      const s = fold([
         call("a", "git_push", "completed"),
         call("b", "git_commit"),
         call("c", "git_push", "in_progress"),
         req(),
      ]);
      expect(perm(s).stepId).toBe("c");
      expect(perm(fold([call("a", "git_push", "failed"), req()])).stepId).toBeNull();
      expect(perm(fold([req()])).stepId).toBeNull();
   });

   it("sets approval by who answered", () => {
      const run = (r: Event) => fold([call("c"), req(), r]);
      expect(tool(run(resolved("allow", "view"))).approval).toBe("you");
      expect(tool(run(resolved("always", "view"))).approval).toBe("you");
      expect(tool(run(resolved("reject", "view"))).approval).toBe("denied");
      expect(tool(run(resolved("reject", "policy", "r"))).approval).toBe("denied");
      expect(tool(run(resolved("allow", "policy", "rule-1"))).approval).toBe("rule");
      expect(tool(run(resolved("allow", "policy"))).approval).toBe("auto");
      expect(tool(run(resolved(null, "cancelled"))).approval).toBeUndefined();
   });

   it("approval survives later updates and a repeated ToolCall; replay is the same", () => {
      const events = [
         call("c"),
         req(),
         resolved("allow", "view"),
         call("c", "git_push", "in_progress"),
         ev({
            type: "ToolCallUpdate",
            tool_call_id: "c",
            title: null,
            kind: null,
            status: "completed",
            content: null,
            locations: null,
            raw_input: null,
            raw_output: "x",
         }),
      ];
      const s = fold(events);
      expect(tool(s).approval).toBe("you");
      expect(reduceBatch(initialState(), events)).toEqual(s);
   });
});

describe("diffLines", () => {
   it("produces unified-style lines", () => {
      expect(diffLines("a\nb\nc", "a\nB\nc")).toEqual([
         { op: " ", text: "a" },
         { op: "-", text: "b" },
         { op: "+", text: "B" },
         { op: " ", text: "c" },
      ]);
   });
   it("treats missing old text as a new file", () => {
      expect(diffLines(null, "x\ny")).toEqual([
         { op: "+", text: "x" },
         { op: "+", text: "y" },
      ]);
   });
});

describe("git and workspace events", () => {
   const files = [{ path: "a.ts", status: "M", additions: 2, deletions: 1 }];

   it("WorkspaceChanged becomes a changes row carrying the turn's trees", () => {
      const s = fold([
         started(),
         ev({ type: "WorkspaceChanged", turn_id: "t1", from_tree: "A", to_tree: "B", files }),
      ]);
      expect(s.items[0]).toMatchObject({
         type: "changes",
         turnId: "t1",
         fromTree: "A",
         toTree: "B",
         files,
      });
   });

   it("WorkspaceChanged with no files renders nothing", () => {
      const s = fold([
         started(),
         ev({ type: "WorkspaceChanged", turn_id: "t1", from_tree: "A", to_tree: "A", files: [] }),
      ]);
      expect(s.items).toHaveLength(0);
   });

   it("user's GitCommitted and GitPushed become notices; the first line only, the rest as info", () => {
      const s = fold([
         started(),
         ev({ type: "GitCommitted", commit: "abcdef1234", message: "fix it", by: "user" }),
         ev({ type: "GitCommitted", commit: "1234567abc", message: "fix it\n\nwhy", by: "user" }),
         ev({ type: "GitCommitted", commit: "7654321abc", message: "old log" }),
         ev({ type: "GitPushed", branch: "harness/x-1", by: "user" }),
      ]);
      expect(s.items[0]).toMatchObject({ type: "notice", text: "You committed abcdef1 fix it" });
      expect((s.items[0] as { info?: string }).info).toBeUndefined();
      expect(s.items[1]).toMatchObject({
         text: "You committed 1234567 fix it",
         info: "fix it\n\nwhy",
      });
      expect(s.items[2]).toMatchObject({ text: "You committed 7654321 old log" });
      expect(s.items[3]).toMatchObject({
         type: "notice",
         text: "You pushed harness/x-1 to origin",
      });
   });

   it("the Agent's GitCommitted and GitPushed add no notice", () => {
      const s = fold([
         started(),
         ev({ type: "GitCommitted", commit: "abcdef1234", message: "fix it", by: "agent" }),
         ev({ type: "GitPushed", branch: "harness/x-1", by: "agent" }),
      ]);
      expect(s.items).toHaveLength(0);
   });

   it("SessionArchived toggles archived and adds a notice", () => {
      const a = fold([started(), ev({ type: "SessionArchived", archived: true })]);
      expect(a.archived).toBe(true);
      expect(a.items[0]).toMatchObject({ type: "notice", text: "Session archived" });
      const b = [ev({ type: "SessionArchived", archived: false })].reduce(reduce, a);
      expect(b.archived).toBe(false);
   });

   it("stopped with archived/deleted message adds no idle notice", () => {
      const s = fold([ev({ type: "AgentProcessState", state: "stopped", message: "archived" })]);
      expect(s.process?.state).toBe("stopped");
      expect(s.items).toHaveLength(0);
   });
});

describe("AuthRequired", () => {
   it("adds an auth item with the methods", () => {
      const methods = [{ id: "m", name: "Login", description: null, kind: "terminal" }];
      const s = fold([started(), ev({ type: "AuthRequired", methods, message: "sign in" })]);
      const item = s.items[s.items.length - 1];
      expect(item).toMatchObject({ type: "auth", message: "sign in", methods });
   });

   it("mid-Turn, it keeps the Turn's message to send again", () => {
      const s = fold([
         started(),
         ev({ type: "TurnStarted", turn_id: "t1", text: "fix it", attachments: [] }),
         ev({ type: "AuthRequired", methods: [], message: "sign in" }),
      ]);
      expect(s.items.at(-1)).toMatchObject({
         type: "auth",
         resend: { text: "fix it", attachments: [] },
      });
   });

   it("AuthFinished marks the latest auth item with how the sign-in ended", () => {
      const methods = [{ id: "m", name: "Login", description: null, kind: "terminal" }];
      const s = fold([
         started(),
         ev({ type: "AuthRequired", methods, message: "first" }),
         ev({ type: "AuthRequired", methods, message: "second" }),
         ev({
            type: "AuthFinished",
            method_id: "m",
            method_name: "Login",
            outcome: "failed",
            exit_code: 1,
         }),
      ]);
      const auths = s.items.filter((i) => i.type === "auth");
      expect(auths[0]).not.toHaveProperty("finished");
      expect(auths[1]).toMatchObject({
         message: "second",
         finished: { methodName: "Login", outcome: "failed", exitCode: 1 },
      });
   });
});

describe("Frontend Tools", () => {
   const out = (tool: string, input: unknown, files?: Record<string, string>) =>
      fold([
         started(),
         ev({
            type: "FrontendToolOutput",
            tool,
            call_id: "c1",
            path: `${tool}/c1.json`,
            input,
            files,
         }),
      ]).items[0]!;

   it("validates render_ui input and keeps the core's image copies", () => {
      const input = {
         root: {
            type: "Card",
            props: { title: "Done", tone: "success" },
            children: [
               { type: "KeyValue", props: { items: [{ label: "a", value: "b" }] } },
               { type: "Carousel", props: { images: [{ src: "a.png", alt: "A" }] } },
            ],
         },
      };
      const it = out("render_ui", input, { "a.png": "files/x-a.png" });
      expect(it).toMatchObject({
         type: "frontend_tool",
         tool: "render_ui",
         render: { ok: true },
         files: { "a.png": "files/x-a.png" },
      });
   });
   it("flags invalid render_ui input and keeps raw input", () => {
      for (const root of [
         { type: "Nope" },
         { type: "Image", props: { alt: "no src" } },
         {
            type: "Badge",
            props: { text: "x" },
            children: [{ type: "Markdown", props: { text: "y" } }],
         },
      ]) {
         const it = out("render_ui", { root });
         expect(it).toMatchObject({
            type: "frontend_tool",
            render: { ok: false },
            input: { root },
         });
      }
      const it = out("render_ui", { root: { type: "Nope" } });
      expect(
         it.type === "frontend_tool" && it.render && !it.render.ok && it.render.errors.length,
      ).toBeGreaterThan(0);
   });
   it("leaves unknown tools unrendered", () => {
      expect(out("mystery", { x: 1 })).toMatchObject({
         type: "frontend_tool",
         tool: "mystery",
         render: null,
      });
   });
});

describe("Harness tool helpers", () => {
   it("takes the Harness tool from the core", () => {
      const s = fold([
         ev({
            type: "ToolCall",
            tool_call_id: "h",
            title: "mcp__harness__git_status",
            kind: null,
            status: null,
            content: [],
            locations: [],
            raw_input: null,
            harness_tool: "git_status",
         }),
      ]);
      expect(s.items[0]).toMatchObject({ type: "tool", harnessTool: "git_status" });
   });
   it("drops the message from the commit title when shown as a step", () => {
      expect(permissionTitle({ kind: "git_commit" }, { commitMessage: "fix" }, true)).toBe(
         "Commit all changes?",
      );
   });

   it("titles Harness permission requests", () => {
      expect(permissionTitle({ kind: "git_push" })).toBe("Push branch to origin?");
      expect(permissionTitle({ kind: "git_commit" }, { commitMessage: "fix" })).toBe(
         'Commit all changes: "fix"?',
      );
      expect(permissionTitle({ kind: "frontend_tool" }, { frontendTool: "render_ui" })).toBe(
         "Let the Agent use Frontend tool render_ui?",
      );
      expect(permissionTitle({ kind: "frontend_tool" }, { frontendTool: "render_ui" })).toBe(
         "Let the Agent use Frontend tool render_ui?",
      );
      expect(permissionTitle({ kind: "execute" })).toBeNull();
   });
});

describe("turn duration", () => {
   it("puts the Turn's duration on its last agent message only", () => {
      const s = fold([
         started(),
         ev({ type: "TurnStarted", turn_id: "t", text: "hi" }, "main", 1_000),
         ev({ type: "AgentMessageChunk", text: "a" }, "main", 2_000),
         ev(
            {
               type: "ToolCall",
               tool_call_id: "x",
               title: "ls",
               kind: "execute",
               status: "pending",
               content: [],
               locations: [],
               raw_input: {},
            },
            "main",
            3_000,
         ),
         ev({ type: "AgentMessageChunk", text: "b" }, "main", 4_000),
         ev({ type: "TurnEnded", turn_id: "t", stop_reason: "end_turn" }, "main", 13_500),
      ]);
      const agents = s.items.filter((i) => i.type === "agent");
      expect(agents.map((a) => a.type === "agent" && a.durationMs)).toEqual([undefined, 12_500]);
      expect(s.turnStartedAt).toBeNull();
   });
});

describe("attachments and prompt capabilities", () => {
   it("keeps a Turn's attachments on the user item and records what the Agent accepts", () => {
      const img = {
         name: "s.png",
         mime: "image/png",
         path: "/s/attachments/1-s.png",
         kind: "image" as const,
      };
      const s = fold([
         started(),
         ev({ type: "AgentCapabilities", image: true, embedded_context: false }, null),
         ev({ type: "TurnStarted", turn_id: "t", text: "", attachments: [img] }),
         ev({ type: "TurnStarted", turn_id: "u", text: "old log" } as EventKind),
      ]);
      expect(s.promptCaps).toEqual({ image: true, embeddedContext: false });
      expect(s.items.map((i) => i.type === "user" && i.attachments)).toEqual([[img], []]);
   });
});

describe("typed tool facts", () => {
   const base = { kind: null, status: null, content: [], locations: [], title: "t" };
   it("keeps the subagent prompt and commit message from the Event fields", () => {
      const s = fold([
         ev({
            type: "ToolCall",
            tool_call_id: "a",
            ...base,
            raw_input: {},
            subagent: { prompt: "P" },
         }),
         ev({
            type: "ToolCall",
            tool_call_id: "b",
            ...base,
            raw_input: {},
            harness_tool: "git_commit",
            commit_message: "Fix",
         }),
      ]);
      expect(s.items[0]).toMatchObject({ subagentPrompt: "P" });
      expect(s.items[1]).toMatchObject({ commitMessage: "Fix" });
   });

   it("keeps a Harness tool's typed result across later updates", () => {
      const update = (over: object) =>
         ev({
            type: "ToolCallUpdate",
            tool_call_id: "a",
            title: null,
            kind: null,
            status: null,
            content: null,
            locations: null,
            raw_input: null,
            raw_output: null,
            ...over,
         });
      const s = fold([
         ev({ type: "ToolCall", tool_call_id: "a", ...base, raw_input: {} }),
         update({ harness_result: { type: "git_push", branch: "main" } }),
         update({ status: "completed" }),
      ]);
      expect(s.items[0]).toMatchObject({ harnessResult: { type: "git_push", branch: "main" } });
   });

   it("keeps the core's detail; the newest update replaces it, one without keeps it", () => {
      const update = (over: object) =>
         ev({
            type: "ToolCallUpdate",
            tool_call_id: "a",
            title: null,
            kind: null,
            status: null,
            content: null,
            locations: null,
            raw_input: null,
            raw_output: null,
            ...over,
         });
      const s = fold([
         ev({
            type: "ToolCall",
            tool_call_id: "a",
            ...base,
            raw_input: {},
            detail: { target: "x" },
         }),
         update({ detail: { command: "ls" } }),
         update({ status: "completed" }),
      ]);
      expect(s.items[0]).toMatchObject({ detail: { command: "ls" } });
      // An empty detail (a late update) does not replace a good one, and is none on a new call.
      const late = fold([
         ev({
            type: "ToolCall",
            tool_call_id: "c",
            ...base,
            raw_input: {},
            detail: { command: "ls" },
         }),
         update({ detail: {} }),
      ]);
      expect(late.items[0]).toMatchObject({ detail: { command: "ls" } });
      const empty = fold([
         ev({ type: "ToolCall", tool_call_id: "d", ...base, raw_input: {}, detail: {} }),
      ]);
      expect("detail" in empty.items[0]!).toBe(false);
      // Old logs have none: the property is absent, not undefined.
      const old = fold([ev({ type: "ToolCall", tool_call_id: "b", ...base, raw_input: {} })]);
      expect("detail" in old.items[0]!).toBe(false);
   });

   it("an update carrying the fields fills them in; later updates keep them", () => {
      const s = fold([
         ev({ type: "ToolCall", tool_call_id: "a", ...base, raw_input: {} }),
         ev({
            type: "ToolCallUpdate",
            tool_call_id: "a",
            title: null,
            kind: null,
            status: null,
            content: null,
            locations: null,
            raw_input: null,
            raw_output: null,
            subagent: { prompt: "P" },
         }),
         ev({
            type: "ToolCallUpdate",
            tool_call_id: "a",
            title: null,
            kind: null,
            status: "completed",
            content: null,
            locations: null,
            raw_input: null,
            raw_output: null,
         }),
      ]);
      expect(s.items[0]).toMatchObject({ subagentPrompt: "P", status: "completed" });
   });

   it("old logs without the fields fall back to the shared derivation", () => {
      const s = fold([
         ev({
            type: "ToolCall",
            tool_call_id: "a",
            ...base,
            raw_input: { prompt: "Old", subagent_type: "Explore" },
         }),
      ]);
      expect(s.items[0]).toMatchObject({ subagentPrompt: "Old" });
   });
});

describe("Unknown events", () => {
   it("are ignored by the reducer and leave the state unchanged", () => {
      const base = reduceBatch(initialState(), [
         {
            v: 1,
            seq: 0,
            session_id: "s",
            thread_id: "t",
            ts_ms: 0,
            kind: { type: "ThreadStarted", agent_id: "a", main: true },
         },
      ]);
      const next = reduceBatch(base, [
         { v: 2, seq: 1, session_id: "s", thread_id: "t", ts_ms: 1, kind: { type: "Unknown" } },
         { v: 1, seq: 2, session_id: "s", thread_id: null, ts_ms: 1, kind: { type: "Unknown" } },
      ]);
      expect(next.items).toEqual(base.items);
      expect(next.mainThreadId).toBe(base.mainThreadId);
   });
});

describe("Shared Artifacts (ADR 0024)", () => {
   it("tracks attachments and never folds ArtifactStateChanged into uiState", () => {
      const s = fold([
         started(),
         ev({ type: "StateChanged", ops: [{ op: "add", path: "/a", value: 1 }], by: "user" }),
         ev({ type: "ArtifactAttached", id: "plan-3f9a1c", by: "agent" }, null, 10),
         ev({ type: "ArtifactAttached", id: "map-a1b2c3", by: "user" }, null, 20),
         ev(
            {
               type: "ArtifactStateChanged",
               id: "plan-3f9a1c",
               ops: [{ op: "add", path: "/b", value: 2 }],
               by: "user",
            },
            null,
         ),
         ev(
            {
               type: "ArtifactStateChanged",
               id: "plan-3f9a1c",
               ops: [{ op: "replace", path: "/a", value: 3 }],
               by: "agent",
            },
            "main",
         ),
         ev({ type: "ArtifactDetached", id: "map-a1b2c3", by: "user" }, null, 30),
      ]);
      expect(s.uiState).toEqual({ a: 1 });
      expect(s.sharedAttached).toEqual([{ id: "plan-3f9a1c", ts: 10 }]);
      expect(s.items).toEqual([]);
   });
});

describe("Review Comments", () => {
   const comment = (id: string, by: "user" | "agent" = "user") => ({
      id,
      path: "a.ts",
      line: 2,
      side: "new" as const,
      code: "x",
      text: id,
      by,
   });
   it("folds Session-level comment Events into lineComments, in any Thread", () => {
      const s = fold([
         ev({ type: "CommentAdded", comment: comment("c1") }, null, 10),
         ev({ type: "CommentAdded", comment: comment("c2", "agent") }, null, 11),
         ev({ type: "CommentEdited", id: "c1", text: "edited" }, null, 12),
         ev({ type: "CommentsSent", ids: ["c1"] }, null, 13),
         ev({ type: "CommentResolved", id: "c2", by: "user", note: null }, null, 14),
      ]);
      expect(s.lineComments.map((c) => [c.id, c.status, c.text])).toEqual([
         ["c1", "open", "edited"],
         ["c2", "resolved", "c2"],
      ]);
      expect(s.items).toEqual([]);
   });
});

describe("background jobs", () => {
   const call = (id: string, title: string, thread = "main") =>
      ev(
         {
            type: "ToolCall",
            tool_call_id: id,
            title,
            kind: "execute",
            status: "pending",
            content: [],
            locations: [],
            raw_input: null,
         },
         thread,
      );
   const launched = (id: string, jobId: string, thread = "main") =>
      ev(
         {
            type: "ToolCallUpdate",
            tool_call_id: id,
            title: null,
            kind: null,
            status: "completed",
            content: null,
            locations: null,
            raw_input: null,
            raw_output: null,
            background_job: { id: jobId, output_file: `/tmp/${jobId}.output` },
         },
         thread,
      );

   it("adds a job on launch and removes it when it ends", () => {
      let s = fold([started(), call("c1", "bun run dev"), launched("c1", "j1")]);
      expect(s.backgroundJobs).toEqual([{ id: "j1", label: "bun run dev", since: 0 }]);
      s = reduce(s, ev({ type: "BackgroundJobEnded", job_id: "j1" }));
      expect(s.backgroundJobs).toEqual([]);
   });

   it("labels a job by its id when the call's title is unknown", () => {
      const s = fold([started(), launched("c1", "j1"), launched("c1", "j1")]);
      expect(s.backgroundJobs).toEqual([{ id: "j1", label: "j1", since: 0 }]);
   });

   it("clears every Thread's jobs when the Agent process stops", () => {
      const s = fold([
         started(),
         call("c1", "sleep 100"),
         launched("c1", "j1"),
         call("c2", "sleep 200", "side"),
         launched("c2", "j2", "side"),
      ]);
      expect(s.threads.side!.backgroundJobs).toHaveLength(1);
      const after = reduce(
         s,
         ev({ type: "AgentProcessState", state: "stopped", message: "app_restart" }, null),
      );
      expect(after.backgroundJobs).toEqual([]);
      expect(after.threads.side!.backgroundJobs).toEqual([]);
      expect(after.threads.side!.process).toBeNull();
      expect(s.threads.side!.backgroundJobs).toHaveLength(1);
   });
});

describe("permission requests of an Agent's tool call", () => {
   const call = (status: string) =>
      ev({
         type: "ToolCall",
         tool_call_id: "tc1",
         title: "cargo test",
         kind: "execute",
         status,
         content: [],
         locations: [],
         raw_input: { command: "cargo test" },
      });
   const ask = ev({
      type: "PermissionRequested",
      request_id: "r1",
      tool_call: { toolCallId: "tc1", title: "cargo test", kind: "execute" },
      options: [
         { option_id: "a", name: "Allow", kind: "allow_once" },
         { option_id: "n", name: "Reject", kind: "reject_once" },
      ],
   });

   it("links the request to its running step, and marks the step when answered", () => {
      const s = fold([started(), call("pending"), ask]);
      expect(s.items[1]).toMatchObject({ type: "permission", stepId: "tc1" });
      const done = reduce(
         s,
         ev({ type: "PermissionResolved", request_id: "r1", option_id: "a", by: "view" }),
      );
      expect(done.items[0]).toMatchObject({ type: "tool", id: "tc1", approval: "you" });
   });

   it("does not link a step that already finished, or an unknown call", () => {
      expect(fold([started(), call("completed"), ask]).items[1]).toMatchObject({ stepId: null });
      expect(fold([started(), ask]).items[0]).toMatchObject({ stepId: null });
   });
});
