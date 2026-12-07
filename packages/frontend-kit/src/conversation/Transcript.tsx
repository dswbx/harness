import type { DiffScope, SessionApi } from "@harness/api";
import { VirtualList, type VirtualListHandle } from "@harness/ui";
import { type ReactNode, type Ref, useMemo, useRef } from "react";
import { PlanContext, type PlanCtx } from "../plan/PlanNote";
import { PendingRow } from "../prompt/pending/PendingRow";
import { hasArrived, usePendingMessages } from "../prompt/pendingMessages";
import { composerKey } from "../review/reviewComments";
import type { Item, ThreadState } from "../state/reducer";
import { waitsForUser } from "../state/waiting";
import type { ThreadSubagent } from "../toolDisplay";
import { WaitingForUser } from "../toolDisplay/waiting";
import { Row, type TranscriptSlots } from "./Row";
import { TaskListCard } from "./TaskListCard";
import { type InlineViews, stabilizeRows, threadRowsOf } from "./threadRows";
import { Working } from "./Working";

/**
 * A Thread's items split into rows: resolved permissions and subagent calls folded away, rows that
 * `inline` hides left out (chat: render_ui calls moved to slots). Keep `inline` stable: a new object
 * recomputes the rows.
 */
export function useThreadRows(items: Item[], inline?: InlineViews) {
   // Kept apart from the shared result: what did not change keeps its identity, so rows can bail out.
   const last = useRef<ReturnType<typeof threadRowsOf> | null>(null);
   return useMemo(
      () => (last.current = stabilizeRows(last.current, threadRowsOf(items, inline))),
      [items, inline],
   );
}

type ListProps = {
   api: SessionApi;
   state: ThreadState;
   threadId: string;
   side: boolean;
   /** What the Frontend adds to rows (Frontend Tool calls, anchors). */
   slots?: TranscriptSlots;
   /** The views and hidden rows of Frontend Tool calls, by item id (see `threadRows`). */
   inline?: InlineViews;
   onOpenDiff: (s: DiffScope) => void;
   /** Opens the Plan panel at a plan version. Without it, plans show inline (no panel). */
   onOpenPlan?: (requestId: string) => void;
   /** Shown when there are no rows. Null: nothing (the Session Log is not here yet). */
   empty: string | null;
   handle?: Ref<VirtualListHandle>;
   /** Height of the bar over the list's bottom (`ScrollUnder`), kept free at the end. */
   inset?: number;
   /** The rows' column (width and padding); default the chat's wide column. */
   columnClassName?: string;
   /**
    * Shown above the first row, and scrolls with the rows (e.g. a side chat's context): what is not
    * worth a fixed bar. With no rows, above the pending messages.
    */
   lead?: ReactNode;
};

/**
 * One Thread's transcript, with no dock or shell around it: `state` is the Thread's state (see
 * `threadState`). Rows are computed here; `TranscriptList` takes rows computed by the caller.
 */
export function Transcript(props: ListProps) {
   const { rows, subagents } = useThreadRows(props.state.items, props.inline);
   return <TranscriptList {...props} rows={rows} subagents={subagents} />;
}

/** The message list of one Thread (the Main Thread's, or a Side Thread's), with its rows. */
export function TranscriptList({
   handle,
   api,
   state,
   threadId,
   side,
   slots,
   inline,
   rows,
   subagents,
   onOpenDiff,
   onOpenPlan,
   empty,
   inset = 0,
   columnClassName = "mx-auto max-w-3xl px-10",
   lead,
}: ListProps & {
   rows: ReturnType<typeof useThreadRows>["rows"];
   subagents: Map<string, ThreadSubagent>;
}) {
   const running = state.turnId !== null;
   const { turnId, items } = state;
   const waiting = useMemo(() => waitsForUser({ turnId, items }), [turnId, items]);
   const composer = composerKey(api.sessionId, side ? threadId : null);
   const userCount = useMemo(
      () => state.items.filter((i) => i.type === "user").length,
      [state.items],
   );
   // Filtered here, not after the fact, so a message never shows twice for a frame.
   const pending = usePendingMessages(composer).filter((p) => !hasArrived(p, userCount));
   // The Task List of the running Turn sits at the end, above Working. Otherwise it stays where
   // its Turn left it: before the row holding item `taskListAt` (none: at the end).
   const tasks = state.taskList.length > 0;
   const live = running && state.taskListTurn === state.turnId;
   const taskRow = useMemo(() => {
      if (!tasks || live) return null;
      const index = new Map(state.items.map((it, n) => [it.id, n]));
      const r = rows.findIndex((row) => (index.get(row.id) ?? -1) >= state.taskListAt);
      return r === -1 ? null : r;
   }, [tasks, live, state.items, state.taskListAt, rows]);
   const plans = useMemo<PlanCtx>(
      () => ({
         plans: state.plans,
         configOptions: state.configOptions,
         modeNames: state.modeNames,
         open: onOpenPlan,
      }),
      [state.plans, state.configOptions, state.modeNames, onOpenPlan],
   );
   return (
      <PlanContext value={plans}>
         <WaitingForUser value={waiting}>
            <VirtualList
               handle={handle}
               count={rows.length}
               getKey={(i) => rows[i]!.id}
               estimateSize={72}
               gap={24}
               className="@container"
               scrollbarClassName="z-10 [&>*]:bg-[color-mix(in_oklch,var(--border),var(--foreground)_6%)]"
               innerClassName={`${columnClassName} pb-3 pt-4`}
               empty={
                  empty !== null &&
                  pending.length === 0 && (
                     <>
                        {lead && <div className="pt-4">{lead}</div>}
                        <p className="py-16 text-center text-sm text-muted-foreground">{empty}</p>
                     </>
                  )
               }
               renderRow={(i) => (
                  <>
                     {i === 0 && lead && <div className="mb-6">{lead}</div>}
                     {i === taskRow && <TaskListCard entries={state.taskList} className="mb-6" />}
                     <Row
                        item={rows[i]!}
                        api={api}
                        slots={slots}
                        view={inline?.get(rows[i]!.id)}
                        onOpenDiff={onOpenDiff}
                        subagents={subagents}
                        active={running}
                        streaming={running && i === rows.length - 1}
                        threadId={threadId}
                        side={side}
                     />
                     {slots?.afterRow?.(rows[i]!.id)}
                  </>
               )}
               footer={
                  <>
                     {/* With no rows yet, the list's top padding is not there. */}
                     {rows.length === 0 && pending.length > 0 && <div className="h-4" />}
                     {rows.length === 0 && pending.length > 0 && lead && (
                        <div className="mb-6">{lead}</div>
                     )}
                     {pending.map((p) => (
                        <PendingRow key={p.id} item={p} state={state} composer={composer} />
                     ))}
                     {tasks && taskRow === null && (
                        <TaskListCard entries={state.taskList} className="mb-4" />
                     )}
                     <Working since={state.turnStartedAt} waiting={waiting} />
                     <div style={{ height: inset }} />
                  </>
               }
            />
         </WaitingForUser>
      </PlanContext>
   );
}
