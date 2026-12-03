import type { SessionApi } from "@harness/api";
import { FileRefProvider, PrRefProvider, useSessionLog } from "@harness/frontend-kit";
import { MasterChat } from "../chat/MasterChat";
import { canvasReducer } from "../chat/reducer";
import { SideChats } from "../side/SideChats";

/**
 * The chats over the board: the side chats' pins and popover, and the Master Chat. One fold of the
 * Session Log feeds both. Must render inside `BoardView`.
 */
export function Chats(props: { api: SessionApi; onRightInset: (px: number) => void }) {
   return (
      <PrRefProvider api={props.api}>
         <FileRefProvider api={props.api}>
            <ChatsBody {...props} />
         </FileRefProvider>
      </PrRefProvider>
   );
}

function ChatsBody({ api, onRightInset }: { api: SessionApi; onRightInset: (px: number) => void }) {
   // `inert`: a cached fold not confirmed whole yet can be behind the log (`useSessionLog`).
   const { state, inert } = useSessionLog(api, canvasReducer);
   return (
      <>
         <SideChats api={api} state={state} inert={inert} />
         <MasterChat api={api} state={state} inert={inert} onRightInset={onRightInset} />
      </>
   );
}
