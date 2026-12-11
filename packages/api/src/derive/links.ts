// Bare web URLs in text and their short display, for link chips (messages, prompt) and References. Pure.

/** The rest of a bare URL, as regex source: no whitespace, brackets, quotes or angle brackets in it, and it does not end
 * in punctuation (`see https://x.dev.` ends before the dot). */
export const URL_REST = String.raw`[^\s<>()[\]{}"'\x60]*[^\s<>()[\]{}"'\x60.,;:!?*_~]`;
/** A bare `http(s)://` URL, as regex source (see `URL_REST`). */
export const BARE_URL = String.raw`https?:\/\/${URL_REST}`;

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

/** The host (and port) of `u`, parsed from `url`, as written and without `www.`: `u.host` is punycode for a non-ASCII
 * host (`xn--bcher-kva.example` for `bücher.example`). */
function hostOf(url: string, u: URL): string {
   const m = u.host.includes("xn--")
      ? /^[a-z][a-z\d+.-]*:\/\/(?:[^/?#@]*@)?([^/?#]*)/i.exec(url)
      : null;
   return (m ? m[1]!.toLowerCase() : u.host).replace(/^www\./, "");
}

/** The host (and port) of a URL, for display: as written (a non-ASCII host is not punycode), no `www.`. Example:
 * `https://www.bücher.example:8080/a` → `bücher.example:8080`. */
export function shortHost(url: string): string {
   try {
      return hostOf(url, new URL(url));
   } catch {
      return url;
   }
}

/** `host/path?query` of a URL, for display: no scheme, no `www.`, no `#fragment`, no lone `/`. Example:
 * `https://www.example.com/docs/a?b=1#c` → `example.com/docs/a?b=1`. A non-ASCII host shows as written. */
export function shortUrl(url: string): string {
   try {
      const u = new URL(url);
      const host = hostOf(url, u);
      const path = u.pathname === "/" ? "" : u.pathname;
      return decode(`${host}${path}${u.search}`);
   } catch {
      return url.replace(/^[a-z]+:\/\//i, "").replace(/#.*$/, "");
   }
}
