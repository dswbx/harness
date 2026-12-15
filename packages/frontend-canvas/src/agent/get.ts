import {
   blockedBy,
   type IssueEntry,
   inSession,
   isLinearUrl,
   isOpen,
   issueKeyOfUrl,
   type TaskSummary,
} from "@harness/api";
import { depEdges } from "../board/deps";
import { linearEdges } from "../board/linearLinks";
import { isDetached } from "../doc/comment";
import { foldedMembers, frameIdOf, frameOf, isContent, isFrame } from "../doc/frames";
import { isMarker, pinBox } from "../doc/pin";
import { runsOf, textFieldOf } from "../doc/runs";
import {
   type ArrowElement,
   type CanvasDoc,
   type CanvasElement,
   collapsedSize,
   drawnSize,
   isArrow,
   isBound,
   isUnknownElement,
} from "../doc/schema";
import type { GetInput } from "../tools";
import { BOARD_FOLD, boundsOf, inSubcanvasHint, subcanvasOf, touches, union } from "./area";

/** The longest `canvas_get` answer, in characters: more elements are left out. */
export const GET_MAX_CHARS = 40_000;
/** The longest `content` of one note or html element, in characters (`content: true`). */
export const CONTENT_MAX_CHARS = 12_000;

/** The text an element can be found by (a comment: its messages). */
const textOf = (e: CanvasElement) =>
   e.type === "comment"
      ? e.messages.map((m) => m.text).join("\n")
      : ["label", "text", "title", "name"]
           .map((k) => (e as Record<string, unknown>)[k])
           .filter((v): v is string => typeof v === "string")
           .join("\n");

/**
 * What `canvas_get` knows of note and html files: absolute path and text, once read, and the script
 * errors of html elements' frames by element id.
 */
export type NoteLookup = {
   abs: (path: string) => string | null;
   text: (path: string) => string | undefined;
   errors?: (id: string) => readonly string[] | undefined;
};

const NO_NOTES: NoteLookup = { abs: () => null, text: () => undefined };

/**
 * What `canvas_get` says of frames: a frame's member count (its direct members that are no frame)
 * and, when collapsed (a subcanvas), its card's size; an element's `frameId` (a frame's too: frames
 * nest) only when it names a frame it is in (else it is read as absent: no frame, a cycle, or the
 * subcanvas read with `in`).
 */
function frameFields(
   doc: CanvasDoc,
   e: CanvasElement,
   members: ReadonlyMap<string, number>,
): { drop: boolean; extra: Record<string, unknown> } {
   const drop = frameIdOf(e) !== undefined && !frameOf(doc, e);
   if (!isFrame(e)) return { drop, extra: {} };
   return {
      drop,
      extra: {
         members: members.get(e.id) ?? 0,
         ...(e.collapsed ? { subcanvas: true, card: collapsedSize(e) } : {}),
      },
   };
}

/** A file's text for `content`, cut at `CONTENT_MAX_CHARS` (`contentCut` then). */
function contentOf(text: string | undefined): Record<string, unknown> {
   if (text === undefined) return {};
   if (text.length <= CONTENT_MAX_CHARS) return { content: text };
   return { content: text.slice(0, CONTENT_MAX_CHARS), contentCut: true };
}

/**
 * What a task card shows of its Task (ADR 0041): `title`, `status` and `waitsOn` (the open Tasks it
 * waits on, `blocks` only), `external: true` when the Task is not part of this Session; `deleted` when the Task is gone. Nothing without the task list.
 */
function taskFields(
   e: CanvasElement,
   tasks: readonly TaskSummary[] | null,
   byId: ReadonlyMap<string, TaskSummary> | null,
   sessionId: string | null,
): Record<string, unknown> {
   if (e.type !== "task" || !tasks || !byId) return {};
   const t = byId.get(e.taskId);
   if (!t) return { deleted: "The Task is deleted: this card shows nothing." };
   const waitsOn = isOpen(t.status)
      ? blockedBy(tasks, t.id)
           .filter((b) => isOpen(b.status))
           .map((b) => b.id)
      : [];
   // `external`: the Task is not part of this board's Session (its card is dashed).
   return {
      title: t.title,
      status: t.status,
      waitsOn,
      ...(sessionId && !inSession(t, sessionId) ? { external: true } : {}),
   };
}

