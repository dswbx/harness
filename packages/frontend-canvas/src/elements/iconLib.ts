import { useEffect, useState } from "react";

// Lucide's dynamic icons, loaded on first use: `lucide-react/dynamic` holds a map of one lazy import
// per icon (4000+ names), so it stays out of the main chunk, and each icon is its own small chunk.

type Lib = typeof import("lucide-react/dynamic");

let pending: Promise<Lib> | null = null;
let ready: Lib | null = null;
let names: ReadonlySet<string> | null = null;

/** Loads the icon library once. */
export function loadIconLib(): Promise<Lib> {
   pending ??= import("lucide-react/dynamic").then((m) => {
      ready = m;
      names = new Set(m.iconNames);
      return m;
   });
   return pending;
}

/** The icon library once it is loaded (null until then; the first call starts loading it). */
export function useIconLib(): Lib | null {
   const [lib, setLib] = useState<Lib | null>(ready);
   useEffect(() => {
      if (ready) return setLib(ready);
      let live = true;
      void loadIconLib().then((m) => live && setLib(m));
      return () => {
         live = false;
      };
   }, []);
   return lib;
}

/** Whether `name` is a Lucide icon, once the library is loaded (null before). */
export const isIconName = (name: string): boolean | null => (names ? names.has(name) : null);

/** The icon names in the library, for a search or a check (loads the library). */
export async function iconNameSet(): Promise<ReadonlySet<string>> {
   await loadIconLib();
   return names ?? new Set();
}

/** Up to `max` names that contain `query` (or look like it), for an error message. */
export function similarNames(all: Iterable<string>, query: string, max = 5): string[] {
   const q = query.toLowerCase().replace(/[^a-z0-9]+/g, "-");
   const out: string[] = [];
   for (const n of all) {
      if (n.includes(q) || (q.length > 2 && q.includes(n))) out.push(n);
      if (out.length >= max) break;
   }
   return out;
}
