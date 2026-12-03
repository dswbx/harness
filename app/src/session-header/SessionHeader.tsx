import type { Editor, HarnessClient, SessionSummary } from "@harness/api";
import { inTauri, revealPath } from "@harness/api";
import {
   Button,
   cn,
   DropdownMenu,
   DropdownMenuContent,
   DropdownMenuItem,
   DropdownMenuSeparator,
   DropdownMenuShortcut,
   DropdownMenuTrigger,
   Tooltip,
} from "@harness/ui";
import {
   AppWindow,
   CircleArrowUp,
   Code,
   Copy,
   FolderOpen,
   Info,
   MoreHorizontal,
   Pencil,
   RotateCcw,
   Settings,
   Split,
   UserRound,
   Zap,
} from "lucide-react";
import { type ReactNode, useCallback, useEffect, useState } from "react";
import { useReportError } from "../platform/toast";
import { SessionDetails } from "../sessions/SessionDetails";
import { useAgentAccounts } from "../settings/agents/useAgentAccounts";
import { editorName } from "../settings/editorName";
import { type GitRef, GitRefButton } from "./GitRefButton";

/** Room for the macOS traffic lights (overlay title bar, `trafficLightPosition` in tauri.conf.json: y centers them in the 44px header). */
export const trafficLights = inTauri();

const iconBtn =
   "size-7 text-muted-foreground hover:text-accent-foreground data-[state=open]:bg-accent data-[state=open]:text-accent-foreground";

/**
 * The one header above a Session's View: title, info popover, actions menu, and a slot the Frontend
 * fills with its own actions (`toolbarRef`), and one after the title for its state badges (`statusRef`). At the
 * far right a gear menu: Settings, and entries the Frontend adds to `menuRef` (it exists while the menu is open).
 * `leading` sits left of the title (traffic lights, sidebar toggle). A Sub Session's title is a
 * breadcrumb after its `parent`, which `onOpenParent` opens.
 */