/**
 * A Linear link's `linear: { key, title, state }`, from the issue cache (`issues`, no network):
 * `key` alone while the issue is not known (not loaded, no access, Linear not connected).
 */
function linearFields(
   e: CanvasElement,
   issues: ((key: string) => IssueEntry | undefined) | undefined,
): Record<string, unknown> {
   if (e.type !== "link" || !isLinearUrl(e.url)) return {};
   const key = issueKeyOfUrl(e.url)!;
   const entry = issues?.(key);
   if (entry?.status !== "found") return { linear: { key } };
   return { linear: { key, title: entry.issue.title, state: entry.issue.state.name } };
}

/**
 * Answers `canvas_get`: the matching elements as JSON, in z-order (bottom first), cut at `maxChars`.
 * `absPath` turns an image's or file's `path` (relative to `frontend/`) into the file's absolute path,
 * given as `absPath` so the Agent can read it. A note or html element gets the absolute path of its
 * file from `notes`; `query` also searches the file's text (a task card's: its Task's title and id), and `content: true` gives it (cut when
 * long). An html element whose frame reported script errors gets `errors`. A frame gets `members`
 * and, collapsed, `subcanvas` and `card` (`frameFields`). With `tasks` (the task list), a task card
 * gets its Task's title, status and open blockers, and the answer gets `deps`: the Dependency Lines
 * between the returned cards (card ids). The members of subcanvases are left out, as on the board (an
 * id of one is `missing`, its subcanvas in `inSubcanvas`); `input.in` reads one subcanvas instead, in
 * its local coordinates (`subcanvasDoc`). Throws when `in` names no subcanvas. A link to a Linear
 * issue gets `linear` (`linearFields`), read from `issues`, and the answer gets `linearLinks`: the
 * relation lines between the returned links (element ids).
 */
