// Bare web URLs in text and their short display, for link chips (messages, prompt) and References. Pure.

/** A bare `http(s)://` URL, as regex source: no whitespace, brackets, quotes or angle brackets in it, and it does not end
 * in punctuation (`see https://x.dev.` ends before the dot). */
export const BARE_URL = String.raw`https?:\/\/[^\s<>()[\]{}"'\x60]*[^\s<>()[\]{}"'\x60.,;:!?*_~]`;

/** A URL starts at the start, after whitespace or `(`. */
const URLS = new RegExp(String.raw`(?<=^|[\s(])${BARE_URL}`, "g");

export type UrlMatch = { start: number; end: number; url: string };

/** The bare URLs in `text`. */
export function findUrls(text: string): UrlMatch[] {
   return [...text.matchAll(URLS)].map((m) => ({
      start: m.index,
      end: m.index + m[0].length,
      url: m[0],
   }));
}

const decode = (s: string) => {
   try {
      return decodeURI(s);
   } catch {
      return s;
   }
};

/** `host/path?query` of a URL, for display: no scheme, no `www.`, no `#fragment`, no lone `/`. Example:
 * `https://www.example.com/docs/a?b=1#c` → `example.com/docs/a?b=1`. */
export function shortUrl(url: string): string {
   try {
      const u = new URL(url);
      const host = u.host.replace(/^www\./, "");
      const path = u.pathname === "/" ? "" : u.pathname;
      return decode(`${host}${path}${u.search}`);
   } catch {
      return url.replace(/^[a-z]+:\/\//i, "").replace(/#.*$/, "");
   }
}
