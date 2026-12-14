import type { AgentSwitch, SessionApi } from "@harness/api";
import { FileRefProvider } from "@harness/frontend-kit/files";
import { PrRefProvider } from "@harness/frontend-kit/prRefs";
import { SelectionComment } from "@harness/frontend-kit/review";
import { useSessionLog } from "@harness/frontend-kit/state";
import { useEffect } from "react";
import { useBoard } from "../board/board";
import { MasterChat } from "../chat/MasterChat";
import { canvasReducer } from "../chat/reducer";
import { CommentLayer } from "../comments/CommentLayer";
import { SideChats } from "../side/SideChats";

/**
 * The chats over the board: the side chats' pins and popover, the comments, and the Master Chat. One fold of the
 * Session Log feeds both. Must render inside `BoardView`.
 */
type ChatsProps = {
   api: SessionApi;
   onRightInset: (px: number) => void;
   agentSwitch?: AgentSwitch;
};

export function Chats(props: ChatsProps) {
   return (
      <PrRefProvider api={props.api}>
         <FileRefProvider api={props.api}>
            <ChatsBody {...props} />
         </FileRefProvider>
      </PrRefProvider>
   );
}

function ChatsBody({ api, onRightInset, agentSwitch }: ChatsProps) {
   // `inert`: a cached fold not confirmed whole yet can be behind the log (`useSessionLog`).
   const { state, inert } = useSessionLog(api, canvasReducer);
   // Html elements' frames show the Session State: the same fold gives it.
   const store = useBoard().store;
   useEffect(() => store.setSessionState(state.uiState), [store, state.uiState]);
   return (
      <>
         <SideChats api={api} state={state} inert={inert} />
         <CommentLayer />
         <MasterChat
            api={api}
            state={state}
            inert={inert}
            onRightInset={onRightInset}
            agentSwitch={agentSwitch}
         />
         {/* Select text in a message, then "Add comment": the quote goes to that chat's prompt box. */}
         <SelectionComment sessionId={api.sessionId} />
      </>
   );
}
