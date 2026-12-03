import type { Scope } from "./types";

const PREFIXES: Record<string, Scope> = {
   ">": "commands",
   "@": "sessions",
   "#": "panels",
   "/": "messages",
};

/**
 * The scope and query of the overlay's input. A first character `>` `@` `#` or `/` picks a scope; the query
 * is the rest without its leading spaces. Trailing spaces stay: the search reads them (no prefix match on a
 * finished word).
 */
export function parseInput(raw: string): { scope: Scope; query: string } {
   const text = raw.trimStart();
   const scope = PREFIXES[text[0] ?? ""];
   return scope ? { scope, query: text.slice(1).trimStart() } : { scope: "all", query: text };
}

/** The input's prefix for a scope ("" for all). @internal (its test) */
export const prefixOf = (scope: Scope) =>
   Object.entries(PREFIXES).find(([, s]) => s === scope)?.[0] ?? "";
