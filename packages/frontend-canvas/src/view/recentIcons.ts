import { codec, type Stored, storedValue, useStoredValue } from "@harness/api";

/** How many recently used icons the picker keeps. */
export const RECENT_MAX = 16;

const isNames = (v: unknown): v is string[] =>
   Array.isArray(v) && v.every((n) => typeof n === "string");

/** The icons the user picked last, newest first (per window; bad data reads as none). */
export const recentIcons: Stored<string[]> = storedValue<string[]>({
   key: "harness.canvas.recentIcons",
   scope: "app",
   parse: codec.json(isNames, []),
});

/** `list` with `name` first and no repeat, at most `RECENT_MAX` long. */
export const withRecent = (list: readonly string[], name: string): string[] =>
   [name, ...list.filter((n) => n !== name)].slice(0, RECENT_MAX);

export const rememberIcon = (name: string) =>
   void recentIcons.set(withRecent(recentIcons.get(), name));

export const useRecentIcons = () => useStoredValue(recentIcons);
