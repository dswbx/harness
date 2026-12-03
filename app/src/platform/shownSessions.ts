/** Sessions whose View this window shows now, with how many Views show each. */
const shown = new Map<string, number>();

/** Marks a Session as shown in this window until the returned function runs. */
export function markShown(sessionId: string): () => void {
   shown.set(sessionId, (shown.get(sessionId) ?? 0) + 1);
   return () => {
      const n = (shown.get(sessionId) ?? 1) - 1;
      if (n > 0) shown.set(sessionId, n);
      else shown.delete(sessionId);
   };
}

/** Whether this window shows the Session's View now. */
export const isShown = (sessionId: string) => shown.has(sessionId);
