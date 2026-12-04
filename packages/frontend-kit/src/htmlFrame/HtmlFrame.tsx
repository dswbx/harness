import { errText, htmlFrameUrl, openExternalUrl, type StatePatchOp } from "@harness/api";
import {
   createContext,
   useCallback,
   useContext,
   useEffect,
   useMemo,
   useRef,
   useState,
} from "react";
import { hashText } from "../lib/hash";
import { lru } from "../lib/lru";
import { InExpanded } from "../markdown/Expandable";
import {
   buildSrcdoc,
   currentScheme,
   currentTheme,
   type FrameMessage,
   onceEach,
} from "./htmlBridge";

const MAX_HEIGHT = 2000;
/** Set in Tauri: the frame loads this and asks for its document. Otherwise the document goes in `srcdoc`. */
const FRAME_URL = htmlFrameUrl();
/** Last height by the HTML's hash (not the document itself): the chat's virtual list remounts rows; keep their height. */
const heights = lru<number>({ maxEntries: 2000, maxBytes: Number.POSITIVE_INFINITY });

export type HtmlFrameProps = {
   html: string;
   /** Maximum height; the frame otherwise fits its content. */
   height?: number;
   title?: string;
   state: unknown;
   patch: (ops: StatePatchOp[]) => Promise<void>;
   send: (text: string) => Promise<void>;
   /** Runs render_ui actions (RenderUi's runActions). */
   run: (actions: unknown) => Promise<void>;
   /** Tells the core about an error (script, invalid action or patch), so the Agent learns about it. */
   report?: (message: string) => void;
   /** Actions from the frame are not checked by the core: an error message when invalid, else null. */
   checkActions: (actions: unknown) => string | null;
   /** In a panel: chat-sized text uses the UI font size. */
   inPanel?: boolean;
   /**
    * See-through: the frame's page has no background, and the frame gets the app's `color-scheme`
    * (when the two differ, browsers paint an opaque backdrop behind the page).
    */
   transparent?: boolean;
   /** More CSS variables for the frame (e.g. `--cv-blue`), read from the element around the frame. */
   vars?: readonly string[];
   /** Each new content height the frame reports, in px (before the maximum height). */
   onHeight?: (px: number) => void;
   /** Escape was pressed in the frame. */
   onEscape?: () => void;
};

/**
 * Set by a panel whose whole body is one Html node: the frame fills the panel (a positioned
 * parent) and its document scrolls itself, so the HTML sees the panel's real size.
 */
export const FillFrame = createContext(false);

/** Frames inside a read-only preview: a frame's "open" (a link) does nothing, so no page opens by itself. */
export const NoOpenFrame = createContext(false);

const isOps = (x: unknown): x is StatePatchOp[] =>
   Array.isArray(x) &&
   x.every(
      (o) =>
         o &&
         typeof o === "object" &&
         ["add", "replace", "remove", "test"].includes((o as StatePatchOp).op) &&
         typeof (o as StatePatchOp).path === "string",
   );

/**
 * Agent HTML in a sandboxed frame, connected to the Session State by a bridge (render_ui `Html`,
 * the canvas `html` element).
 */
