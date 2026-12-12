import type {
   HarnessClient,
   InstructionsScope,
   Reveal,
   SessionSummary,
   Transport,
} from "@harness/api";
import {
   ALL_CHANGES,
   baseName,
   HarnessClient as Client,
   diffWindowUrl,
   errText,
   forgetSession,
   isShortcutEvent,
   openWindow,
   RECORDING_ATTR,
   type ShortcutId,
   useSharedArtifacts,
   useTasks,
} from "@harness/api";
import { cn, ResizeHandle } from "@harness/ui";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { groundRef } from "../appearance/windowBackground";
import { CommandOverlay } from "../command-overlay/CommandOverlay";
import { overlayCommands } from "../command-overlay/commands";
import type { OverlayAction } from "../command-overlay/openHit";
import { useOverlayShortcut } from "../command-overlay/useOverlayShortcut";
import { ComposerDialog } from "../composer/ComposerDialog";
import { useStartFromTask } from "../composer/useStartFromTask";
import { listenHost } from "../overlay/overlayHost";
import { sharedView, tasksView } from "../platform/frontends";
import { openViewWindow } from "../platform/openWindow";
import { registry } from "../platform/registry";
import { useReportError } from "../platform/toast";
import { ViewHost } from "../platform/ViewHost";
import { useQuickLifecycle } from "../quick/useQuickLifecycle";
import { SessionHeader, trafficLights } from "../session-header/SessionHeader";
import { useGitRef } from "../session-header/useGitRef";
import { DeleteSessionDialog } from "../sessions/DeleteSessionDialog";
import { forgetGone, withSubSessions } from "../sessions/forgetGone";
import { SessionList } from "../sessions/SessionList";
import { SessionRenameDialog } from "../sessions/SessionRenameDialog";
import { hideUnusedQuick } from "../sessions/sessionGroups";
import { useMarkSeen } from "../sessions/useMarkSeen";
import { useSessions } from "../sessions/useSessions";
import { useTurnNotices } from "../sessions/useTurnNotices";
import type { AgentsTarget } from "../settings/AgentsPanel";
import { useAgentUpdates } from "../settings/agents/useAgentUpdates";
import { SettingsDialog, type SettingsSection } from "../settings/SettingsDialog";
import { sectionStore } from "../settings/settingsStore";
import { AttachDialog } from "../shared-artifacts/AttachDialog";
import { SharedArtifactsSection } from "../shared-artifacts/SharedArtifactsSection";
import { TasksEntry } from "../tasks/TasksEntry";
import { UpdateFooter } from "../updates/UpdateFooter";
import { useUpdate } from "../updates/updates";
import { needsEditor } from "./editorError";
import { useRestorePanelWindows } from "./restorePanelWindows";
import { StartScreen } from "./StartScreen";
import { useCliRequests } from "./useCliRequests";
import { useNavHistory } from "./useNavHistory";
import { useSidebarOpen, useSidebarWidth } from "./useSidebar";
import { DevBadge, WindowControls } from "./WindowControls";

/**
 * What the main pane shows: a Session, a Shared Artifact without a Session (ADR 0024), or All tasks with the
 * task in its preview (null: none; ADR 0028).
 */
type Selection = { session: string } | { shared: string } | { tasks: string | null } | null;
const selectionKey = (s: Selection) =>
   !s
      ? ""
      : "session" in s
        ? `session:${s.session}`
        : "shared" in s
          ? `shared:${s.shared}`
          : `tasks:${s.tasks ?? ""}`;

