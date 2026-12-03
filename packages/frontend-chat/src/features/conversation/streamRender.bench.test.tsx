// @vitest-environment happy-dom
import type { Event, SessionApi } from "@harness/api";
import { Row } from "@harness/frontend-kit/conversation";
import { initialState, type ThreadState } from "@harness/frontend-kit/state";
import { TooltipProvider } from "@harness/ui";
import { act, cleanup, render } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { syntheticLog } from "../../state/syntheticLog";
import { reduceBatch } from "../renderUi/chatReducer";
import { useRows } from "./MessageList";

// Counts what a row costs: every `<Markdown>` render is a parse of its text. The rows (kit) import
// Markdown inside the kit, so the kit's module is mocked by its path (tests may reach into packages).
const renders = vi.hoisted(() => ({ n: 0, texts: [] as string[] }));
vi.mock("../../../../frontend-kit/src/markdown/Markdown", () => ({
   Markdown: ({ children }: { children: string }) => {
      renders.n++;
      renders.texts.push(children);
      return null;
   },
}));

afterEach(cleanup);

const VISIBLE = 25;
const api = { sessionId: "s" } as unknown as SessionApi;
const noop = () => {};

const chunk = (seq: number): Event => ({
   v: 1,
   seq,
   session_id: "s",
   thread_id: "main",
   ts_ms: 0,
   kind: { type: "AgentMessageChunk", text: "more words " },
});

/** The visible rows of a Thread, wired like `MessageList` wires them. */
function Rows({ state }: { state: ThreadState }) {
   const { ui, rows, subagents } = useRows(state.items, state.sharedAttached);
   const shown = rows.slice(-VISIBLE);
   return (
      <>
         {shown.map((r, i) => (
            <Row
               key={r.id}
               item={r}
               api={api}
               view={ui.inline.get(r.id)}
               onOpenDiff={noop}
               subagents={subagents}
               active
               streaming={i === shown.length - 1}
               threadId="main"
               side={false}
            />
         ))}
      </>
   );
}

describe("rendering one streamed chunk in a long Session", () => {
   it("re-renders only the row that changed", () => {
      let state = reduceBatch(initialState(), [...syntheticLog(), chunk(30_000)]);
      const ui = render(
         <TooltipProvider>
            <Rows state={state} />
         </TooltipProvider>,
      );
      const first = renders.n;
      let spent = 0;
      let worst = 0;
      for (let i = 0; i < 10; i++) {
         renders.n = 0;
         renders.texts = [];
         state = reduceBatch(state, [chunk(30_001 + i)]);
         const t0 = performance.now();
         act(() =>
            ui.rerender(
               <TooltipProvider>
                  <Rows state={state} />
               </TooltipProvider>,
            ),
         );
         spent += performance.now() - t0;
         worst = Math.max(worst, renders.n);
         // The streaming (last) row renders exactly once, every other row not at all.
         const last = state.items.at(-1) as { text: string };
         expect(renders.n).toBe(1);
         expect(renders.texts).toEqual([last.text]);
      }
      console.log(
         `stream chunk: ${first} message renders for the first paint of ${VISIBLE} rows, ` +
            `then at most ${worst} per chunk, ${(spent / 10).toFixed(2)} ms per commit`,
      );
      expect(worst).toBeLessThanOrEqual(1);
   });
});
