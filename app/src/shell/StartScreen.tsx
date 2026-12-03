import type { HarnessClient, SessionSummary } from "@harness/api";
import { Badge, cn } from "@harness/ui";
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
   look = "plain",
}: {
   icon: LucideIcon;
   label: string;
   keys: string;
   onClick: () => void;
   /** `primary`: the one thing to do (first run); `muted`: the first tile; `plain`: the others. */
   look?: "primary" | "muted" | "plain";
}) {
   return (
      <button
         type="button"
         onClick={onClick}
         className={cn(
            "flex flex-col gap-2.5 rounded-lg p-3.5 text-left",
            look === "primary"
               ? "bg-primary text-primary-foreground hover:bg-primary/90"
               : look === "muted"
                 ? "border bg-muted/60 hover:bg-muted"
                 : "border hover:bg-muted/60",
         )}
      >
         <Icon
            className={cn(
               "size-4.5",
               look === "primary" ? "text-primary-foreground/80" : "text-muted-foreground",
            )}
            aria-hidden
         />
         <span className="font-medium">{label}</span>
         <kbd
            className={cn(
               "font-sans text-xs",
               look === "primary" ? "text-primary-foreground/70" : "text-muted-foreground",
            )}
         >
            {keys}
         </kbd>
      </button>
   );
}

/** One step of the first-run list: a number in the row icon's box, a title and a line of help. */
function Step({ n, title, children }: { n: number; title: string; children: ReactNode }) {
   return (
      <li className="flex items-center gap-3 px-2.5 py-2">
         <span className="grid size-8 shrink-0 place-items-center rounded-md border text-[13px] text-muted-foreground">
            {n}
         </span>
         <span className="flex min-w-0 flex-col gap-0.5">
            <span className="font-medium">{title}</span>
            <span className="text-xs text-muted-foreground">{children}</span>
         </span>
      </li>
   );
}

/** First run: no Session yet (unused Quick drafts do not count). */
export const isFirstRun = (sessions: readonly SessionSummary[]) => !sessions.some((s) => !s.unused);

/**
 * The start screen before the first Session (canvas design B0): B's frame with a title, New Session as the
 * primary tile and Settings, and three steps where B lists recent Sessions.
 */
function FirstRun({
   agents,
   onNew,
   onSettings,
   onAgents,
}: {
   agents: readonly string[];
   onNew: () => void;
   onSettings: () => void;
   onAgents: () => void;
}) {
   return (
      <div className="flex w-full max-w-[520px] flex-col gap-7 px-4 text-sm text-foreground">
         <div className="flex flex-col gap-1.5 px-0.5">
            <h1 className="text-[22px] font-semibold">Start your first Session</h1>
            <p className="text-muted-foreground">
               A Session is one conversation with an Agent in a folder.
            </p>
         </div>
         <div className="grid grid-cols-3 gap-2.5">
            <Tile icon={Plus} label="New Session" keys="⌘N" onClick={onNew} look="primary" />
            <Tile icon={Settings} label="Settings" keys="⌘," onClick={onSettings} />
         </div>
         <section className="flex flex-col gap-1">
            <h2 className="mb-1 ml-2.5 text-xs font-medium text-muted-foreground">How it works</h2>
            <ol className="flex flex-col gap-1">
               <Step n={1} title="Pick a folder">
                  The Agent works in it.
               </Step>
               <Step n={2} title="Pick an Agent">
                  {agents.length > 0 ? `${agents.join(", ")}. ` : ""}
                  <button
                     type="button"
                     onClick={onAgents}
                     className="underline underline-offset-2 hover:text-foreground"
                  >
                     {agents.length > 0
                        ? "Add more in Settings › Agents"
                        : "Add one in Settings › Agents"}
                  </button>
               </Step>
               <Step n={3} title="Pick a Frontend">
                  Chat, Canvas or Event Inspector. It stays the same for the Session.
               </Step>
            </ol>
         </section>
      </div>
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
 * Before the first Session it shows design B0 instead.
 */
export function StartScreen({
   client,
   sessions,
   onNew,
   onSearch,
   onSettings,
   onAgents,
   onOpen,
}: {
   client: HarnessClient;
   sessions: readonly SessionSummary[];
   onNew: () => void;
   onSearch: () => void;
   onSettings: () => void;
   /** Settings › Agents (the first-run Agent step). */
   onAgents: () => void;
   onOpen: (id: string) => void;
}) {
   const names = useAgentNames(client, true);
   const agentName = (id: string) => names.get(id) ?? id;
   const now = Date.now();
   if (isFirstRun(sessions))
      return (
         <FirstRun
            agents={[...names.values()]}
            onNew={onNew}
            onSettings={onSettings}
            onAgents={onAgents}
         />
      );
   const { needs, recent } = startLists(sessions);
   return (
      <div className="flex w-full max-w-[520px] flex-col gap-7 px-4 text-sm text-foreground">
         <div className="grid grid-cols-3 gap-2.5">
            <Tile icon={Plus} label="New Session" keys="⌘N" onClick={onNew} look="muted" />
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
