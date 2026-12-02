import type { AttachmentInput, SessionApi } from "@harness/api";
import { composerKey, lineCommentIds } from "../review/reviewComments";
import type { PendingMessage } from "./pendingMessages";
import { deliverPending } from "./usePendingSend";

/**
 * Starts a Side Thread (`start`: as `SessionApi.startSideThread`) and sends its first message. With
 * `item` (the prompt box's pending message) the message shows in the new Thread's composer at once
 * (starting the Agent, and forking, takes a while) and its line comments are marked sent; a failed
 * send shows on its row with Retry. Throws when the Thread does not start; else returns its id and
 * the send, which the caller awaits after it showed the Thread.
 */
export async function startSideThreadWith(
   api: Pick<SessionApi, "sessionId" | "startSideThread" | "prompt">,
   start: Parameters<SessionApi["startSideThread"]>[0],
   text: string,
   attachments: AttachmentInput[],
   item?: PendingMessage,
): Promise<{ threadId: string; sent: Promise<unknown> }> {
   const { thread_id } = await api.startSideThread(start);
   const sent = item
      ? deliverPending(
           composerKey(api.sessionId, thread_id),
           item,
           0,
           () => api.prompt(text, attachments, thread_id, lineCommentIds(item.comments)),
           // Its row says it was not sent, with Retry.
           () => {},
        )
      : api.prompt(text, attachments, thread_id);
   return { threadId: thread_id, sent };
}
