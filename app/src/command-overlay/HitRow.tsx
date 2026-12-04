import { baseName, formatAge, type HarnessClient, type SessionSummary } from "@harness/api";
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
import { frontendIcon } from "../composer/FrontendField";
import { branchOf } from "../sessions/sessionGroups";
import { focusLine, Highlighted } from "./highlight";
import type { HitKind, OverlayHit, OverlayItem } from "./types";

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

/** A Session's icon: the icon of its Frontend, the same as in the New Session dialog. */
export const sessionIcon = (s: Pick<SessionSummary, "frontend_id">): LucideIcon =>
   frontendIcon(s.frontend_id);

/** The type icon in a rounded box, with the Session's status dot on its corner. `ring`: the dot's ring, the ground's colour. */
export function TypeIcon({
   icon: Icon,
   tone,
   ring = "ring-popover",
}: {
   icon: LucideIcon;
   tone?: Tone;
   ring?: string;
}) {
   return (
      <span className="relative grid size-8 shrink-0 place-items-center rounded-md border bg-background text-muted-foreground">
         <Icon className="size-4" />
         {tone && (
            <span
               role="img"
               aria-label={TONE_LABEL[tone]}
               className={cn(
                  "absolute -right-0.5 -bottom-0.5 size-2.5 rounded-full ring-2",
                  ring,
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
   /** Reads previews (log pages, panel files). */
   client: HarnessClient;
   /** The query as typed (previews mark its words). */
   query: string;
   agentName: (id: string) => string;
   now: number;
};

/** What a row draws: icon and tone, title, meta line, chips, match badge. */
function rowParts(item: OverlayItem, ctx: RowContext) {
   switch (item.kind) {
      case "session": {
         const s = item.session;
         return {
            icon: sessionIcon(s),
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
      case "hit":
         return null;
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
   onExpand,
   expanded,
}: {
   item: OverlayItem;
   ctx: RowContext;
   /** Panels the hit's Session has open; at most three show. */
   chips?: readonly string[];
   onSelect: () => void;
   /** A hit with more in its Session: shows them all (true) or folds them back (false). */
   onExpand?: (open: boolean) => void;
   /** This hit's Session is expanded. */
   expanded?: boolean;
}) {
   if (item.kind === "hit")
      return (
         <SearchHitRow
            item={item}
            hit={item.hit}
            ctx={ctx}
            onSelect={onSelect}
            onExpand={onExpand}
            expanded={expanded}
         />
      );
   const p = rowParts(item, ctx);
   if (!p) return null;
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

/** Says a hit was found by meaning (semantic search): no query word needs to be in it. */
export function MeaningBadge() {
   return (
      <Badge
         variant="secondary"
         className="shrink-0 px-1.5 py-0 text-[10px] font-normal text-muted-foreground"
         title="Found by meaning"
      >
         Meaning
      </Badge>
   );
}

/** The badge that says where a hit matched. */
export function matchLabel(hit: OverlayHit): string {
   if (hit.match === "live") return "Live";
   if (hit.match === "title") return "Title";
   switch (hit.kind) {
      case "user_message":
      case "agent_message":
         return "Message";
      case "panel":
         return "Panel";
      case "shared_artifact":
         return "Artifact";
      case "task":
         return "Task";
      default:
         return "Session";
   }
}

const KIND_LABEL: Record<HitKind, string> = {
   session: "Session",
   user_message: "Your message",
   agent_message: "Agent reply",
   panel: "Panel",
   shared_artifact: "Shared artifact",
   task: "Task",
   terminal: "Terminal",
   app: "App log",
};

/** Where a hit is: its Session's title (when the hit's own title is not it), then the kind or file. */
export function breadcrumb(hit: OverlayHit, session: SessionSummary | undefined): string[] {
   const where = hit.kind === "panel" && hit.path ? hit.path : KIND_LABEL[hit.kind];
   const parts = session && session.title !== hit.title ? [session.title] : [];
   return hit.kind === "session" ? parts : [...parts, where];
}

/** A search hit: status dot, title and snippet with their matches marked, where it is, match badge. */
function SearchHitRow({
   item,
   hit,
   ctx,
   onSelect,
   onExpand,
   expanded,
}: {
   item: OverlayItem;
   hit: OverlayHit;
   ctx: RowContext;
   onSelect: () => void;
   onExpand?: (open: boolean) => void;
   expanded?: boolean;
}) {
   const s = hit.sessionId ? ctx.sessions.get(hit.sessionId) : undefined;
   const tone = s ? toneOf(s) : undefined;
   const line = focusLine(hit.snippet, hit.snippetRanges);
   const crumb = [...breadcrumb(hit, s), formatAge(hit.tsMs, ctx.now)].filter(Boolean).join(" › ");
   const toggle =
      (open: boolean) => (e: { stopPropagation: () => void; preventDefault: () => void }) => {
         e.stopPropagation();
         e.preventDefault();
         onExpand?.(open);
      };
   return (
      <CommandItem value={item.key} onSelect={onSelect} className="gap-3 rounded-lg px-2.5 py-2">
         <TypeIcon
            icon={hit.kind === "session" && s ? sessionIcon(s) : HIT_ICON[hit.kind]}
            tone={tone}
         />
         <span className="flex min-w-0 flex-1 flex-col gap-0.5">
            <span className="truncate text-[11px] text-muted-foreground">{crumb}</span>
            <span className="flex min-w-0 items-center gap-1.5">
               <Highlighted
                  className="min-w-0 truncate font-medium"
                  text={hit.title}
                  ranges={hit.titleRanges}
               />
               {hit.match === "semantic" && <MeaningBadge />}
            </span>
            {line.text && (
               <Highlighted
                  className={cn(
                     "truncate text-xs text-muted-foreground",
                     (hit.kind === "terminal" || hit.kind === "app") && "font-mono",
                  )}
                  text={line.text}
                  ranges={line.ranges}
               />
            )}
         </span>
         {hit.moreInSession > 0 && !expanded && (
            <button
               type="button"
               tabIndex={-1}
               className="shrink-0 rounded px-1 text-[11px] text-muted-foreground hover:bg-accent hover:text-foreground"
               title="Show all hits in this Session (→)"
               onPointerDown={toggle(true)}
               onClick={toggle(true)}
            >
               +{hit.moreInSession} more
            </button>
         )}
         {expanded && (
            <button
               type="button"
               tabIndex={-1}
               className="shrink-0 rounded px-1 text-[11px] text-muted-foreground hover:bg-accent hover:text-foreground"
               title="Fold this Session's hits (←)"
               onPointerDown={toggle(false)}
               onClick={toggle(false)}
            >
               Fewer
            </button>
         )}
         <Badge
            variant="outline"
            className="shrink-0 px-1.5 py-0 text-[10px] text-muted-foreground"
         >
            {matchLabel(hit)}
         </Badge>
      </CommandItem>
   );
}
