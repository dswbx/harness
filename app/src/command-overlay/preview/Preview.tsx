import { panelPreview } from "../../platform/frontends";
import { MeaningBadge, type RowContext } from "../HitRow";
import type { OverlayHit, OverlayItem } from "../types";
import { MessagePreview } from "./MessagePreview";
import { PanelPreview } from "./PanelPreview";
import { SessionPreview } from "./SessionPreview";
import { TerminalPreview } from "./TerminalPreview";
import { TextPreview } from "./TextPreview";

/** Above the preview of a hit found by meaning: the badge and what it means. Stays put while the preview scrolls. */
export function MeaningNote() {
   return (
      <div className="flex shrink-0 items-center gap-2 border-b px-5 py-2.5">
         <MeaningBadge />
         <p className="text-xs text-muted-foreground">
            Matched by meaning, not by the exact words of the query.
         </p>
      </div>
   );
}

/** A search hit's preview, by kind (ADR 0037): each reads the real source, so it shows the current text. */
function HitPreview({ hit, ctx }: { hit: OverlayHit; ctx: RowContext }) {
   const s = hit.sessionId ? ctx.sessions.get(hit.sessionId) : undefined;
   switch (hit.kind) {
      case "user_message":
      case "agent_message":
         return hit.sessionId && hit.seq !== null ? (
            <MessagePreview
               hit={hit}
               client={ctx.client}
               query={ctx.query}
               sessionTitle={s?.title ?? hit.title}
            />
         ) : (
            <TextPreview hit={hit} label="Message" />
         );
      case "panel":
         return hit.sessionId && hit.path ? (
            <PanelPreview
               hit={hit}
               client={ctx.client}
               query={ctx.query}
               sessionTitle={s?.title ?? null}
               Rendered={panelPreview(s?.frontend_id)}
            />
         ) : (
            <TextPreview hit={hit} label="Panel" />
         );
      case "terminal":
      case "app":
         return <TerminalPreview hit={hit} sessionTitle={s?.title ?? null} />;
      case "shared_artifact":
         return <TextPreview hit={hit} label="Shared artifact" />;
      case "task":
         return <TextPreview hit={hit} label="Task" />;
      case "session":
         return s ? (
            <SessionPreview session={s} ctx={ctx} />
         ) : (
            <TextPreview hit={hit} label="Session" />
         );
   }
}

/** The preview pane for the row the keys are on. */
export function Preview({ item, ctx }: { item: OverlayItem | undefined; ctx: RowContext }) {
   if (!item) return <p className="text-sm text-muted-foreground">Nothing selected.</p>;
   switch (item.kind) {
      case "session":
         return <SessionPreview session={item.session} ctx={ctx} />;
      case "hit":
         return <HitPreview key={item.key} hit={item.hit} ctx={ctx} />;
      case "panel": {
         const s = ctx.sessions.get(item.sessionId);
         return (
            <div className="flex flex-col gap-2">
               <h3 className="text-base font-semibold">{item.title}</h3>
               <p className="text-sm text-muted-foreground">
                  Opens this panel{s ? ` in “${s.title}”` : ""}.
               </p>
            </div>
         );
      }
      case "command": {
         const Icon = item.command.icon;
         return (
            <div className="flex flex-col gap-2">
               <h3 className="flex items-center gap-2 text-base font-semibold">
                  <Icon className="size-4" /> {item.command.title}
               </h3>
               {item.command.shortcut && (
                  <p className="text-sm text-muted-foreground">Shortcut: {item.command.shortcut}</p>
               )}
            </div>
         );
      }
   }
}
