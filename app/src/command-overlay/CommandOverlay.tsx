import { type HarnessClient, type SessionSummary, useStoredValue } from "@harness/api";
import {
   Command,
   CommandDialog,
   CommandEmpty,
   CommandGroup,
   CommandInput,
   CommandList,
   ScrollArea,
} from "@harness/ui";
import { Command as CommandKey, CornerDownLeft, Option } from "lucide-react";
import { type KeyboardEvent, type ReactNode, useEffect, useMemo, useRef, useState } from "react";
import { queryList } from "./defaultList";
import { HitRow, type RowContext } from "./HitRow";
import { type Modifier, modifierOf, type OverlayAction, openHit } from "./openHit";
import { parseInput } from "./parseInput";
import { Preview } from "./preview/Preview";
import { pushRecent, recentCommands } from "./recent";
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
 * The ⌘K Command Overlay (ADR 0036): one input over Sessions, this Session's panels, Commands and (once the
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
   const search = useSearch(client, query, scope, { currentFolder });
   // A hit's "+N more" opened: that Session's own search, in place of its collapsed hits.
   const [expanded, setExpanded] = useState<string | null>(null);
   const more = useSearch(client, expanded ? query : "", scope, {
      currentFolder,
      sessionId: expanded,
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
   const selected = items.find((i) => i.key === value) ?? items[0];
   // A new query starts at its first row.
   const firstKey = items[0]?.key ?? "";
   // biome-ignore lint/correctness/useExhaustiveDependencies: only a new input moves the selection.
   useEffect(() => setValue(firstKey), [input]);
   // Fresh each time it opens: no query, the first row.
   useEffect(() => {
      if (!open) return;
      setInput("");
      setValue("");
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
      // Tab is kept for Ask (v3).
      if (e.key === "Tab") e.preventDefault();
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
            </div>
            <div className="flex min-h-0 flex-1">
               <div
                  className="min-h-0 basis-[56%] border-r"
                  onPointerDownCapture={(e) => {
                     pointerMod.current = modifierOf(e);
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
               <ScrollArea className="min-h-0 flex-1 bg-muted/30" viewportClassName="h-full">
                  <div className="p-5">
                     <Preview item={selected} ctx={ctx} />
                  </div>
               </ScrollArea>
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
               <span className="flex-1" />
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
