import { createSessionApi, type FrontendRequest, type Transport } from "@harness/api";
import { useEffect, useState } from "react";
import { requestView } from "./frontends";
import { isShown } from "./shownSessions";

/**
 * How long a window that does not show the request's Session waits before it claims the request, so a
 * window that shows it wins: there the Frontend's state is on screen (the canvas's undo and receipts).
 */
export const CLAIM_DELAY_MS = 400;

/**
 * Lets Frontends answer the requests of Frontend Tools with `replies`, in any window. Every window
 * claims each request it can answer (`claimFrontendRequest`); the core gives it to the first claim
 * only, and only that window runs the Frontend's `Request`, so a request runs once in all windows.
 */
export function FrontendRequests({ transport }: { transport: Transport }) {
   const [requests, setRequests] = useState<FrontendRequest[]>([]);
   useEffect(() => {
      let stop = false;
      let off: (() => void) | undefined;
      const timers = new Set<ReturnType<typeof setTimeout>>();
      const claim = (e: FrontendRequest) =>
         createSessionApi(transport, e.session_id)
            .claimFrontendRequest(e.request_id)
            .then((mine) => {
               if (mine && !stop) setRequests((l) => [...l, e]);
            })
            .catch((err) => console.error("claiming a Frontend request", err));
      void transport
         .subscribeApp((e) => {
            if (e.type !== "FrontendRequest" || !requestView(e)) return;
            if (isShown(e.session_id)) return void claim(e);
            const t = setTimeout(() => {
               timers.delete(t);
               void claim(e);
            }, CLAIM_DELAY_MS);
            timers.add(t);
         })
         .then((u) => (stop ? u() : (off = u)));
      return () => {
         stop = true;
         off?.();
         for (const t of timers) clearTimeout(t);
      };
   }, [transport]);
   return requests.map((request) => {
      const Request = requestView(request);
      if (!Request) return null;
      return (
         <Request
            key={request.request_id}
            api={createSessionApi(transport, request.session_id)}
            request={request}
            onDone={() => setRequests((l) => l.filter((r) => r !== request))}
         />
      );
   });
}
