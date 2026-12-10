import type { AttachmentInput, SessionApi } from "@harness/api";
import { composerKey, lineCommentIds } from "../review/reviewComments";
import type { PendingMessage } from "./pendingMessages";
import { deliverPending } from "./usePendingSend";

/**
 * Starts a Side Thread (`start`: as `SessionApi.startSideThread`) and sends its first message (see
 * `sendFirstMessage`). Throws when the Thread does not start; else returns its id and the send, which the
 * caller awaits after it showed the Thread.
 */
export async function startSideThreadWith(
   api: Pick<SessionApi, "sessionId" | "startSideThread" | "prompt">,
   start: Parameters<SessionApi["startSideThread"]>[0],
   text: string,
   attachments: AttachmentInput[],
   item?: PendingMessage,
): Promise<{ threadId: string; sent: Promise<unknown> }> {
   const { thread_id } = await api.startSideThread(start);
   return { threadId: thread_id, sent: sendFirstMessage(api, thread_id, text, attachments, item) };
}

/**
 * Sends the first message of a Side Thread that just started. With `item` (the prompt box's pending
 * message) the message shows in the Thread's composer at once (starting the Agent, and forking, takes a
 * while) and its line comments are marked sent; a failed send shows on its row with Retry. For a caller
 * that does its own steps between the start and the send (the chat's Inline Threads).
 */
export function sendFirstMessage(
   api: Pick<SessionApi, "sessionId" | "prompt">,
   threadId: string,
   text: string,
   attachments: AttachmentInput[],
   item?: PendingMessage,
): Promise<unknown> {
   const send = () => {
      const ids = item ? lineCommentIds(item.comments) : [];
      const voice = (item?.voice ?? []).map((v) => v.recordingId);
      if (voice.length) return api.prompt(text, attachments, threadId, ids, voice);
      return ids.length
         ? api.prompt(text, attachments, threadId, ids)
         : api.prompt(text, attachments, threadId);
   };
   return item
      ? deliverPending(
           composerKey(api.sessionId, threadId),
           item,
           0,
           send,
           // Its row says it was not sent, with Retry.
           () => {},
        )
      : send();
}
