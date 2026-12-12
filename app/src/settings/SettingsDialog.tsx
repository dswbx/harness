import type { HarnessClient, InstructionsScope } from "@harness/api";
import {
   Badge,
   cn,
   Dialog,
   DialogContent,
   DialogDescription,
   DialogTitle,
   ResizeHandles,
   ScrollArea,
   useMovableResizable,
} from "@harness/ui";
import {
   Blocks,
   Bot,
   Code,
   GitBranch,
   Info,
   Keyboard,
   LayoutGrid,
   Mic,
   NotebookPen,
   Palette,
   Plug,
   Shield,
   Zap,
} from "lucide-react";
import { useRef } from "react";
import { AppearancePanel } from "../appearance/AppearancePanel";
import { gallery } from "../platform/frontends";
import { AboutPanel } from "./AboutPanel";
import { AgentsPanel, type AgentsTarget } from "./AgentsPanel";
import type { AgentUpdatesApi } from "./agents/useAgentUpdates";
import { EditorPanel } from "./EditorPanel";
import { GitPanel } from "./GitPanel";
import { InstructionsPanel } from "./InstructionsPanel";
import { IntegrationsPanel } from "./IntegrationsPanel";
import { McpPanel } from "./McpPanel";
import { OverlayPanel } from "./OverlayPanel";
import { PermissionsPanel } from "./PermissionsPanel";
import { ShortcutsPanel } from "./ShortcutsPanel";
import { frameStore, type SettingsSection } from "./settingsStore";
import { VoicePanel } from "./VoicePanel";

export type { SettingsSection };

/** Smallest box the dialog resizes to. */
const MIN = { w: 640, h: 420 };
/** Size when nothing is stored. */
const initialSize = (view: { w: number; h: number }) => ({
   w: Math.min(1100, Math.round(view.w * 0.9)),
   h: Math.min(760, Math.round(view.h * 0.85)),
});

const NAV: { id: SettingsSection; label: string; icon: typeof Shield }[] = [
   { id: "appearance", label: "Appearance", icon: Palette },
   { id: "editor", label: "Editor", icon: Code },
   { id: "git", label: "Git", icon: GitBranch },
   { id: "instructions", label: "Instructions", icon: NotebookPen },
   { id: "overlay", label: "Quick overlay", icon: Zap },
   { id: "voice", label: "Voice", icon: Mic },
   { id: "shortcuts", label: "Keyboard shortcuts", icon: Keyboard },
   { id: "permissions", label: "Permissions", icon: Shield },
   { id: "agents", label: "Agents", icon: Bot },
   { id: "mcp", label: "MCP servers", icon: Plug },
   { id: "integrations", label: "Integrations", icon: Blocks },
   { id: "components", label: "UI components", icon: LayoutGrid },
   { id: "about", label: "About", icon: Info },
];

