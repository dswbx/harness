import { onSessionForgotten, type Stored, storedValue } from "@harness/api";
import type { FilePatch } from "@harness/frontend-kit/changes";

/** Path → fingerprint of the diff the user marked viewed. A new diff of that file is not viewed. */
export type Viewed = Readonly<Record<string, string>>;

/** FNV-1a over the file's diff section, plus its length: cheap, and enough to see a change. */
export function fingerprint(text: string): string {
   let h = 0x811c9dc5;
   for (let i = 0; i < text.length; i++) {
      h ^= text.charCodeAt(i);
      h = Math.imul(h, 0x01000193);
   }
   return `${(h >>> 0).toString(36)}.${text.length.toString(36)}`;
}

export const isViewed = (v: Viewed, f: FilePatch) => v[f.path] === fingerprint(f.text);

export function setViewed(v: Viewed, f: FilePatch, on: boolean): Viewed {
   const { [f.path]: _, ...rest } = v;
   return on ? { ...rest, [f.path]: fingerprint(f.text) } : rest;
}

export function parseViewed(raw: string | null): Viewed {
   if (!raw) return {};
   try {
      const o: unknown = JSON.parse(raw);
      if (typeof o !== "object" || o === null || Array.isArray(o)) return {};
      return Object.fromEntries(
         Object.entries(o).filter((e): e is [string, string] => typeof e[1] === "string"),
      );
   } catch {
      return {};
   }
}

// Per Session: kept across reloads and windows.
const stores = new Map<string, Stored<Viewed>>();
onSessionForgotten((id) => void stores.delete(id));
export const viewedStore = (sessionId: string) => {
   let s = stores.get(sessionId);
   if (!s) {
      s = storedValue<Viewed>({
         key: `harness.changes.viewed.${sessionId}`,
         scope: { session: sessionId },
         parse: parseViewed,
      });
      stores.set(sessionId, s);
   }
   return s;
};
