import type { Event, HarnessClient } from "@harness/api";
import { Markdown } from "@harness/frontend-kit/markdown";
import { cn } from "@harness/ui";
import { useEffect, useRef, useState } from "react";
import { Highlighted, useQueryHighlight } from "../highlight";
import type { OverlayHit } from "../types";
import { type PreviewTurn, turnsAround } from "./turns";

/** How far around the hit a preview reads, and how many pages at most. */
const SPAN = 400;
const PAGES = 4;
/** Text of a message that is not the hit, cut to this length. */
const CLIP = 600;

/** The log around `seq`, read page by page (ADR 0029). */
export async function readAround(
   client: HarnessClient,
   sessionId: string,
   seq: number,
): Promise<Event[]> {
   const api = client.sessionApi(sessionId);
   const to = seq + SPAN;
   let from = Math.max(0, seq - SPAN);
   const out: Event[] = [];
   for (let i = 0; i < PAGES; i++) {
      const page = await api.readLogPage(from, to);
      out.push(...page.events);
      const last = page.events.at(-1);
      if (!page.more || !last) break;
      from = last.seq + 1;
   }
   return out;
}

/**
 * The newest Events of a Session's log and its Main Thread id. A probe past the end gives the next `seq`;
 * the first Events hold the Main Thread's `ThreadStarted`.
 */
export async function readLatest(
   client: HarnessClient,
   sessionId: string,
): Promise<{ events: Event[]; mainThread: string | null }> {
   const api = client.sessionApi(sessionId);
   const [{ end }, head] = await Promise.all([
      api.readLogPage(Number.MAX_SAFE_INTEGER),
      api.readLogPage(0, 32),
   ]);
   const started = head.events.find((e) => e.kind.type === "ThreadStarted" && e.kind.main);
   const events = end > 0 ? await readAround(client, sessionId, Math.max(0, end - SPAN)) : [];
   const lastTurn = [...events].reverse().find((e) => e.kind.type === "TurnStarted");
   return { events, mainThread: started?.thread_id ?? lastTurn?.thread_id ?? null };
}

/** Turns as message cards; the message keyed by `hitSeq` is outlined and gets `hitRef`. */
export function TurnList({
   turns,
   query,
   hitSeq,
   hitRef,
}: {
   turns: PreviewTurn[];
   query: string;
   hitSeq?: number | null;
   hitRef?: React.Ref<HTMLDivElement>;
}) {
   const box = useRef<HTMLDivElement>(null);
   useQueryHighlight(box, query, turns);
   return (
      <div ref={box} className="flex flex-col gap-3">
         {turns.map((t) => (
            <div key={t.seq} className="flex flex-col gap-2 border-b pb-3 last:border-b-0">
               {t.messages.map((m) => {
                  const isHit = m.seq === hitSeq;
                  const text =
                     !isHit && m.text.length > CLIP ? `${m.text.slice(0, CLIP)}…` : m.text;
                  return (
                     <div
                        key={m.seq}
                        ref={isHit ? hitRef : undefined}
                        data-hit={isHit || undefined}
                        className={cn(
                           "break-words rounded-md p-2.5 text-sm leading-relaxed",
                           m.role === "user" ? "bg-muted" : "bg-background",
                           isHit && "ring-2 ring-sky-500/70",
                        )}
                     >
                        <div className="mb-1 text-[11px] font-medium text-muted-foreground">
                           {m.role === "user" ? "You" : "Agent"}
                        </div>
                        <Markdown className="select-text" breaks={m.role === "user"} plainCode>
                           {text}
                        </Markdown>
                     </div>
                  );
               })}
            </div>
         ))}
      </div>
   );
}

type State = { turns: PreviewTurn[] } | { error: string } | null;

/** A message hit: 2 Turns before and after it, the hit outlined and scrolled to, the query's words marked. */
export function MessagePreview({
   hit,
   client,
   query,
   sessionTitle,
}: {
   hit: OverlayHit;
   client: HarnessClient;
   query: string;
   sessionTitle: string;
}) {
   const [state, setState] = useState<State>(null);
   const target = useRef<HTMLDivElement>(null);
   const { sessionId, seq, threadId } = hit;
   useEffect(() => {
      if (!sessionId || seq === null) return;
      let live = true;
      setState(null);
      readAround(client, sessionId, seq).then(
         (events) => live && setState({ turns: turnsAround(events, threadId, seq) }),
         (e) => live && setState({ error: String(e) }),
      );
      return () => {
         live = false;
      };
   }, [client, sessionId, seq, threadId]);
   const turns = state && "turns" in state ? state.turns : null;
   useEffect(() => {
      if (turns) target.current?.scrollIntoView({ block: "center" });
   }, [turns]);

   return (
      <div className="flex flex-col gap-3">
         <h3 className="select-text text-base font-semibold leading-snug">{sessionTitle}</h3>
         {state === null && <p className="text-sm text-muted-foreground">Loading…</p>}
         {state && "error" in state && (
            <p className="select-text text-sm text-destructive">
               Could not read the log: {state.error}
            </p>
         )}
         {turns?.length === 0 && (
            <p className="select-text rounded-md border bg-background p-3 text-sm">
               <Highlighted text={hit.snippet} ranges={hit.snippetRanges} />
            </p>
         )}
         {turns && <TurnList turns={turns} query={query} hitSeq={seq} hitRef={target} />}
      </div>
   );
}
