import { cn, Input, VirtualList } from "@harness/ui";
import { useMemo, useState } from "react";
import { IconGlyph } from "../elements/IconGlyph";
import { useIconLib } from "../elements/iconLib";
import { rememberIcon, useRecentIcons } from "./recentIcons";

const COLS = 8;
const CELL = 36;
/** Room for the overlay scrollbar (`ScrollBar`, `w-2`) right of the last column. */
const SCROLLBAR = 8;
/** Rows kept above and below the view (each is `COLS` icons that load their chunks). */
const OVERSCAN = 2;

/** The names that contain every word of `query` (any case), in the library's order. */
export function filterIcons(names: readonly string[], query: string): readonly string[] {
   const words = query
      .toLowerCase()
      .split(/[\s-]+/)
      .filter(Boolean);
   if (!words.length) return names;
   return names.filter((n) => words.every((w) => n.includes(w)));
}

function Cell({
   name,
   current,
   onPick,
   onHover,
}: {
   name: string;
   current?: string;
   onPick: (name: string) => void;
   onHover: (name: string | null) => void;
}) {
   return (
      <button
         type="button"
         aria-label={name}
         onClick={() => onPick(name)}
         onMouseEnter={() => onHover(name)}
         onMouseLeave={() => onHover(null)}
         className={cn(
            "flex shrink-0 items-center justify-center rounded-md text-foreground hover:bg-accent",
            name === current && "bg-accent",
         )}
         style={{ width: CELL, height: CELL }}
      >
         <IconGlyph name={name} size={20} color="currentColor" stroke={2} />
      </button>
   );
}

/**
 * Search over Lucide's icons with a virtualized grid and the icons used last. `onPick` gets the
 * name (and the pick is remembered). `current`: the icon selected now, marked in the grid.
 */
export function IconPicker({
   onPick,
   current,
}: {
   onPick: (name: string) => void;
   current?: string;
}) {
   const lib = useIconLib();
   const recent = useRecentIcons();
   const [query, setQuery] = useState("");
   const [hover, setHover] = useState<string | null>(null);
   const names = useMemo(() => (lib ? filterIcons(lib.iconNames, query) : []), [lib, query]);
   const pick = (name: string) => {
      rememberIcon(name);
      onPick(name);
   };
   const rows = Math.ceil(names.length / COLS);
   return (
      <div className="flex flex-col gap-2 select-none" style={{ width: COLS * CELL + SCROLLBAR }}>
         <Input
            autoFocus
            // A search field: macOS offers no autofill (one-time codes) on it.
            type="search"
            className="[&::-webkit-search-cancel-button]:hidden"
            value={query}
            placeholder="Search icons"
            aria-label="Search icons"
            onChange={(e) => setQuery(e.target.value)}
            onKeyDown={(e) => {
               if (e.key === "Enter" && names[0]) pick(names[0]);
            }}
         />
         {!query && recent.length > 0 && (
            <div className="flex flex-col gap-1">
               <div className="px-0.5 text-[11px] font-medium text-muted-foreground">Recent</div>
               <div className="flex flex-wrap">
                  {recent.map((n) => (
                     <Cell key={n} name={n} current={current} onPick={pick} onHover={setHover} />
                  ))}
               </div>
            </div>
         )}
         <div className="flex flex-col" style={{ height: Math.min(256, Math.max(rows, 2) * CELL) }}>
            <VirtualList
               className="flex-1"
               count={rows}
               getKey={(i) => i}
               estimateSize={CELL}
               overscan={OVERSCAN}
               paddingStart={0}
               stickToBottom={false}
               empty={
                  <div className="p-6 text-center text-xs text-muted-foreground">
                     {lib ? "No icons match" : "Loading icons"}
                  </div>
               }
               renderRow={(row) => (
                  <div className="flex">
                     {names.slice(row * COLS, row * COLS + COLS).map((n) => (
                        <Cell key={n} name={n} current={current} onPick={pick} onHover={setHover} />
                     ))}
                  </div>
               )}
            />
         </div>
         <div className="h-4 truncate px-0.5 text-xs text-muted-foreground select-text">
            {hover ?? current ?? ""}
         </div>
      </div>
   );
}