export function HtmlFrame(p: HtmlFrameProps) {
   const frame = useRef<HTMLIFrameElement>(null);
   // The expanded view is for seeing all of it: no maximum height there.
   const expanded = useContext(InExpanded);
   const inPanel = !!p.inPanel;
   const fill = useContext(FillFrame);
   const noOpen = useContext(NoOpenFrame);
   const noOpenRef = useRef(noOpen);
   noOpenRef.current = noOpen;
   const latest = useRef(p);
   latest.current = p;
   const box = useRef<HTMLDivElement>(null);
   const theme = useCallback(
      () => currentTheme(inPanel, latest.current.vars, box.current ?? undefined),
      [inPanel],
   );
   const [scheme, setScheme] = useState(currentScheme);
   const htmlKey = useMemo(() => hashText(p.html), [p.html]);
   const keyRef = useRef(htmlKey);
   keyRef.current = htmlKey;
   const [auto, setAuto] = useState(() => heights.get(htmlKey) ?? 120);
   const [error, setShown] = useState<string | null>(null);
   // Per document: new HTML may fix the errors, so it reports again.
   // biome-ignore lint/correctness/useExhaustiveDependencies: one reporter per document
   const report = useMemo(() => onceEach((m: string) => latest.current.report?.(m)), [p.html]);
   const reportRef = useRef(report);
   reportRef.current = report;
   const setError = useCallback((m: string) => {
      setShown(m);
      reportRef.current(m);
   }, []);
   // A new document only for new HTML; state and theme then go in by message.
   const srcdoc = useMemo(
      () => buildSrcdoc(p.html, theme(), latest.current.state, !!p.transparent),
      [p.html, theme, p.transparent],
   );

   const doc = useRef(srcdoc);
   doc.current = srcdoc;
   // The document the frame has asked for: its first load event is only the loader's.
   const sent = useRef<string | null>(null);

   // A frame paints white until its document loads (its first, empty document has no dark color scheme).
   const [loaded, setLoaded] = useState<string | null>(null);

   const post = (m: unknown) => frame.current?.contentWindow?.postMessage(m, "*");

   // biome-ignore lint/correctness/useExhaustiveDependencies: post reads the ref
   useEffect(() => {
      const onMessage = (e: MessageEvent) => {
         if (!frame.current || e.source !== frame.current.contentWindow) return;
         const m = e.data as FrameMessage;
         const cur = latest.current;
         const fail = (x: unknown) => setError(errText(x));
         if (m?.type === "ready") {
            sent.current = doc.current;
            post({ type: "doc", html: doc.current });
         } else if (m?.type === "height" && typeof m.px === "number") {
            cur.onHeight?.(m.px);
            const px = Math.min(Math.max(m.px, 20), MAX_HEIGHT);
            heights.set(keyRef.current, px);
            setAuto(px);
         } else if (m?.type === "error") setError(String(m.message));
         else if (m?.type === "escape") cur.onEscape?.();
         else if (
            m?.type === "open" &&
            !noOpenRef.current &&
            typeof m.url === "string" &&
            /^(https?:|mailto:)/i.test(m.url)
         )
            openExternalUrl(m.url);
         else if (m?.type === "actions") {
            const bad = latest.current.checkActions(m.actions);
            if (bad) setError(bad);
            else cur.run(m.actions).catch(fail);
         } else if (m?.type === "patch") {
            if (isOps(m.ops)) cur.patch(m.ops).catch(fail);
            else setError("Invalid patch: an array of {op, path, value?}");
         } else if (m?.type === "send" && typeof m.text === "string" && m.text.trim())
            cur.send(m.text).catch(fail);
      };
      window.addEventListener("message", onMessage);
      return () => window.removeEventListener("message", onMessage);
   }, [setError]);

   // biome-ignore lint/correctness/useExhaustiveDependencies: post reads the ref
   useEffect(() => post({ type: "state", state: p.state }), [p.state]);

   // Theme changes (light/dark, presets) reach the frame without a reload.
   // biome-ignore lint/correctness/useExhaustiveDependencies: post reads the ref
   useEffect(() => {
      const o = new MutationObserver(() => {
         post({ type: "theme", css: theme() });
         setScheme(currentScheme());
      });
      o.observe(document.documentElement, {
         attributes: true,
         attributeFilter: ["class", "style"],
      });
      return () => o.disconnect();
   }, []);

   return (
      <div ref={box} className={fill ? "absolute inset-0" : "min-w-0"}>
         <iframe
            // New HTML, new frame: once the loader has written the document, nothing there takes another.
            key={srcdoc}
            ref={frame}
            title={p.title ?? "HTML"}
            sandbox="allow-scripts"
            {...(FRAME_URL ? { src: FRAME_URL } : { srcDoc: srcdoc })}
            onLoad={() => {
               if (FRAME_URL && sent.current !== srcdoc) return;
               setLoaded(srcdoc);
               post({ type: "state", state: latest.current.state });
               // Variables of the element around the frame (`vars`): it was not mounted for the first document.
               if (latest.current.vars?.length) post({ type: "theme", css: theme() });
            }}
            className="block w-full border-0"
            style={{
               height: fill ? "100%" : p.height && !expanded ? Math.min(auto, p.height) : auto,
               visibility: loaded === srcdoc ? undefined : "hidden",
               ...(p.transparent ? { colorScheme: scheme } : {}),
            }}
         />
         {error && (
            <p
               className={
                  fill
                     ? "absolute inset-x-0 bottom-0 border-t bg-background px-3 py-1.5 text-ui-sm text-destructive"
                     : "mt-1 text-ui-sm text-destructive"
               }
            >
               {error}
            </p>
         )}
      </div>
   );
}