export function SessionHeader({
   client,
   session,
   git,
   leading,
   onOpenWindow,
   onRename,
   onChooseEditor,
   toolbarRef,
   statusRef,
   indicatorRef,
   menuRef,
   onOpenSettings,
   parent,
   onOpenParent,
   agentUpdates = 0,
   onOpenAgentUpdates,
}: {
   client: HarnessClient;
   session: SessionSummary;
   /** The parent Session of a Sub Session, when it is still listed. */
   parent?: SessionSummary;
   onOpenParent?: () => void;
   /** Branch, counts and PR; none outside a repository. */
   git?: GitRef;
   leading?: ReactNode;
   onOpenWindow?: () => void;
   /** Opens the rename dialog. */
   onRename: () => void;
   /** Opens Settings at the editor choice (no editor chosen yet). */
   onChooseEditor?: () => void;
   toolbarRef: (el: HTMLDivElement | null) => void;
   statusRef?: (el: HTMLDivElement | null) => void;
   indicatorRef?: (el: HTMLSpanElement | null) => void;
   menuRef?: (el: HTMLDivElement | null) => void;
   /** Opens Settings; without it the gear menu has no Settings entry. */
   onOpenSettings?: () => void;
   /** Agent updates nobody acted on yet: a dot on the gear and a menu item. */
   agentUpdates?: number;
   /** Opens Settings › Agents. */
   onOpenAgentUpdates?: () => void;
}) {
   const updatesItem = agentUpdates > 0 && !!onOpenAgentUpdates;
   const account = useAccountName(client, session);
   const report = useReportError();
   const reveal = () =>
      revealPath(session.folder).catch((e) => report("Could not reveal folder", e));
   const copy = () =>
      navigator.clipboard.writeText(session.folder).catch((e) => report("Could not copy path", e));
   // Read when the menu opens, so a change in Settings shows at once.
   const [editor, setEditor] = useState<Editor | null | undefined>(undefined);
   const loadEditor = (open: boolean) =>
      open && void client.getEditor().then(setEditor, () => setEditor(null));
   // The Frontend's entries are portaled in from another React tree, so the menu cannot see their clicks: close on a native one.
   const [gearOpen, setGearOpen] = useState(false);
   const [gearItems, setGearItems] = useState<HTMLDivElement | null>(null);
   const gearItemsRef = useCallback(
      (el: HTMLDivElement | null) => {
         setGearItems(el);
         menuRef?.(el);
      },
      [menuRef],
   );
   useEffect(() => {
      if (!gearItems) return;
      const onClick = (e: MouseEvent) =>
         (e.target as Element).closest("[data-menu-close]") && setGearOpen(false);
      gearItems.addEventListener("click", onClick);
      return () => gearItems.removeEventListener("click", onClick);
   }, [gearItems]);
   const openInEditor = () =>
      editor
         ? client.openInEditor(session.id).catch((e) => report("Could not open the editor", e))
         : onChooseEditor?.();
   return (
      <header
         data-tauri-drag-region
         className="flex h-11 shrink-0 items-center gap-1 border-b pl-4 islands:border-b-0 pr-1.5"
      >
         {leading}
         {/* Not a drag region, so the title can be selected and copied. */}
         <h1 className="mr-1 flex min-w-0 items-center gap-1.5 text-sm font-semibold">
            {parent && (
               <>
                  <Tooltip content={`Open ${parent.title}`}>
                     <button
                        onClick={onOpenParent}
                        className="min-w-0 max-w-[45%] shrink truncate rounded font-normal text-muted-foreground hover:text-foreground"
                     >
                        {parent.title}
                     </button>
                  </Tooltip>
                  <span aria-hidden className="shrink-0 font-normal text-muted-foreground">
                     ›
                  </span>
               </>
            )}
            <span className="min-w-0 cursor-text select-text truncate">{session.title}</span>
         </h1>
         <DropdownMenu>
            <DropdownMenuTrigger asChild>
               <Tooltip content="Session info" side="bottom">
                  <Button
                     size="icon"
                     variant="ghost"
                     className={cn(iconBtn, "relative")}
                     aria-label="Session info"
                  >
                     <Info />
                     <span
                        ref={indicatorRef}
                        className="absolute right-0.5 top-0.5 flex empty:hidden"
                     />
                  </Button>
               </Tooltip>
            </DropdownMenuTrigger>
            <DropdownMenuContent
               align="start"
               className="w-96 p-3 text-sm"
               onCloseAutoFocus={(e) => e.preventDefault()}
            >
               <div ref={statusRef} className="mb-2.5 border-b pb-2.5 empty:hidden" />
               <SessionDetails s={session} parent={parent} />
            </DropdownMenuContent>
         </DropdownMenu>
         <DropdownMenu onOpenChange={loadEditor}>
            <DropdownMenuTrigger asChild>
               <Tooltip content="Session actions" side="bottom">
                  <Button
                     size="icon"
                     variant="ghost"
                     className={iconBtn}
                     aria-label="Session actions"
                  >
                     <MoreHorizontal />
                  </Button>
               </Tooltip>
            </DropdownMenuTrigger>
            <DropdownMenuContent
               align="start"
               className="w-56"
               onCloseAutoFocus={(e) => e.preventDefault()}
            >
               <DropdownMenuItem onSelect={onRename}>
                  <Pencil /> Rename…
               </DropdownMenuItem>
               {session.title_explicit && (
                  <DropdownMenuItem
                     onSelect={() =>
                        void client
                           .resetSessionTitle(session.id)
                           .catch((e) => report("Could not reset the title", e))
                     }
                  >
                     <RotateCcw /> Use automatic title
                  </DropdownMenuItem>
               )}
               <DropdownMenuSeparator />
               {onOpenWindow && (
                  <>
                     <DropdownMenuItem onSelect={onOpenWindow}>
                        <AppWindow /> Open in new window
                     </DropdownMenuItem>
                     <DropdownMenuSeparator />
                  </>
               )}
               {(editor || onChooseEditor) && (
                  <DropdownMenuItem onSelect={() => void openInEditor()}>
                     <Code /> {editor ? `Open in ${editorName(editor)}` : "Open in editor…"}
                  </DropdownMenuItem>
               )}
               <DropdownMenuItem onSelect={() => void copy()}>
                  <Copy /> Copy path
               </DropdownMenuItem>
               {inTauri() && (
                  <DropdownMenuItem onSelect={() => void reveal()}>
                     <FolderOpen /> Reveal in Finder
                  </DropdownMenuItem>
               )}
            </DropdownMenuContent>
         </DropdownMenu>
         <div data-tauri-drag-region className="h-full min-w-4 flex-1" />
         {git && <GitRefButton client={client} session={session} git={git} />}
         {session.quick && (
            <span className="flex shrink-0 items-center gap-1.5 px-1.5 text-xs text-muted-foreground">
               <Zap className="size-3" />
               Quick Session
            </span>
         )}
         {account && (
            <span
               aria-label={`Account: ${account}`}
               className="flex min-w-0 max-w-40 shrink items-center gap-1.5 px-1.5 text-xs text-muted-foreground"
            >
               <UserRound className="size-3 shrink-0" />
               <span className="truncate">{account}</span>
            </span>
         )}
         {session.parent && (
            <span className="flex shrink-0 items-center gap-1.5 px-1.5 text-xs text-muted-foreground">
               <Split className="size-3" />
               Sub session
            </span>
         )}
         <div ref={toolbarRef} className="flex items-center gap-1" />
         <DropdownMenu open={gearOpen} onOpenChange={setGearOpen}>
            <DropdownMenuTrigger asChild>
               <Tooltip content="Layout and settings" side="bottom">
                  <Button
                     size="icon"
                     variant="ghost"
                     className={cn(iconBtn, "relative")}
                     aria-label="Layout and settings"
                  >
                     <Settings />
                     {updatesItem && (
                        <span
                           aria-hidden
                           data-agent-updates-dot
                           className="absolute right-1 top-1 size-1.5 rounded-full bg-sky-500"
                        />
                     )}
                  </Button>
               </Tooltip>
            </DropdownMenuTrigger>
            <DropdownMenuContent
               align="end"
               className="w-56"
               onCloseAutoFocus={(e) => e.preventDefault()}
            >
               <div ref={gearItemsRef} className="peer flex flex-col empty:hidden" />
               {(onOpenSettings || updatesItem) && (
                  <>
                     <DropdownMenuSeparator className="hidden peer-[:not(:empty)]:block" />
                     {updatesItem && (
                        <DropdownMenuItem onSelect={onOpenAgentUpdates}>
                           <CircleArrowUp className="text-sky-500" /> Agent updates · {agentUpdates}
                        </DropdownMenuItem>
                     )}
                     {onOpenSettings && (
                        <DropdownMenuItem onSelect={onOpenSettings}>
                           <Settings /> Settings… <DropdownMenuShortcut>⌘,</DropdownMenuShortcut>
                        </DropdownMenuItem>
                     )}
                  </>
               )}
            </DropdownMenuContent>
         </DropdownMenu>
      </header>
   );
}

/**
 * The Session's account name, only when its Agent has 2+ accounts (else there is nothing to tell
 * apart). A Session with no account (made before it had any) runs in the Agent's own default
 * folder: the account that uses that folder.
 */
function useAccountName(client: HarnessClient, session: SessionSummary): string | null {
   const accounts = useAgentAccounts(client);
   const own = accounts.of(session.agent_id)?.accounts;
   if (!own || own.length < 2) return null;
   const mine = session.account_id
      ? own.find((a) => a.id === session.account_id)
      : own.find((a) => a.home.type === "inherit");
   return mine?.name ?? null;
}
