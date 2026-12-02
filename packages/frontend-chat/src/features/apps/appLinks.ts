import { type AppInfo, openExternalUrl } from "@harness/api";
import { useEffect, useRef } from "react";

const LOCAL = new Set(["localhost", "127.0.0.1"]);

/**
 * The id of the running App whose proxy `href` points at (`http://localhost:<proxy port>`, also on
 * `127.0.0.1`); null for any other link.
 */
export function appOfHref(href: string, infos: Iterable<AppInfo>): string | null {
   let u: URL;
   try {
      u = new URL(href);
   } catch {
      return null;
   }
   if (u.protocol !== "http:" || !LOCAL.has(u.hostname) || !u.port) return null;
   for (const a of infos) {
      if (a.state.type !== "running" || !a.url) continue;
      try {
         const p = new URL(a.url);
         if (p.protocol === "http:" && LOCAL.has(p.hostname) && p.port === u.port) return a.id;
      } catch {}
   }
   return null;
}

/**
 * A click on a link to a running App's proxy opens its App panel, not the page in this window (the
 * adapter lets App proxy URLs load in the webview, so a plain link would replace the chat). A
 * modifier or middle click opens it in the browser. Other links are not touched.
 */
export function useAppLinks(infos: ReadonlyMap<string, AppInfo>, openApp: (id: string) => void) {
   const ref = useRef({ infos, openApp });
   ref.current = { infos, openApp };
   useEffect(() => {
      const onClick = (e: MouseEvent) => {
         if (e.defaultPrevented || (e.button !== 0 && e.button !== 1)) return;
         const a = (e.target as Element | null)?.closest?.("a[href]");
         if (!(a instanceof HTMLAnchorElement)) return;
         const { infos, openApp } = ref.current;
         const id = appOfHref(a.href, infos.values());
         if (!id) return;
         e.preventDefault();
         e.stopPropagation();
         if (e.button === 1 || e.metaKey || e.ctrlKey || e.shiftKey) openExternalUrl(a.href);
         else openApp(id);
      };
      // Capture: before the link's own handlers (a Markdown link would open the browser).
      document.addEventListener("click", onClick, true);
      document.addEventListener("auxclick", onClick, true);
      return () => {
         document.removeEventListener("click", onClick, true);
         document.removeEventListener("auxclick", onClick, true);
      };
   }, []);
}
