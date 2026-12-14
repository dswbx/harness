import { baseName, codec, dateTimeFormat, type Stored, storedValue } from "@harness/api";
import { diffLabel } from "../doc/diff";
import { foldedInto } from "../doc/frames";
import { type Box, liveBox, type Sizes } from "../doc/geometry";
import { linkName } from "../doc/link";
import { anchorBox, pinBox } from "../doc/pin";
import type { CanvasDoc, CanvasElement } from "../doc/schema";

// The Finder: a floating panel that lists and searches the board's elements. A side chat is an element
// (its pin); the Main Thread is not on the board, so it is not listed. Pure parts here, for tests.

export type FinderFilter = "all" | "chats" | "elements";

export const FINDER_FILTERS: readonly { id: FinderFilter; label: string }[] = [
   { id: "all", label: "All" },
   { id: "chats", label: "Chats" },
   { id: "elements", label: "Elements" },
];

const TYPE_NAME: Record<CanvasElement["type"], string> = {
   rect: "Rectangle",
   ellipse: "Ellipse",
   text: "Text",
   arrow: "Arrow",
   note: "Note",
   html: "HTML",
   terminal: "Terminal",
   diff: "Diff",
   image: "Image",
   file: "File",
   link: "Link",
   brace: "Brace",
   icon: "Icon",
   frame: "Frame",
   task: "Task",
   pin: "Side chat",
   comment: "Comment",
};

const oneLine = (s: string) => s.replace(/\s+/g, " ").trim();

/** A note's Markdown by its path, when this window has read it. */
export type NoteText = (path: string) => string | undefined;

/**
 * The text a search looks at: labels, text boxes, arrow labels, a pin's title and a note's Markdown
 * (once read). Not file names or terminal output.
 */
function searchText(el: CanvasElement, noteText?: NoteText): string {
   switch (el.type) {
      case "rect":
      case "ellipse":
      case "brace":
      case "arrow":
         return el.label;
      case "icon":
         return `${el.name} ${el.label}`.trim();
      case "text":
         return el.text;
      case "frame":
         return el.name;
      case "pin":
         return el.title;
      case "note":
         return noteText?.(el.path) ?? "";
      case "link":
         return [el.url, el.preview?.title, el.preview?.siteName].filter(Boolean).join(" ");
      case "task":
         return el.taskId;
      default:
         return "";
   }
}

/** Whether `el` matches the search `query`: case-insensitive, an empty query matches all. */
export function finderMatches(el: CanvasElement, query: string, noteText?: NoteText): boolean {
   const q = query.trim().toLowerCase();
   return !q || searchText(el, noteText).toLowerCase().includes(q);
}

/** Comments have their own panel: the Finder does not list them. */
const inFilter = (el: CanvasElement, filter: FinderFilter) =>
   el.type !== "comment" && (filter === "all" || (filter === "chats") === (el.type === "pin"));

/**
 * The Finder's rows: the elements in `filter` that match `query`, newest first by `createdAt` (the same
 * time: the one on top of the board first).
 */
export function finderList(
   doc: CanvasDoc,
   filter: FinderFilter,
   query: string,
   noteText?: NoteText,
): CanvasElement[] {
   return doc.elements
      .map((el, z) => ({ el, z }))
      .filter(({ el }) => inFilter(el, filter) && finderMatches(el, query, noteText))
      .sort((a, b) => (b.el.createdAt ?? 0) - (a.el.createdAt ?? 0) || b.z - a.z)
      .map(({ el }) => el);
}

/** The ids of the elements a search matches (for the board's highlight); none for an empty query. */
export function finderHits(doc: CanvasDoc, query: string, noteText?: NoteText): string[] {
   if (!query.trim()) return [];
   return doc.elements
      .filter((el) => el.type !== "comment" && finderMatches(el, query, noteText))
      .map((el) => el.id);
}

/** A note's first line of text, without Markdown marks at its start (`# `, `- `, `> `). */
const firstLine = (md: string) =>
   md
      .split("\n")
      .map((l) => l.replace(/^\s*(#{1,6}\s+|[-*+]\s+(\[[ xX]\]\s+)?|>\s*|\d+[.)]\s+)/, "").trim())
      .find(Boolean) ?? "";

/** A row's title: the element's text on one line, else its name or type. */
export function finderTitle(el: CanvasElement, noteText?: NoteText): string {
   let text: string;
   switch (el.type) {
      case "note":
         text = firstLine(noteText?.(el.path) ?? "") || baseName(el.path);
         break;
      case "image":
      case "html":
         text = baseName(el.path);
         break;
      case "file":
         text = el.name || baseName(el.path);
         break;
      case "terminal":
         text = `Terminal ${el.terminalId}`;
         break;
      case "diff":
         text = diffLabel(el);
         break;
      case "link":
         text = linkName(el);
         break;
      case "task":
         text = `Task ${el.taskId}`;
         break;
      default:
         text = searchText(el);
   }
   return oneLine(text) || (TYPE_NAME[el.type] ?? el.type);
}

/** Where a row's element is on the board now: a pin shows what it is pinned to (or itself). */
export function finderBox(doc: CanvasDoc, el: CanvasElement, sizes?: Sizes): Box {
   // A member hidden in a collapsed frame: its card.
   if (el.type !== "pin") return liveBox(foldedInto(doc, el) ?? el, sizes);
   return anchorBox(doc, el.anchor, sizes) ?? pinBox(doc, el, sizes);
}

const MIN = 60_000;
const HOUR = 60 * MIN;
const DAY = 24 * HOUR;

/** A short age: "now", "5m", "3h", "4d"; after 4 weeks a date ("12 Oct", year added when not this year). */
export function shortAge(ts: number, now: number, locale?: string): string {
   const diff = Math.max(0, now - ts);
   if (diff < MIN) return "now";
   if (diff < HOUR) return `${Math.floor(diff / MIN)}m`;
   if (diff < DAY) return `${Math.floor(diff / HOUR)}h`;
   if (diff < 28 * DAY) return `${Math.floor(diff / DAY)}d`;
   const d = new Date(ts);
   return dateTimeFormat(locale, {
      day: "numeric",
      month: "short",
      ...(d.getFullYear() !== new Date(now).getFullYear() && { year: "numeric" }),
   }).format(d);
}

/** The Finder's state kept per Session: open or not, and the filter. */
export type FinderPrefs = { open: boolean; filter: FinderFilter };

export const DEFAULT_FINDER: FinderPrefs = { open: false, filter: "all" };

const FILTER_IDS = new Set<string>(FINDER_FILTERS.map((f) => f.id));

const isPrefs = (v: unknown): v is FinderPrefs => {
   const p = v as Partial<FinderPrefs> | null;
   return (
      typeof p === "object" &&
      p !== null &&
      typeof p.open === "boolean" &&
      typeof p.filter === "string" &&
      FILTER_IDS.has(p.filter)
   );
};

/** The stored text to the Finder's state: missing or bad data (an older build's) reads as the default. */
export const parseFinderPrefs = codec.json(isPrefs, DEFAULT_FINDER);

const stores = new Map<string, Stored<FinderPrefs>>();

/** The Session's Finder state (per window). Bad or missing data reads as the default. */
export function finderStore(sessionId: string): Stored<FinderPrefs> {
   let s = stores.get(sessionId);
   if (!s) {
      s = storedValue<FinderPrefs>({
         key: `harness.canvas.finder.${sessionId}`,
         scope: { session: sessionId },
         parse: parseFinderPrefs,
         sync: false,
      });
      stores.set(sessionId, s);
   }
   return s;
}
