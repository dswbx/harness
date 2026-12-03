import type { HarnessClient, SessionSummary } from "@harness/api";
import { Badge } from "@harness/ui";
import { type LucideIcon, Plus, Search, Settings } from "lucide-react";
import type { ReactNode } from "react";
import { useAgentNames } from "../command-overlay/CommandOverlay";
import { metaLine, sessionIcon, TypeIcon, toneOf } from "../command-overlay/HitRow";

/** How many Sessions each list shows. */
const NEEDS = 3;
const RECENT = 3;

/** The start screen's lists: Sessions that wait for the user, then the newest others. Archived and unused Quick drafts are left out. */
export function startLists(sessions: readonly SessionSummary[]) {
   const live = sessions
      .filter((s) => !s.archived && !s.unused)
      .sort((a, b) => b.updated_ms - a.updated_ms);
   return {
      needs: live.filter((s) => s.status === "needs_attention").slice(0, NEEDS),
      recent: live.filter((s) => s.status !== "needs_attention").slice(0, RECENT),
   };
}

function Tile({
   icon: Icon,
   label,
   keys,
   onClick,
   primary,
}: {
   icon: LucideIcon;
   label: string;
   keys: string;
   onClick: () => void;
   primary?: boolean;
}) {
   return (
      <button
         type="button"
         onClick={onClick}
         className={
            primary
               ? "flex flex-col gap-2.5 rounded-lg border bg-muted/60 p-3.5 text-left hover:bg-muted"
               : "flex flex-col gap-2.5 rounded-lg border p-3.5 text-left hover:bg-muted/60"
         }
      >
         <Icon className="size-4.5 text-muted-foreground" aria-hidden />
         <span className="font-medium">{label}</span>
         <kbd className="font-sans text-xs text-muted-foreground">{keys}</kbd>
      </button>
   );
}

function SessionButton({
   session: s,
   meta,
   onOpen,
   badge,
}: {
   session: SessionSummary;
   meta: string;
   onOpen: (id: string) => void;
   badge?: ReactNode;
}) {
   return (
      <button
         type="button"
         onClick={() => onOpen(s.id)}
         className="flex items-center gap-3 rounded-lg px-2.5 py-2 text-left hover:bg-muted/60"
      >
         <TypeIcon icon={sessionIcon(s)} tone={toneOf(s)} ring="ring-background" />
         <span className="flex min-w-0 flex-1 flex-col gap-0.5">
            <span className="truncate font-medium">{s.title || "Untitled"}</span>
            <span className="truncate text-xs text-muted-foreground">{meta}</span>
         </span>
         {badge}
      </button>
   );
}

function Group({ heading, children }: { heading: string; children: ReactNode }) {
   return (
      <section className="flex flex-col gap-1">
         <h2 className="mb-1 ml-2.5 text-xs font-medium text-muted-foreground">{heading}</h2>
         {children}
      </section>
   );
}

/**
 * The main pane when no Session is open: New Session, Search and Settings with their shortcuts, then the
 * Sessions that wait for the user and the most recent ones (the "Harness Start Screen" canvas, design B).
 */
export function StartScreen({
   client,
   sessions,
   onNew,
   onSearch,
   onSettings,
   onOpen,
}: {
   client: HarnessClient;
   sessions: readonly SessionSummary[];
   onNew: () => void;
   onSearch: () => void;
   onSettings: () => void;
   onOpen: (id: string) => void;
}) {
   const names = useAgentNames(client, true);
   const agentName = (id: string) => names.get(id) ?? id;
   const now = Date.now();
   const { needs, recent } = startLists(sessions);
   return (
      <div className="flex w-full max-w-[520px] flex-col gap-7 px-4 text-sm text-foreground">
         <div className="grid grid-cols-3 gap-2.5">
            <Tile icon={Plus} label="New Session" keys="⌘N" onClick={onNew} primary />
            <Tile icon={Search} label="Search" keys="⌘K" onClick={onSearch} />
            <Tile icon={Settings} label="Settings" keys="⌘," onClick={onSettings} />
         </div>
         {needs.length > 0 && (
            <Group heading="Needs you">
               {needs.map((s) => (
                  <SessionButton
                     key={s.id}
                     session={s}
                     meta={metaLine(s, agentName, now)}
                     onOpen={onOpen}
                     badge={<Badge variant="warning">Waits for you</Badge>}
                  />
               ))}
            </Group>
         )}
         {recent.length > 0 && (
            <Group heading="Recent">
               {recent.map((s) => (
                  <SessionButton
                     key={s.id}
                     session={s}
                     meta={metaLine(s, agentName, now)}
                     onOpen={onOpen}
                  />
               ))}
               <button
                  type="button"
                  onClick={onSearch}
                  className="mt-1 ml-2.5 self-start text-xs text-muted-foreground hover:text-foreground"
               >
                  Show all in search ⌘K
               </button>
            </Group>
         )}
      </div>
   );
}