/** Appearance, Permission rules, Agents, MCP servers and About in one modal with a sidebar. */
export function SettingsDialog({
   client,
   open,
   onOpenChange,
   section: wanted,
   onSectionChange,
   instructionsScope,
   agentsTarget,
   sessionId,
   busy,
   agentsVersion,
   onAgentsChanged,
   onMcpChanged,
   agentUpdates,
   onOpenSession,
}: {
   client: HarnessClient;
   open: boolean;
   onOpenChange: (o: boolean) => void;
   section: SettingsSection;
   onSectionChange: (s: SettingsSection) => void;
   /** Instructions: the scope to show first (else Global). */
   instructionsScope?: InstructionsScope | null;
   /** Agents: the Agent (and tab) to show first (else the overview). */
   agentsTarget?: AgentsTarget | null;
   /** Currently selected Session, if any (enables the "this session" rule scope). */
   sessionId: string | null;
   /** An Agent is working: restarting to update is blocked. */
   busy: boolean;
   agentsVersion: number;
   onAgentsChanged: () => void;
   onMcpChanged: () => void;
   /** Agent updates: their count badges the Agents nav item. */
   agentUpdates?: AgentUpdatesApi;
   /** Closes Settings and opens this Session (an account's "Sign in"). */
   onOpenSession?: (sessionId: string) => void;
}) {
   const nav = useRef<HTMLElement>(null);
   const Gallery = gallery();
   // A remembered "UI components" in a build without the gallery.
   const section = wanted === "components" && !Gallery ? "appearance" : wanted;
   const frame = useMovableResizable({
      store: frameStore,
      initial: initialSize,
      min: MIN,
      active: open,
   });

   return (
      <Dialog open={open} onOpenChange={onOpenChange}>
         <DialogContent
            // Placed by `frame` (moved by the header, resized from the edges), not centered.
            className="flex max-w-none translate-x-0 translate-y-0 flex-col gap-0 p-0"
            style={frame.style}
            // Land on the active nav item.
            onOpenAutoFocus={(e) => {
               e.preventDefault();
               nav.current?.querySelector<HTMLElement>('[aria-current="page"]')?.focus();
            }}
            // Popups inside (theme picker) handle Escape themselves.
            onEscapeKeyDown={(e) =>
               (e.target as Element | null)?.closest?.("[data-keep-escape]") && e.preventDefault()
            }
         >
            <ResizeHandles {...frame.resize} />
            {/* Clips the content to the rounded box; the resize handles stay outside it. */}
            <div className="flex min-h-0 flex-1 flex-col overflow-hidden rounded-[inherit]">
               <div
                  {...frame.dragProps}
                  className="flex shrink-0 cursor-grab select-none items-center gap-4 border-b bg-muted/30 py-3 pl-4 pr-12"
               >
                  <DialogTitle className="w-44 shrink-0 text-base">Settings</DialogTitle>
                  <DialogDescription className="sr-only">
                     Appearance, Editor, Git, Instructions, Quick overlay, Voice, Keyboard
                     shortcuts, Permission rules, Agents, MCP servers, UI components and About.
                  </DialogDescription>
               </div>
               <div className="flex min-h-0 flex-1">
                  <nav ref={nav} className="flex w-52 shrink-0 flex-col border-r bg-muted/30 p-2">
                     <div className="grid gap-0.5">
                        {NAV.filter((n) => n.id !== "components" || Gallery).map(
                           ({ id, label, icon: Icon }) => (
                              <button
                                 key={id}
                                 aria-current={section === id ? "page" : undefined}
                                 onClick={() => onSectionChange(id)}
                                 className={cn(
                                    "flex items-center gap-2 rounded-md px-2.5 py-1.5 text-left text-sm",
                                    section === id
                                       ? "bg-accent font-medium text-accent-foreground"
                                       : "text-muted-foreground hover:bg-accent/50",
                                 )}
                              >
                                 <Icon className="size-4" /> {label}
                                 {id === "agents" && !!agentUpdates?.count && (
                                    <Badge variant="secondary" className="ml-auto px-1.5">
                                       {agentUpdates.count}
                                    </Badge>
                                 )}
                              </button>
                           ),
                        )}
                     </div>
                     <div className="flex-1" />
                     <p className="px-2.5 py-1 text-xs text-muted-foreground">
                        Changes save right away.
                     </p>
                  </nav>
                  {section === "instructions" ? (
                     <InstructionsPanel client={client} scope={instructionsScope ?? null} />
                  ) : (
                     <ScrollArea className="min-h-0 min-w-0 flex-1">
                        <div className="p-6">
                           {section === "appearance" && <AppearancePanel client={client} />}
                           {section === "editor" && <EditorPanel client={client} />}
                           {section === "git" && <GitPanel client={client} />}
                           {section === "overlay" && <OverlayPanel client={client} />}
                           {section === "voice" && <VoicePanel client={client} />}
                           {section === "shortcuts" && <ShortcutsPanel client={client} />}
                           {section === "permissions" && (
                              <PermissionsPanel
                                 client={client}
                                 sessionId={sessionId}
                                 agentsVersion={agentsVersion}
                              />
                           )}
                           {section === "agents" && (
                              <AgentsPanel
                                 client={client}
                                 version={agentsVersion}
                                 onChanged={onAgentsChanged}
                                 target={agentsTarget}
                                 updates={agentUpdates}
                                 onOpenSession={onOpenSession}
                              />
                           )}
                           {section === "mcp" && (
                              <McpPanel client={client} onChanged={onMcpChanged} />
                           )}
                           {section === "integrations" && <IntegrationsPanel client={client} />}
                           {section === "components" && Gallery && <Gallery />}
                           {section === "about" && <AboutPanel busy={busy} client={client} />}
                        </div>
                     </ScrollArea>
                  )}
               </div>
            </div>
         </DialogContent>
      </Dialog>
   );
}