export function canvasGet(
   board: CanvasDoc,
   input: GetInput,
   maxChars = GET_MAX_CHARS,
   absPath: (path: string) => string | null = () => null,
   notes: NoteLookup = NO_NOTES,
   tasks: readonly TaskSummary[] | null = null,
   sessionId: string | null = null,
   issues?: (key: string) => IssueEntry | undefined,
): string {
   const sub = input.in === undefined ? null : subcanvasOf(board, input.in);
   const doc = sub?.doc ?? board;
   const byId = tasks ? new Map(tasks.map((t) => [t.id, t])) : null;
   // As on the board: members of subcanvases are not there (none are in a subcanvas's document: a
   // subcanvas holds frames, not subcanvases).
   const folded = foldedMembers(doc);
   const all = folded.size ? doc.elements.filter((e) => !folded.has(e.id)) : doc.elements;
   const bounds = (e: CanvasElement) => boundsOf(doc, e, undefined, BOARD_FOLD);
   let els = all;
   const missing: string[] = [];
   const hidden: Record<string, string> = {};
   if (input.ids) {
      const want = new Set(input.ids);
      els = els.filter((e) => want.has(e.id));
      missing.push(...input.ids.filter((id) => !els.some((e) => e.id === id)));
      for (const id of missing) {
         const f = folded.get(id);
         if (f) hidden[id] = f;
      }
   }
   const area = input.area;
   if (area) els = els.filter((e) => touches(bounds(e), area));
   if (input.query) {
      const q = input.query.toLowerCase();
      // A task card matches its Task's live title and its task id.
      const text = (e: CanvasElement) =>
         e.type === "note" || e.type === "html"
            ? (notes.text(e.path) ?? "")
            : e.type === "task"
              ? `${byId?.get(e.taskId)?.title ?? ""}\n${e.taskId}`
              : textOf(e);
      els = els.filter((e) => text(e).toLowerCase().includes(q));
   }

   const arrowsOf = new Map<string, Pick<ArrowElement, "id" | "from" | "to">[]>();
   for (const a of all.filter(isArrow))
      for (const end of [a.from, a.to])
         if (isBound(end)) {
            const list = arrowsOf.get(end.element) ?? [];
            if (!list.some((x) => x.id === a.id)) list.push({ id: a.id, from: a.from, to: a.to });
            arrowsOf.set(end.element, list);
         }

   const members = new Map<string, number>();
   for (const e of doc.elements) {
      const f = isContent(e) ? frameOf(doc, e) : null;
      if (f) members.set(f.id, (members.get(f.id) ?? 0) + 1);
   }

   const out: unknown[] = [];
   let chars = 0;
   for (const e of els) {
      const arrows = arrowsOf.get(e.id);
      // A pin on an element follows it: its box is where it is now. A task card: the size it is
      // drawn at (held to the card limits).
      const abs =
         e.type === "image" || e.type === "file"
            ? absPath(e.path)
            : e.type === "note" || e.type === "html"
              ? notes.abs(e.path)
              : null;
      const framed = frameFields(doc, e, members);
      const { frameId: _, ...unframed } = e;
      const framedOwn = framed.drop ? unframed : e;
      // Runs only while they match the text (ADR 0048): stale ones are left out.
      const { runs: _runs, ...noRuns } = framedOwn as Record<string, unknown>;
      const valid = runsOf(e);
      const own = (
         textFieldOf(e) ? (valid ? { ...noRuns, runs: valid } : noRuns) : framedOwn
      ) as typeof framedOwn;
      const el = isMarker(e)
         ? { ...own, ...pinBox(doc, e) }
         : e.type === "task"
           ? { ...own, ...drawnSize(e) }
           : abs !== null
             ? { ...own, absPath: abs }
             : own;
      const errors = e.type === "html" ? notes.errors?.(e.id) : undefined;
      const item = {
         ...el,
         ...(isUnknownElement(e)
            ? {
                 unknown: `Type "${e.type}" is unknown to this build (a newer version wrote it). It can be moved, resized and deleted, nothing else.`,
              }
            : {}),
         ...framed.extra,
         ...(arrows ? { arrows } : {}),
         ...(input.content && (e.type === "note" || e.type === "html")
            ? contentOf(notes.text(e.path))
            : {}),
         ...(errors?.length ? { errors } : {}),
         ...taskFields(e, tasks, byId, sessionId),
         // Detached: its element is gone; it stays at its last spot.
         ...(e.type === "comment" ? { detached: isDetached(doc, e) } : {}),
         ...linearFields(e, issues),
      };
      const len = JSON.stringify(item).length + 1;
      if (chars + len > maxChars) break;
      chars += len;
      out.push(item);
   }
   const result: Record<string, unknown> = {
      ...(sub ? { subcanvas: { id: sub.frame.id, name: sub.frame.name } } : {}),
      total: all.length,
      bounds: union(all.map(bounds)),
      matched: els.length,
   };
   if (out.length < els.length)
      result.cut = `Showing ${out.length} of ${els.length} elements: the answer is too long. Ask with ids, area or query for the others.`;
   if (missing.length) result.missing = missing;
   const inside = Object.entries(hidden);
   if (inside.length) {
      result.inSubcanvas = hidden;
      result.hint =
         inside.length === 1
            ? `${inSubcanvasHint(inside[0]![0], inside[0]![1])}.`
            : 'These ids are in subcanvases (collapsed frames), not on the board: read each with "in": its subcanvas (`inSubcanvas`).';
   }
   result.elements = out;
   if (out.some((e) => (e as { type: string }).type === "comment"))
      result.comments =
         "A comment is the user's: read its messages and resolved state; you cannot create, change, move or delete one.";
   // Dependency Lines between the returned cards: `to` waits on `from` (ADR 0041).
   if (byId) {
      const shown = new Set(out.map((e) => (e as { id: string }).id));
      const deps = depEdges(doc, byId)
         .filter((l) => shown.has(l.from) && shown.has(l.to))
         .map(({ from, to, kind }) => ({ from, to, kind }));
      if (deps.length) result.deps = deps;
   }
   // Linear relation lines between the returned links: parent -> sub-issue, blocker -> blocked (ADR 0045).
   if (issues) {
      const shown = new Set(out.map((e) => (e as { id: string }).id));
      const issueOf = (key: string) => {
         const e = issues(key);
         return e?.status === "found" ? e.issue : undefined;
      };
      const links = linearEdges(doc, issueOf)
         .filter((l) => shown.has(l.from) && shown.has(l.to))
         .map(({ from, to, kind }) => ({ from, to, kind }));
      if (links.length) result.linearLinks = links;
   }
   return JSON.stringify(result);
}
