/** Elements whose selected text can be commented on (agent messages). */
export const QUOTABLE = "data-quotable";

/**
 * Marks a message of a Thread as quotable (`data-side`: its quote goes to that Side Thread's prompt box).
 * `from`: the quote comes from the plan or an artifact (named by `label`), not a message. Without a thread id,
 * the quote goes to the Main Thread's prompt box.
 */
export function quotableAttrs(
   threadId: string | null,
   side: boolean,
   from: { source?: "plan" | "artifact"; label?: string } = {},
) {
   return {
      [QUOTABLE]: "",
      ...(threadId && { "data-thread-id": threadId }),
      "data-side": side ? "1" : "0",
      ...(from.source && { "data-source": from.source }),
      ...(from.label && { "data-label": from.label }),
   };
}
