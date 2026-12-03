import { formatAgeAgo, type SessionSummary } from "@harness/api";
import { Badge } from "@harness/ui";
import { type ReactNode, useEffect, useState } from "react";
import { branchOf } from "../../sessions/sessionGroups";
import { type RowContext, toneOf } from "../HitRow";
import { readLatest, TurnList } from "./MessagePreview";
import { type PreviewTurn, turnsAround } from "./turns";

const TONE_BADGE = {
   running: <Badge variant="success">Running</Badge>,
   waits: <Badge variant="warning">Waits for you</Badge>,
   error: <Badge variant="destructive">Error</Badge>,
   idle: <Badge variant="secondary">Idle</Badge>,
};

function Field({ label, children }: { label: string; children: ReactNode }) {
   return (
      <>
         <dt className="text-muted-foreground">{label}</dt>
         <dd className="min-w-0 truncate">{children}</dd>
      </>
   );
}

type Latest = { turns: PreviewTurn[] } | { error: string } | null;

/**
 * The Session's last Turns of the Main Thread, so a title hit or a recent Session still shows what it is about.
 * With a query, a note says no message matched (a message hit is its own row).
 */
function LatestTurns({ session, ctx }: { session: SessionSummary; ctx: RowContext }) {
   const [state, setState] = useState<Latest>(null);
   useEffect(() => {
      let live = true;
      setState(null);
      readLatest(ctx.client, session.id).then(
         ({ events, mainThread }) =>
            live && setState({ turns: turnsAround(events, mainThread, Number.MAX_SAFE_INTEGER) }),
         (e) => live && setState({ error: String(e) }),
      );
      return () => {
         live = false;
      };
   }, [ctx.client, session.id]);
   const label = ctx.query.trim() ? "No message matches · latest messages" : "Latest messages";
   return (
      <div className="flex flex-col gap-2">
         <h4 className="text-xs font-medium text-muted-foreground">{label}</h4>
         {state === null && <p className="text-sm text-muted-foreground">Loading…</p>}
         {state && "error" in state && (
            <p className="text-sm text-destructive">Could not read the log: {state.error}</p>
         )}
         {state && "turns" in state && state.turns.length === 0 && (
            <p className="text-sm text-muted-foreground">No messages yet.</p>
         )}
         {state && "turns" in state && <TurnList turns={state.turns} query={ctx.query} />}
      </div>
   );
}

/** A Session in the preview pane: state, Agent, folder, branch, PR and times. `snippet`: a hit's text. */
export function SessionPreview({
   session: s,
   ctx,
   snippet,
}: {
   session: SessionSummary;
   ctx: RowContext;
   snippet?: string;
}) {
   const ws = s.workspace;
   const branch = branchOf(ws);
   return (
      <div className="flex flex-col gap-4">
         <div className="flex flex-col gap-2">
            <h3 className="text-base font-semibold leading-snug">{s.title}</h3>
            <div>{TONE_BADGE[toneOf(s)]}</div>
         </div>
         {snippet && (
            <p className="rounded-md border bg-background p-3 text-sm leading-relaxed">{snippet}</p>
         )}
         <dl className="grid grid-cols-[auto_1fr] gap-x-4 gap-y-1.5 text-xs">
            <Field label="Agent">{ctx.agentName(s.agent_id)}</Field>
            <Field label="Folder">
               <span title={s.folder}>{s.quick ? "Quick" : s.folder}</span>
            </Field>
            {branch && <Field label="Branch">{branch}</Field>}
            {ws.pr != null && <Field label="Pull request">#{ws.pr}</Field>}
            <Field label="Updated">{formatAgeAgo(s.updated_ms, ctx.now)}</Field>
            <Field label="Created">{formatAgeAgo(s.created_ms, ctx.now)}</Field>
         </dl>
         {s.log_error && <p className="text-xs text-destructive">{s.log_error}</p>}
         <LatestTurns key={s.id} session={s} ctx={ctx} />
      </div>
   );
}
