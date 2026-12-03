import { codec, storedValue } from "@harness/api";

const MAX = 5;
const isIds = (v: unknown): v is string[] =>
   Array.isArray(v) && v.every((x) => typeof x === "string");

/** The ids of the Commands run last from the overlay, newest first: a JSON array of strings. */
export const recentCommands = storedValue<string[]>({
   key: "harness.commandOverlay.recent",
   scope: "app",
   parse: codec.json(isIds, []),
});

/** Puts `id` first (once), keeps at most five. */
export function pushRecent(id: string) {
   recentCommands.set([id, ...recentCommands.get().filter((x) => x !== id)].slice(0, MAX));
}
