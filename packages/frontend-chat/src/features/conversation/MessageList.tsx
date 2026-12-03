import type { DiffScope, SessionApi } from "@harness/api";
import type { TranscriptSlots } from "@harness/frontend-kit/conversation";
import { TranscriptList, useThreadRows } from "@harness/frontend-kit/conversation";
import type { Item, ThreadState } from "@harness/frontend-kit/state";
import type { ThreadSubagent } from "@harness/frontend-kit/toolDisplay";
import type { VirtualListHandle } from "@harness/ui";
import { type Ref, useMemo } from "react";
import { AnchoredText } from "../inlineThreads/anchors";
import { FrontendToolRow } from "../renderUi/FrontendToolCard";
import type { UiEnv } from "../renderUi/RenderUi";
import { renderUiOf } from "../renderUi/renderUiOf";
import type { RawNode } from "../renderUi/tools";

/** A Thread's items split into rows: render_ui calls moved to slots, resolved permissions and subagent calls folded away. */
export function useRows(
   items: Item[],
   sharedAttached?: ThreadState["sharedAttached"],
   panelEdits?: ThreadState["panelEdits"],
) {
   const ui = useMemo(
      () => renderUiOf(items, sharedAttached, panelEdits),
      [items, sharedAttached, panelEdits],
   );
   // Resolved permission cards render nothing; keep them out of the virtual list. So do render_ui
   // calls that moved to a slot or were replaced by a later call with their id.
   // Subagent tool calls go inside their Task call's card.
   const { rows, subagents } = useThreadRows(items, ui.inline);
   return { ui, rows, subagents };
}

/** Chat's additions to a Thread's rows: render_ui calls, and Inline Thread anchors on the Main Thread. */
export function useChatSlots(env: UiEnv): TranscriptSlots {
   return useMemo(
      () => ({
         AnchoredText,
         frontendTool: ({ item, view, threadId, side }) => (
            <FrontendToolRow
               item={item}
               env={env}
               view={view as { root: RawNode; files: Record<string, string> } | undefined}
               threadId={threadId}
               side={side}
            />
         ),
      }),
      [env],
   );
}

/** The message list of one Thread (the Main Thread's, or a Side Thread's in the panel). */
export function MessageList({
   env,
   ui,
   ...props
}: {
   api: SessionApi;
   state: ThreadState;
   threadId: string;
   side: boolean;
   env: UiEnv;
   ui: ReturnType<typeof useRows>["ui"];
   rows: ReturnType<typeof useRows>["rows"];
   subagents: Map<string, ThreadSubagent>;
   onOpenDiff: (s: DiffScope) => void;
   /** Opens the Plan panel at a plan version. Without it, plans show inline (no panel). */
   onOpenPlan?: (requestId: string) => void;
   /** Shown when there are no rows. Null: nothing (the Session Log is not here yet). */
   empty: string | null;
   handle?: Ref<VirtualListHandle>;
   /** Height of the bar over the list's bottom (`ScrollUnder`), kept free at the end. */
   inset?: number;
}) {
   return <TranscriptList {...props} inline={ui.inline} slots={useChatSlots(env)} />;
}
