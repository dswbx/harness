import {
   type HarnessClient,
   type SemanticState,
   type SessionSummary,
   useStoredValue,
} from "@harness/api";
import {
   Command,
   CommandDialog,
   CommandEmpty,
   CommandGroup,
   CommandInput,
   CommandList,
   cn,
   ScrollArea,
} from "@harness/ui";
import { Command as CommandKey, CornerDownLeft, Option } from "lucide-react";
import { type KeyboardEvent, type ReactNode, useEffect, useMemo, useRef, useState } from "react";
import { queryList } from "./defaultList";
import { HitRow, type RowContext } from "./HitRow";
import { type Modifier, modifierOf, type OverlayAction, openHit } from "./openHit";
import { parseInput } from "./parseInput";
import { MeaningNote, Preview } from "./preview/Preview";
import { pushRecent, recentCommands } from "./recent";
import {
   defaultMode,
   groupDigits,
   MODES,
   modesFor,
   percentOf,
   type SearchMode,
   stepMode,
   useSemanticState,
} from "./semantic";
import type { OverlayCommand, OverlayItem } from "./types";
import { mergeExpanded, useSearch } from "./useSearch";

const SCOPE_LABEL = {
   commands: "Commands",
   sessions: "Sessions",
   panels: "Panels",
   messages: "Messages",
} as const;

/** Agent names by id, read once per open. Unknown ids show as they are. */
export function useAgentNames(client: HarnessClient, open: boolean) {
   const [names, setNames] = useState<ReadonlyMap<string, string>>(new Map());
   useEffect(() => {
      if (!open) return;
      let live = true;
      client.listAgents().then(
         (agents) => live && setNames(new Map(agents.map((a) => [a.id, a.name]))),
         () => {},
      );
      return () => {
         live = false;
      };
   }, [client, open]);
   return names;
}

function Hint({ keys, label }: { keys: ReactNode; label: string }) {
   return (
      <span className="flex items-center gap-1.5">
         <kbd className="flex h-5 min-w-5 items-center justify-center gap-0.5 rounded border bg-background px-1 font-sans text-[11px] [&_svg]:size-3">
            {keys}
         </kbd>
         {label}
      </span>
   );
}

/**
 * The mode icon left of the query: the search icon for full text, sparkles on a muted ground for Smart. With
 * more than one mode it is a button: a click picks the next mode (as Tab does), and focus stays in the input.
 */
export function ModeButton({
   mode,
   modes,
   onPick,
}: {
   mode: SearchMode;
   modes: readonly SearchMode[];
   onPick: (mode: SearchMode) => void;
}) {
   const { icon: Icon, label, className } = MODES[mode];
   const box = "grid size-6 shrink-0 place-items-center rounded-md";
   if (modes.length < 2)
      return (
         <span className={cn(box, "-ml-1 text-muted-foreground")}>
            <Icon className="size-3.5" />
         </span>
      );
   return (
      <button
         type="button"
         tabIndex={-1}
         aria-label={`Search mode: ${label}. Click or press Tab for the next mode.`}
         title={`${label} · Tab for the next mode`}
         className={cn(box, "-ml-1 hover:bg-accent hover:text-foreground", className)}
         onMouseDown={(e) => e.preventDefault()}
         onClick={() => onPick(stepMode(modes, mode, 1))}
      >
         <Icon className="size-3.5" />
      </button>
   );
}

/** Embed progress for the footer while semantic search downloads, loads or embeds; else nothing. */
export function SemanticProgress({ state }: { state: SemanticState | null }) {
   if (state?.type === "Loading") return <span className="tabular-nums">Loading model…</span>;
   if (state?.type !== "Downloading" && state?.type !== "Embedding") return null;
   const pct = percentOf(state.done, state.total);
   return (
      <span className="flex items-center gap-2 tabular-nums">
         <span className="h-1 w-20 overflow-hidden rounded-full bg-muted">
            <span className="block h-full bg-foreground/60" style={{ width: `${pct}%` }} />
         </span>
         {state.type === "Downloading"
            ? `Downloading model ${Math.floor(pct)}%`
            : `Embedding ${groupDigits(state.done)} / ${groupDigits(state.total)}`}
      </span>
   );
}

/** Keys cmdk moves the selection with (cmdk 1.1: arrows, Home, End, and Ctrl+N/J/P/K). */
const MOVE_KEYS = new Set(["ArrowUp", "ArrowDown", "Home", "End"]);
const isMoveKey = (e: { key: string; ctrlKey: boolean }) =>
   MOVE_KEYS.has(e.key) || (e.ctrlKey && ["n", "j", "p", "k"].includes(e.key));

/**
 * The ⌘K Command Overlay (ADR 0037): one input over Sessions, this Session's panels, Commands and (once the
 * Search Index answers) search hits. The list is left, the preview of the row the keys are on right.
 * Enter opens, ⌘Enter opens in a window, ⌥Enter opens the panel the hit is in.
 */