export function Shell({ transport }: { transport: Transport }) {
   const client = useMemo<HarnessClient>(() => new Client(transport), [transport]);
   const [agentsVersion, setAgentsVersion] = useState(0);
   const bumpAgents = useCallback(() => setAgentsVersion((v) => v + 1), []);
   const { sessions, setSessions, loaded } = useSessions(client, bumpAgents);
   useRestorePanelWindows(sessions, loaded);
   const sharedSource = useMemo(
      () => ({
         list: () => client.listSharedArtifacts(),
         // Content changes move `updated_ms` (the change dot), so they reload the list too.
         onListChanged: async (f: () => void) => {
            const offs = await Promise.all([client.sharedListChanged(f), client.sharedChanged(f)]);
            return () => {
               for (const off of offs) off();
            };
         },
      }),
      [client],
   );
   const sharedList = useSharedArtifacts(sharedSource);
   // Back/forward skip what was deleted since (the shared list still loading: keep it).
   const canShow = useCallback(
      (s: Selection) =>
         !!s &&
         ("session" in s
            ? sessions.some((x) => x.id === s.session)
            : "shared" in s
              ? !sharedList || sharedList.some((e) => e.meta.id === s.shared)
              : true),
      [sessions, sharedList],
   );
   const nav = useNavHistory<Selection>(null, selectionKey, canShow);
   const selection = nav.current;
   const setSelection = nav.go;
   const selected = selection && "session" in selection ? selection.session : null;
   const sharedId = selection && "shared" in selection ? selection.shared : null;
   const setSelected = useCallback(
      (id: string | null) => setSelection(id ? { session: id } : null),
      [setSelection],
   );
   const openShared = useCallback((id: string) => setSelection({ shared: id }), [setSelection]);
   const inTasks = selection !== null && "tasks" in selection;
   const taskId = selection && "tasks" in selection ? selection.tasks : null;
   const openTasks = useCallback(
      (id?: string | null) => setSelection({ tasks: id ?? null }),
      [setSelection],
   );
   const [attachOpen, setAttachOpen] = useState(false);
   /** "New Session with it": the Shared Artifact to attach once the Composer created the Session. */
   const attachOnCreate = useRef<string | null>(null);
   const tasks = useTasks(client);
   const fromTask = useStartFromTask({
      client,
      onCreated: (id) => {
         setSelected(id);
         client.listSessions().then(setSessions, (e) => report("Could not load sessions", e));
      },
      agentsVersion,
   });
   const [composer, setComposerOpen] = useState(false);
   /** Opens the Composer; `attach`: a Shared Artifact to attach to the new Session. */
   const setComposer = useCallback((o: boolean, attach: string | null = null) => {
      if (o) attachOnCreate.current = attach;
      setComposerOpen(o);
   }, []);
   /** Folder the Composer opens with (the + on a sidebar folder group); null: its own default. */
   const [composerFolder, setComposerFolder] = useState<string | null>(null);
   const [settingsSection, setSettingsSection] = useState<SettingsSection | null>(null);
   // Settings > Instructions opened from a Session's Harness context: that scope first.
   const [instructionsScope, setInstructionsScope] = useState<InstructionsScope | null>(null);
   /** Settings › Agents: the Agent (and tab) to open on, for deep links. */
   const [agentsTarget, setAgentsTarget] = useState<AgentsTarget | null>(null);
   /** Settings › Agents, on the overview (its updates banner). */
   const openAgentUpdates = useCallback(() => {
      setAgentsTarget({});
      setSettingsSection("agents");
   }, []);
   const agentUpdates = useAgentUpdates(client, openAgentUpdates);
   // The next open lands on the last section shown, also after a restart.
   useEffect(() => {
      if (settingsSection) sectionStore.set(settingsSection);
   }, [settingsSection]);
   const [mcpVersion, setMcpVersion] = useState(0);
   const [toDelete, setToDelete] = useState<SessionSummary | null>(null);
   const [renaming, setRenaming] = useState<SessionSummary | null>(null);
   const [deleteError, setDeleteError] = useState<string | null>(null);
   const [deleting, setDeleting] = useState(false);
   const subSessionCount = toDelete
      ? sessions.filter((s) => s.parent?.session_id === toDelete.id).length
      : 0;
   const [menuError, setMenuError] = useState<string | null>(null);
   const [sidebarOpen, toggleSidebar] = useSidebarOpen();
   const [toolbar, setToolbar] = useState<HTMLDivElement | null>(null);
   const [status, setStatus] = useState<HTMLDivElement | null>(null);
   const [indicator, setIndicator] = useState<HTMLSpanElement | null>(null);
   const [menu, setMenu] = useState<HTMLDivElement | null>(null);

   const report = useReportError();
   const SharedView = sharedView();
   const TasksView = tasksView();
   const update = useUpdate();

   // The sidebar's rows, top to bottom (next/previous session, go to session N).
   const order = useRef<string[]>([]);
   const onOrder = useCallback((ids: string[]) => {
      order.current = ids;
   }, []);
   /** The app shell's shortcuts (the user's bindings); set each render, so they act on the current state. */
   const keyActions = useRef<Partial<Record<ShortcutId, () => void>>>({});
   const goTo = useRef<(n: number) => void>(() => {});
   // Capture phase, so the terminal or an editor never eats them. The recorder in Settings takes every key while it records.
   useEffect(() => {
      const onKey = (e: KeyboardEvent) => {
         if ((e.target as Element | null)?.closest?.(`[${RECORDING_ATTR}]`)) return;
         let run: (() => void) | undefined;
         const n = goToKey(e);
         if (n !== null) run = () => goTo.current(n);
         else
            for (const [id, act] of Object.entries(keyActions.current)) {
               if (act && isShortcutEvent(e, id as ShortcutId)) {
                  run = act;
                  break;
               }
            }
         if (!run) return;
         e.preventDefault();
         e.stopPropagation();
         run();
      };
      window.addEventListener("keydown", onKey, true);
      return () => window.removeEventListener("keydown", onKey, true);
   }, []);

   const { back, forward } = nav;
   // Back/forward from the app menu (View > Back / Forward, Opt+Cmd+Left / Right).
   useEffect(
      () =>
         listenHost("nav", (dir) => {
            if (dir === "back") back();
            else if (dir === "forward") forward();
         }),
      [back, forward],
   );
   // Back/forward: Cmd+[ / Cmd+] (not while typing) and the mouse's back/forward buttons.
   useEffect(() => {
      const typing = (t: EventTarget | null) =>
         t instanceof HTMLElement &&
         (t.isContentEditable || t.tagName === "INPUT" || t.tagName === "TEXTAREA");
      const onKey = (e: KeyboardEvent) => {
         if (!e.metaKey || e.ctrlKey || e.altKey || e.shiftKey || typing(e.target)) return;
         if (e.key === "[") back();
         else if (e.key === "]") forward();
         else return;
         e.preventDefault();
      };
      const onMouse = (e: MouseEvent) => {
         if (e.button === 3) back();
         else if (e.button === 4) forward();
      };
      window.addEventListener("keydown", onKey);
      window.addEventListener("mouseup", onMouse);
      return () => {
         window.removeEventListener("keydown", onKey);
         window.removeEventListener("mouseup", onMouse);
      };
   }, [back, forward]);

   // The Quick overlay's "Open in main window" (ADR 0022).
   useEffect(
      () =>
         listenHost("select-session", (id) => {
            if (typeof id !== "string") return;
            setSelected(id);
            client.listSessions().then(setSessions, (e) => report("Could not load sessions", e));
         }),
      [client, report, setSelected],
   );
   // The `harness` command (ADR 0030): `diff` opens a Folder Diff window, `new` the Composer with the folder.
   useCliRequests(
      useCallback(
         (r) => {
            if (r.kind === "diff")
               openWindow("diff-folder", diffWindowUrl({ folder: r.folder }, ALL_CHANGES), {
                  title: `Diff: ${baseName(r.folder)}`,
                  remember: "diff",
                  overlayTitleBar: true,
               }).catch((e) => report("Could not open the diff window", e));
            else if (r.kind === "new") {
               setComposerFolder(r.folder);
               setComposer(true);
            }
         },
         [report, setComposer],
      ),
   );
   // The overlay's draft (a Quick Session nobody wrote in yet) is not listed until it is used.
   const listed = useMemo(() => hideUnusedQuick(sessions, selected), [sessions, selected]);

   const current = sessions.find((s) => s.id === selected) ?? null;
   useMarkSeen(client, current);
   useTurnNotices(client, sessions, selected, setSelected);
   const currentParent = current?.parent
      ? sessions.find((s) => s.id === current.parent?.session_id)
      : undefined;
   const git = useGitRef(client, current);
   const sidebar = useSidebarWidth();
   const attention = sessions.filter((s) => !s.archived && s.status === "needs_attention").length;
   // A Turn is in flight somewhere: a restart to update would cut it off.
   const busy = sessions.some((s) => s.status !== "idle");
   const refresh = useCallback(() => client.listSessions().then(setSessions), [client]);

   useEffect(() => {
      document.title = attention > 0 ? `(${attention}) Harness` : "Harness";
   }, [attention]);

   const toggleArchive = (s: SessionSummary) => {
      setMenuError(null);
      (s.archived ? client.unarchiveSession(s.id) : client.archiveSession(s.id))
         .then(refresh)
         .catch((e) => setMenuError(errText(e)));
   };
   const { startQuick, agentSwitch, frontends } = useQuickLifecycle({
      client,
      sessions,
      selected,
      setSelected,
      setComposer,
      refresh,
      report,
      agentsVersion,
   });
   const resetTitle = (s: SessionSummary) =>
      client.resetSessionTitle(s.id).catch((e) => report("Could not reset the title", e));
   const askDelete = (s: SessionSummary) => {
      setToDelete(s);
      setDeleteError(null);
   };
   /** First attempt is safe; once the core refused, the same button becomes "Delete anyway". */
   const confirmDelete = async () => {
      if (!toDelete) return;
      setDeleting(true);
      try {
         const ids = withSubSessions(sessions, toDelete.id);
         try {
            await client.deleteSession(toDelete.id, deleteError !== null);
            for (const id of ids) forgetSession(id);
         } catch (e) {
            // Failed partway: the Sessions the core did remove lose their local state too.
            await forgetGone(client, ids);
            throw e;
         }
         if (selected === toDelete.id) setSelected(null);
         setToDelete(null);
         await refresh();
      } catch (e) {
         setDeleteError(errText(e));
      } finally {
         setDeleting(false);
      }
   };
   const step = (by: number) => {
      const ids = order.current;
      if (ids.length === 0) return;
      const at = selected ? ids.indexOf(selected) : -1;
      const next = at < 0 ? (by > 0 ? 0 : ids.length - 1) : (at + by + ids.length) % ids.length;
      const id = ids[next];
      if (id) setSelected(id);
   };
   keyActions.current = {
      settings: () => setSettingsSection((s) => s ?? sectionStore.get()),
      newSession: () => setComposer(true),
      toggleSidebar,
      nextSession: () => step(1),
      previousSession: () => step(-1),
      archiveSession: current && !current.archived ? () => toggleArchive(current) : undefined,
      deleteSession: current ? () => askDelete(current) : undefined,
   };
   goTo.current = (n) => {
      const id = order.current[n - 1];
      if (id) setSelected(id);
   };
   const controls = (
      <WindowControls
         sidebarOpen={sidebarOpen}
         onToggleSidebar={toggleSidebar}
         onBack={nav.canBack ? nav.back : undefined}
         onForward={nav.canForward ? nav.forward : undefined}
         onNew={() => setComposer(true)}
      />
   );
   // Sidebar hidden: the controls move next to the traffic lights in the main header.
   const leading = sidebarOpen ? undefined : (
      <div className={cn("mr-2 flex shrink-0 items-center gap-1.5", trafficLights && "pl-[68px]")}>
         {controls}
         <DevBadge />
      </div>
   );

   // The ⌘K Command Overlay (ADR 0037); `reveal` is where it asked the selected Session's View to go.
   const [overlayOpen, setOverlayOpen] = useState(false);
   useOverlayShortcut(useCallback(() => setOverlayOpen((o) => !o), []));
   const [reveal, setReveal] = useState<{ sessionId: string; reveal: Reveal } | null>(null);
   // Another Session shown: its reveal is spent (a later mount must not jump again).
   useEffect(() => {
      setReveal((r) => (r && r.sessionId !== selected ? null : r));
   }, [selected]);
   const canArchive = !!current && !current.archived;
   const canDelete = !!current;
   const overlayCmds = useMemo(
      () =>
         overlayCommands({
            newSession: () => setComposer(true),
            openSettings: () => setSettingsSection((s) => s ?? sectionStore.get()),
            openTasks: TasksView ? () => openTasks(null) : undefined,
            toggleSidebar,
            back,
            forward,
            // Through `keyActions`: they act on the Session selected when run.
            archiveSession: canArchive ? () => keyActions.current.archiveSession?.() : undefined,
            deleteSession: canDelete ? () => keyActions.current.deleteSession?.() : undefined,
            rebuildSearchIndex: () =>
               client
                  .rebuildSearchIndex()
                  .catch((e) => report("Could not rebuild the search index", e)),
         }),
      [
         setComposer,
         TasksView,
         openTasks,
         toggleSidebar,
         back,
         forward,
         canArchive,
         canDelete,
         client,
         report,
      ],
   );
   const onOverlayAction = (a: OverlayAction) => {
      if (a.type === "select") {
         setSelected(a.sessionId);
         if (a.reveal)
            setReveal((r) => ({
               sessionId: a.sessionId,
               reveal: { ...a.reveal, nonce: (r?.reveal.nonce ?? 0) + 1 },
            }));
      } else if (a.type === "window") {
         const s = sessions.find((x) => x.id === a.sessionId);
         openViewWindow(a.sessionId, s?.title ?? "Session").catch((e) =>
            report("Could not open window", e),
         );
      } else if (a.type === "shared") openShared(a.id);
      else if (a.type === "tasks") openTasks(a.id);
   };

   const showsSession = !(inTasks && TasksView) && !sharedId && !!current;

   return (
      <div ref={groundRef} className="islands-ground flex h-full">
         {sidebarOpen && (
            <aside
               className="relative flex shrink-0 flex-col border-r bg-card islands:border-r-0 islands:bg-transparent"
               style={{ width: sidebar.width }}
            >
               <ResizeHandle label="Resize sidebar" {...sidebar.handle} />
               <div
                  data-tauri-drag-region
                  className={cn(
                     "flex h-11 shrink-0 items-center gap-1 pr-2",
                     trafficLights ? "pl-[76px]" : "pl-3",
                  )}
               >
                  <div data-tauri-drag-region className="h-full flex-1" />
                  <DevBadge />
                  {controls}
               </div>
               {/* Islands layout: the header stays on the ground, the rest is one island (the stripes divide it from the chat). */}
               <div className="flex min-h-0 flex-1 flex-col islands:overflow-hidden islands:rounded-island islands:bg-background">
                  <SessionList
                     sessions={listed}
                     selected={selected}
                     onSelect={setSelected}
                     onOrder={onOrder}
                     onArchive={toggleArchive}
                     onDelete={askDelete}
                     onRename={setRenaming}
                     onResetTitle={resetTitle}
                     onOpenWindow={(s) =>
                        openViewWindow(s.id, s.title).catch((e) =>
                           report("Could not open window", e),
                        )
                     }
                     frontends={frontends}
                     onNewQuick={(frontendId) => void startQuick(frontendId)}
                     onNewInFolder={(folder) => {
                        setComposerFolder(folder);
                        setComposer(true);
                     }}
                  >
                     {menuError && (
                        <p role="alert" className="px-4 pb-2 text-xs text-destructive">
                           {menuError}
                        </p>
                     )}
                  </SessionList>
                  {TasksView && (
                     <TasksEntry tasks={tasks} selected={inTasks} onOpen={() => openTasks(null)} />
                  )}
                  <SharedArtifactsSection
                     list={sharedList}
                     selected={sharedId}
                     onSelect={openShared}
                  />
                  <UpdateFooter update={update} busy={busy} />
               </div>
            </aside>
         )}
         <main
            className={cn(
               "flex min-w-0 flex-1 flex-col",
               // Islands layout: a Session's dock makes its own islands; any other view is one island.
               !showsSession &&
                  "islands:overflow-hidden islands:rounded-island islands:bg-background",
               // No stripe divides it from the sidebar island: keep one gap.
               !showsSession && sidebarOpen && "islands:ml-[var(--island-gap)]",
            )}
         >
            {inTasks && TasksView ? (
               <TasksView
                  client={client}
                  selected={taskId}
                  onSelect={openTasks}
                  sessions={sessions}
                  onOpenSession={setSelected}
                  onStartFromTask={fromTask.start}
                  leading={leading}
               />
            ) : sharedId ? (
               SharedView && (
                  <SharedView
                     key={sharedId}
                     client={client}
                     id={sharedId}
                     sessions={sessions}
                     leading={leading}
                     onOpenSession={setSelected}
                     onAttach={() => setAttachOpen(true)}
                     onNewSession={() => setComposer(true, sharedId)}
                     onDeleted={() => setSelection(null)}
                     onOpenInEditor={() =>
                        client.openSharedInEditor(sharedId).catch((e) => {
                           if (needsEditor(e)) setSettingsSection("editor");
                           else report("Could not open in editor", e);
                        })
                     }
                  />
               )
            ) : current ? (
               <>
                  <SessionHeader
                     client={client}
                     session={current}
                     parent={currentParent}
                     onRename={() => setRenaming(current)}
                     onOpenParent={() => currentParent && setSelected(currentParent.id)}
                     git={git}
                     leading={leading}
                     toolbarRef={setToolbar}
                     statusRef={setStatus}
                     indicatorRef={setIndicator}
                     menuRef={setMenu}
                     onOpenSettings={() => setSettingsSection(sectionStore.get())}
                     agentUpdates={agentUpdates.fresh}
                     onOpenAgentUpdates={openAgentUpdates}
                     onOpenWindow={() =>
                        openViewWindow(current.id, current.title).catch((e) =>
                           report("Could not open window", e),
                        )
                     }
                     onChooseEditor={() => setSettingsSection("editor")}
                  />
                  <div className="min-h-0 flex-1">
                     <ViewHost
                        transport={transport}
                        sessionId={current.id}
                        frontendId={current.frontend_id}
                        toolbar={toolbar}
                        status={status}
                        indicator={indicator}
                        menu={menu}
                        onGitRefresh={git.refresh}
                        agentSwitch={agentSwitch}
                        onOpenShared={openShared}
                        onOpenSession={setSelected}
                        onOpenTasks={TasksView ? openTasks : undefined}
                        onOpenInstructions={(scope) => {
                           setInstructionsScope(scope);
                           setSettingsSection("instructions");
                        }}
                        onStartFromTask={fromTask.start}
                        sessions={sessions}
                        reveal={reveal?.sessionId === current.id ? reveal.reveal : undefined}
                     />
                  </div>
               </>
            ) : (
               <div className="relative grid flex-1 place-items-center text-sm text-muted-foreground">
                  {/* Overlay header: drag handle without pushing the message down. */}
                  <div
                     data-tauri-drag-region
                     className="absolute inset-x-0 top-0 flex h-11 items-center pl-5"
                  >
                     {leading}
                  </div>
                  <StartScreen
                     client={client}
                     sessions={sessions}
                     onNew={() => setComposer(true)}
                     onSearch={() => setOverlayOpen(true)}
                     onSettings={() => setSettingsSection((s) => s ?? sectionStore.get())}
                     onAgents={() => setSettingsSection("agents")}
                     onOpen={setSelected}
                  />
               </div>
            )}
         </main>
         <SessionRenameDialog
            client={client}
            session={renaming}
            onClose={() => setRenaming(null)}
         />
         <DeleteSessionDialog
            toDelete={toDelete}
            subSessionCount={subSessionCount}
            deleteError={deleteError}
            deleting={deleting}
            onCancel={() => setToDelete(null)}
            onConfirm={() => void confirmDelete()}
         />
         {sharedId && (
            <AttachDialog
               open={attachOpen}
               onOpenChange={setAttachOpen}
               sessions={listed.filter((s) => !s.archived)}
               attached={sharedList?.find((e) => e.meta.id === sharedId)?.meta.attached ?? []}
               onPick={(sessionId) =>
                  client.attachSharedArtifact(sessionId, sharedId).then(() => {
                     setAttachOpen(false);
                     setSelected(sessionId);
                  })
               }
            />
         )}
         {fromTask.dialog}
         <SettingsDialog
            client={client}
            open={settingsSection !== null}
            onOpenChange={(o) => {
               if (o) return;
               setSettingsSection(null);
               setInstructionsScope(null);
               setAgentsTarget(null);
            }}
            section={settingsSection ?? "appearance"}
            onSectionChange={setSettingsSection}
            instructionsScope={instructionsScope}
            agentsTarget={agentsTarget}
            sessionId={selected}
            busy={busy}
            agentsVersion={agentsVersion}
            onAgentsChanged={() => setAgentsVersion((v) => v + 1)}
            onMcpChanged={() => setMcpVersion((v) => v + 1)}
            agentUpdates={agentUpdates}
            onOpenSession={(id) => {
               setSettingsSection(null);
               setInstructionsScope(null);
               setAgentsTarget(null);
               refresh().then(
                  () => setSelected(id),
                  (e) => report("Could not load sessions", e),
               );
            }}
         />
         <CommandOverlay
            open={overlayOpen}
            onOpenChange={setOverlayOpen}
            client={client}
            sessions={sessions}
            current={current}
            panels={(current && registry[current.frontend_id]?.panels) || []}
            commands={overlayCmds}
            onAction={onOverlayAction}
         />
         <ComposerDialog
            client={client}
            open={composer}
            onOpenChange={(o) => {
               setComposer(o);
               if (!o) setComposerFolder(null);
            }}
            folder={composerFolder}
            agentsVersion={agentsVersion}
            mcpVersion={mcpVersion}
            sessions={sessions}
            onManageAgents={() => {
               setComposer(false);
               setSettingsSection("agents");
            }}
            onCreated={(id) => {
               const shared = attachOnCreate.current;
               attachOnCreate.current = null;
               setSelected(id);
               refresh().catch((e) => report("Could not load sessions", e));
               if (shared)
                  client
                     .attachSharedArtifact(id, shared)
                     .catch((e) => report("Could not attach the shared artifact", e));
            }}
         />
      </div>
   );
}

/** ⌘1 to ⌘9 (no other modifier, not in a recorder): the sidebar's row N. Fixed, not a binding. */
function goToKey(e: KeyboardEvent): number | null {
   if (!e.metaKey || e.ctrlKey || e.altKey || e.shiftKey) return null;
   const m = /^Digit([1-9])$/.exec(e.code);
   return m ? Number(m[1]) : null;
}
