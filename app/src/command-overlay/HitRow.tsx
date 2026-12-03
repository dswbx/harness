import { baseName, formatAge, type SessionSummary } from "@harness/api";
import { Badge, CommandItem, cn } from "@harness/ui";
import {
   AppWindow,
   Bot,
   FileText,
   type LucideIcon,
   MessageSquare,
   PanelRight,
   Share2,
   SquareCheck,
   SquareTerminal,
   User,
} from "lucide-react";
import { branchOf } from "../sessions/sessionGroups";
import type { HitKind, OverlayItem } from "./types";

/** A Session's state as a row shows it. */
export type Tone = "running" | "waits" | "error" | "idle";

export const toneOf = (s: SessionSummary): Tone =>
   s.log_error
      ? "error"
      : s.status === "needs_attention"
        ? "waits"
        : s.status === "working"
          ? "running"
          : "idle";

const DOT: Record<Tone, string> = {
   running: "bg-emerald-500",
   waits: "bg-amber-500",
   error: "bg-destructive",
   idle: "bg-muted-foreground/40",
};
const TONE_LABEL: Record<Tone, string> = {
   running: "Running",
   waits: "Waits for you",
   error: "Error",
   idle: "Idle",
};

const HIT_ICON: Record<HitKind, LucideIcon> = {
   session: MessageSquare,
   user_message: User,
   agent_message: Bot,
   panel: FileText,
   shared_artifact: Share2,
   task: SquareCheck,
   terminal: SquareTerminal,
   app: AppWindow,
};

/** The type icon in a rounded box, with the Session's status dot on its corner. */
function TypeIcon({ icon: Icon, tone }: { icon: LucideIcon; tone?: Tone }) {
   return (
      <span className="relative grid size-8 shrink-0 place-items-center rounded-md border bg-background text-muted-foreground">
         <Icon className="size-4" />
         {tone && (
            <span
               role="img"
               aria-label={TONE_LABEL[tone]}
               className={cn(
                  "absolute -right-0.5 -bottom-0.5 size-2.5 rounded-full ring-2 ring-popover",
                  DOT[tone],
                  tone === "running" && "animate-pulse",
               )}
            />
         )}
      </span>
   );
}

/** Agent · folder · branch · age. */
export function metaLine(s: SessionSummary, agentName: (id: string) => string, now: number) {
   return [
      agentName(s.agent_id),
      s.quick ? "Quick" : baseName(s.folder),
      branchOf(s.workspace),
      formatAge(s.updated_ms, now),
   ]
      .filter(Boolean)
      .join(" · ");
}

export type RowContext = {
   sessions: ReadonlyMap<string, SessionSummary>;
   agentName: (id: string) => string;
   now: number;
};

/** What a row draws: icon and tone, title, meta line, chips, match badge. */
function rowParts(item: OverlayItem, ctx: RowContext) {
   switch (item.kind) {
      case "session": {
         const s = item.session;
         return {
            icon: MessageSquare,
            tone: toneOf(s),
            title: s.title,
            meta: metaLine(s, ctx.agentName, ctx.now),
            match: item.match,
         };
      }
      case "panel":
         return { icon: PanelRight, title: item.title, meta: "Panel" };
      case "command":
         return {
            icon: item.command.icon,
            title: item.command.title,
            shortcut: item.command.shortcut,
         };
      case "hit": {
         const { hit } = item;
         const s = hit.sessionId ? ctx.sessions.get(hit.sessionId) : undefined;
         return {
            icon: HIT_ICON[hit.kind],
            tone: s ? toneOf(s) : undefined,
            title: hit.title,
            meta: [
               hit.snippet,
               s ? metaLine(s, ctx.agentName, ctx.now) : formatAge(hit.tsMs, ctx.now),
            ]
               .filter(Boolean)
               .join(" · "),
            match: hit.match,
            more: hit.moreInSession,
         };
      }
   }
}

/**
 * One row of the overlay (the "Command Overlay Search" canvas): type icon with a status dot, title with a
 * badge when the Session waits or failed, a meta line, up to three panel chips and a match badge.
 */
export function HitRow({
   item,
   ctx,
   chips = [],
   onSelect,
}: {
   item: OverlayItem;
   ctx: RowContext;
   /** Panels the hit's Session has open; at most three show. */
   chips?: readonly string[];
   onSelect: () => void;
}) {
   const p = rowParts(item, ctx);
   const tone = "tone" in p ? p.tone : undefined;
   return (
      <CommandItem value={item.key} onSelect={onSelect} className="gap-3 rounded-lg px-2.5 py-2">
         <TypeIcon icon={p.icon} tone={tone} />
         <span className="flex min-w-0 flex-1 flex-col gap-0.5">
            <span className="flex min-w-0 items-center gap-2">
               <span className="truncate font-medium">{p.title}</span>
               {tone === "waits" && (
                  <Badge variant="warning" className="px-1.5 py-0 text-[10px]">
                     Waits for you
                  </Badge>
               )}
               {tone === "error" && (
                  <Badge variant="destructive" className="px-1.5 py-0 text-[10px]">
                     Error
                  </Badge>
               )}
            </span>
            {"meta" in p && p.meta && (
               <span className="truncate text-xs text-muted-foreground">{p.meta}</span>
            )}
            {chips.length > 0 && (
               <span className="flex gap-1 pt-0.5">
                  {chips.slice(0, 3).map((c) => (
                     <span
                        key={c}
                        className="rounded border bg-muted px-1.5 text-[10px] leading-4 text-muted-foreground"
                     >
                        {c}
                     </span>
                  ))}
               </span>
            )}
         </span>
         {"more" in p && p.more ? (
            <span className="shrink-0 text-[11px] text-muted-foreground">+{p.more} more</span>
         ) : null}
         {"match" in p && p.match && (
            <Badge
               variant="outline"
               className="shrink-0 px-1.5 py-0 text-[10px] text-muted-foreground"
            >
               {p.match}
            </Badge>
         )}
         {"shortcut" in p && p.shortcut && (
            <kbd className="shrink-0 font-sans text-[11px] text-muted-foreground">{p.shortcut}</kbd>
         )}
      </CommandItem>
   );
}