export function CommandOverlay({
   open,
   onOpenChange,
   client,
   sessions,
   current,
   panels,
   commands,
   onAction,
}: {
   open: boolean;
   onOpenChange: (open: boolean) => void;
   client: HarnessClient;
   sessions: readonly SessionSummary[];
   current: SessionSummary | null;
   /** The current Session's Frontend's panels. */
   panels: readonly { id: string; title: string }[];
   commands: readonly OverlayCommand[];
   /** Carries out an open (a Command runs here). */
   onAction: (action: OverlayAction) => void;
}) {
   const [input, setInput] = useState("");
   const [value, setValue] = useState("");
   const { scope, query } = parseInput(input);
   const currentFolder = current?.folder ?? null;
   // Search modes (v2): Smart when semantic search is on; each open starts in the default.
   const [picked, setPicked] = useState<SearchMode | null>(null);
   // Semantic search's state: from the search's replies while there is a query, else read on its own.
   const idle = useSemanticState(client, open, !query.trim());
   const [replied, setReplied] = useState<SemanticState | null>(null);
   const semanticState = replied ?? idle;
   const modes = modesFor(semanticState);
   const mode = picked && modes.includes(picked) ? picked : defaultMode(modes);
   const smart = mode === "smart";
   // Closed: no requests (it stays mounted).
   const search = useSearch(client, query, scope, {
      currentFolder,
      semantic: smart,
      enabled: open,
   });
   useEffect(() => setReplied(search.semantic), [search.semantic]);
   // A hit's "+N more" opened: that Session's own search, in place of its collapsed hits.
   const [expanded, setExpanded] = useState<string | null>(null);
   const more = useSearch(client, expanded ? query : "", scope, {
      currentFolder,
      sessionId: expanded,
      semantic: smart,
      enabled: open,
   });
   const hits = useMemo(
      () => mergeExpanded(search.hits, more.hits, expanded),
      [search.hits, more.hits, expanded],
   );
   // biome-ignore lint/correctness/useExhaustiveDependencies: a new input folds an expanded Session.
   useEffect(() => setExpanded(null), [input, open]);
   const recent = useStoredValue(recentCommands);
   const agentNames = useAgentNames(client, open);
   const groups = useMemo(
      () => queryList({ sessions, current, panels, commands, recent, hits }, scope, query),
      [sessions, current, panels, commands, recent, hits, scope, query],
   );
   const items = useMemo(() => groups.flatMap((g) => g.items), [groups]);
   // The expanded Session's first hit row carries its "Fewer" toggle.
   const firstExpanded = expanded
      ? items.find((i) => i.kind === "hit" && i.hit.sessionId === expanded)?.key
      : undefined;
   // A new query keeps the first row selected until the user moves: its hits come later, and
   // a row picked from the old list would sit mid-list and scroll the list there.
   const [follow, setFollow] = useState(true);
   const selected = (follow ? undefined : items.find((i) => i.key === value)) ?? items[0];
   // biome-ignore lint/correctness/useExhaustiveDependencies: only a new input moves the selection.
   useEffect(() => {
      setFollow(true);
      setValue("");
   }, [input]);
   // Fresh each time it opens: no query, the first row.
   useEffect(() => {
      if (!open) return;
      setInput("");
      setValue("");
      setFollow(true);
      setPicked(null);
   }, [open]);

   const ctx = useMemo<RowContext>(
      () => ({
         sessions: new Map(sessions.map((s) => [s.id, s])),
         client,
         query,
         agentName: (id) => agentNames.get(id) ?? id,
         now: open ? Date.now() : 0,
      }),
      // `open`: ages from when it opened.
      [sessions, client, query, agentNames, open],
   );

   const run = (item: OverlayItem, mod: Modifier) => {
      const action = openHit(item, mod);
      if (action.type === "none") return;
      onOpenChange(false);
      if (action.type === "command") {
         const c = commands.find((x) => x.id === action.id);
         if (!c) return;
         pushRecent(c.id);
         c.run();
      } else onAction(action);
   };
   // A click's keys (cmdk's onSelect has no event).
   const pointerMod = useRef<Modifier>("none");

   const onKeyDown = (e: KeyboardEvent) => {
      if (isMoveKey(e)) setFollow(false);
      // Tab: the next search mode, Shift+Tab the one before; focus stays in the input.
      if (e.key === "Tab") {
         e.preventDefault();
         if (modes.length > 1) setPicked(stepMode(modes, mode, e.shiftKey ? -1 : 1));
         return;
      }
      // → shows all hits of the selected hit's Session, ← folds them back.
      if (e.key === "ArrowRight" && selected?.kind === "hit" && selected.hit.moreInSession > 0) {
         e.preventDefault();
         setExpanded(selected.hit.sessionId);
         return;
      }
      if (e.key === "ArrowLeft" && expanded) {
         e.preventDefault();
         setExpanded(null);
         return;
      }
      if (e.key !== "Enter" || e.nativeEvent.isComposing) return;
      e.preventDefault();
      if (selected) run(selected, modifierOf(e));
   };

   return (
      <CommandDialog
         open={open}
         onOpenChange={onOpenChange}
         title="Command overlay"
         description="Search Sessions, panels and Commands"
         className="h-[min(640px,80vh)]"
      >
         <Command
            shouldFilter={false}
            value={selected?.key ?? ""}
            onValueChange={setValue}
            onKeyDown={onKeyDown}
            loop
            className="rounded-xl"
         >
            <div className="flex items-center border-b pr-3 [&>div]:h-12 [&>div]:flex-1 [&>div]:border-b-0 [&>div]:px-4 [&_input]:text-[15px]">
               <CommandInput
                  icon={<ModeButton mode={mode} modes={modes} onPick={setPicked} />}
                  value={input}
                  onValueChange={setInput}
                  placeholder="Search Sessions, panels, Commands…   > Commands  @ Sessions  # Panels  / Messages"
                  autoFocus
               />
               {scope !== "all" && (
                  <span className="shrink-0 rounded-md bg-accent px-2 py-0.5 text-xs text-accent-foreground">
                     {SCOPE_LABEL[scope]}
                  </span>
               )}
               {modes.length > 1 && (
                  <span
                     aria-hidden
                     className="ml-3 flex shrink-0 items-center gap-1.5 text-xs text-muted-foreground"
                  >
                     <kbd className="rounded border bg-background px-1 font-sans text-[11px]">
                        Tab
                     </kbd>
                     {MODES[stepMode(modes, mode, 1)].label}
                  </span>
               )}
            </div>
            <div className="flex min-h-0 flex-1">
               <div
                  className="min-h-0 min-w-0 basis-[56%] border-r"
                  onPointerDownCapture={(e) => {
                     pointerMod.current = modifierOf(e);
                  }}
                  // cmdk selects the row under a moving pointer.
                  onPointerMove={(e) => {
                     if ((e.target as Element).closest?.("[cmdk-item]")) setFollow(false);
                  }}
               >
                  <CommandList className="h-full max-h-none [&_[cmdk-list]]:p-2">
                     <CommandEmpty>
                        {search.indexing
                           ? "Nothing found yet: still indexing."
                           : "Nothing matches."}
                     </CommandEmpty>
                     {groups.map((g) => (
                        <CommandGroup
                           key={g.id}
                           heading={g.heading}
                           className="[&_[cmdk-group-heading]]:px-2.5 [&_[cmdk-group-heading]]:pt-3 [&_[cmdk-group-heading]]:font-medium"
                        >
                           {g.items.map((item) => (
                              <HitRow
                                 key={item.key}
                                 item={item}
                                 ctx={ctx}
                                 expanded={item.key === firstExpanded}
                                 onExpand={(open) =>
                                    setExpanded(
                                       open && item.kind === "hit" ? item.hit.sessionId : null,
                                    )
                                 }
                                 onSelect={() => {
                                    const mod = pointerMod.current;
                                    pointerMod.current = "none";
                                    run(item, mod);
                                 }}
                              />
                           ))}
                        </CommandGroup>
                     ))}
                  </CommandList>
               </div>
               <div className="flex min-h-0 min-w-0 flex-1 flex-col bg-muted/30">
                  {selected?.kind === "hit" && selected.hit.match === "semantic" && <MeaningNote />}
                  <ScrollArea className="min-h-0 flex-1" viewportClassName="h-full">
                     <div className="p-5">
                        <Preview item={selected} ctx={ctx} />
                     </div>
                  </ScrollArea>
               </div>
            </div>
            <div className="flex h-10 shrink-0 items-center gap-4 border-t px-4 text-xs text-muted-foreground">
               <Hint keys={<CornerDownLeft />} label="Open" />
               <Hint
                  keys={
                     <>
                        <CommandKey />
                        <CornerDownLeft />
                     </>
                  }
                  label="Open in window"
               />
               <Hint
                  keys={
                     <>
                        <Option />
                        <CornerDownLeft />
                     </>
                  }
                  label="Open panel"
               />
               {modes.length > 1 && <Hint keys="Tab" label="Next mode" />}
               <span className="flex-1" />
               <SemanticProgress state={semanticState} />
               {search.indexing && (
                  <span className="tabular-nums">
                     Indexing {search.indexing.done}/{search.indexing.total}…
                  </span>
               )}
               <Hint keys="esc" label="Close" />
            </div>
         </Command>
      </CommandDialog>
   );
}
