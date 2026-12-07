import { useRef, useSyncExternalStore } from "react";
import type { CanvasDoc } from "../doc/schema";
import type { Board } from "./board";

/**
 * A part of the board's document, for React: re-renders only when `select`'s result changes (by
 * `equal`, default `Object.is`). While `equal` holds, the last result is returned again, so an
 * object or array result keeps its identity. `select` runs again on a new document or a new
 * `select` (keep it stable with `useCallback` when it closes over other values).
 */
export function useDocSelect<T>(
   board: Board,
   select: (doc: CanvasDoc) => T,
   equal: (a: T, b: T) => boolean = Object.is,
): T {
   const last = useRef<{ doc: CanvasDoc; select: (doc: CanvasDoc) => T; value: T } | null>(null);
   const get = () => {
      const doc = board.doc();
      const c = last.current;
      if (c && c.doc === doc && c.select === select) return c.value;
      const next = select(doc);
      const value = c && equal(c.value, next) ? c.value : next;
      last.current = { doc, select, value };
      return value;
   };
   return useSyncExternalStore(board.store.subscribe, get);
}

/** Same length and the same items (`===`), in order. */
export function sameItems<T>(a: readonly T[], b: readonly T[]): boolean {
   return a.length === b.length && a.every((x, i) => x === b[i]);
}
