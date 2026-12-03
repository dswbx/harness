import type { RowContext } from "../HitRow";
import type { OverlayItem } from "../types";
import { SessionPreview } from "./SessionPreview";

/** The preview pane for the row the keys are on. */
export function Preview({ item, ctx }: { item: OverlayItem | undefined; ctx: RowContext }) {
   if (!item) return <p className="text-sm text-muted-foreground">Nothing selected.</p>;
   switch (item.kind) {
      case "session":
         return <SessionPreview session={item.session} ctx={ctx} />;
      case "hit": {
         const s = item.hit.sessionId ? ctx.sessions.get(item.hit.sessionId) : undefined;
         return s ? (
            <SessionPreview session={s} ctx={ctx} snippet={item.hit.snippet} />
         ) : (
            <div className="flex flex-col gap-2">
               <h3 className="text-base font-semibold">{item.hit.title}</h3>
               <p className="text-sm text-muted-foreground">{item.hit.snippet}</p>
            </div>
         );
      }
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
