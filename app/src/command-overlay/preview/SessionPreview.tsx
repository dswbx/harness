import { formatAgeAgo, type SessionSummary } from "@harness/api";
import { Badge } from "@harness/ui";
import type { ReactNode } from "react";
import { branchOf } from "../../sessions/sessionGroups";
import { type RowContext, toneOf } from "../HitRow";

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
      </div>
   );
}
