// The one grammar of Linear issue references in text, as regex sources. Every place that recognizes an issue ref builds
// on these (`findIssueRefs`, the prompt's auto-chip, the chat's chips), so an edge changes here once. Pure.
import { URL_REST } from "../derive/links";
import { REF_END, REF_START } from "../github/prGrammar";

/**
 * `https://linear.app/<workspace>/issue/KEY-12`, optionally followed by a slug, then a `?query` or `#fragment` that ends
 * as a bare URL does (`URL_REST`: not in trailing punctuation or a closing bracket). So the whole URL is one ref, as a
 * link chip would take it. Groups: workspace, key.
 */
export const LINEAR_URL = String.raw`https?://linear\.app/([\w-]+)/issue/([A-Za-z][A-Za-z0-9_]*-\d+)(?:/[\w-]*)?(?:[?#]${URL_REST})?`;

const escapeRe = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

/**
 * A bare key `PREFIX-<digit>\d*` for the given team prefixes only (escaped, upper case, case-sensitive), at word
 * boundaries (`XHAR-1`, `HAR-1x` and `har-1` are no refs). With no prefixes it never matches. Group 1: the key.
 */
export function issueKeyRe(prefixes: readonly string[], flags = "g"): RegExp {
   const alt = prefixes
      .map((p) => p.trim().toUpperCase())
      .filter((p) => /^[A-Z][A-Z0-9_]*$/.test(p))
      .map(escapeRe)
      .join("|");
   // `(?!)` never matches.
   if (!alt) return new RegExp("(?!)", flags);
   return new RegExp(`${REF_START}((?:${alt})-[1-9]\\d*)${REF_END}`, flags);
}
