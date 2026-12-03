import { useEffect, useRef } from "react";

/** The page a web surface shows, as the Harness bridge script reports it (ADR 0035). */
export type WebLocation = { href: string; title: string };

/**
 * What the frame may do: run scripts, keep its own origin (cookies, storage, HMR), submit forms,
 * open popups, modals and downloads. No top navigation: it cannot replace the app's page.
 */
export const WEB_SANDBOX =
   "allow-scripts allow-same-origin allow-forms allow-popups allow-modals allow-downloads";

/** The origin of `url` (resolved against this page); null when it is not a URL. */
export function originOf(url: string): string | null {
   try {
      return new URL(url, globalThis.location?.href).origin;
   } catch {
      return null;
   }
}

/**
 * A bridge message from the frame (`{ harness: "app", type: "location", href, title }`), or null.
 * Only from the frame's own window and the origin of `url`: any other page's message is ignored.
 */
export function bridgeLocation(
   e: Pick<MessageEvent, "data" | "origin" | "source">,
   frame: Window | null,
   url: string,
): WebLocation | null {
   if (!frame || e.source !== frame || e.origin !== originOf(url)) return null;
   const d = e.data as { harness?: unknown; type?: unknown; href?: unknown; title?: unknown };
   if (d?.harness !== "app" || d.type !== "location" || typeof d.href !== "string") return null;
   return { href: d.href, title: typeof d.title === "string" ? d.title : "" };
}

/**
 * A web page in a sandboxed frame that fills its parent: the App panel's body, and later a Web panel
 * (a browser panel). `reloadKey`: a new value loads `url` again. `onLocation`: the page the frame
 * shows, from the bridge script.
 */
export function WebSurface({
   url,
   title,
   reloadKey,
   onLocation,
}: {
   url: string;
   title: string;
   reloadKey?: number;
   onLocation?: (l: WebLocation) => void;
}) {
   const frame = useRef<HTMLIFrameElement>(null);
   const onLoc = useRef(onLocation);
   onLoc.current = onLocation;
   useEffect(() => {
      const on = (e: MessageEvent) => {
         const l = bridgeLocation(e, frame.current?.contentWindow ?? null, url);
         if (l) onLoc.current?.(l);
      };
      window.addEventListener("message", on);
      return () => window.removeEventListener("message", on);
   }, [url]);
   return (
      <iframe
         key={reloadKey}
         ref={frame}
         src={url}
         title={title}
         sandbox={WEB_SANDBOX}
         className="absolute inset-0 size-full border-0 bg-white"
      />
   );
}
