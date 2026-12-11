import {
   type AddedFile,
   errText,
   type FrontendAnswer,
   type FrontendRequest,
   type TaskSummary,
} from "@harness/api";
import { dataUrl, type Shoot } from "@harness/frontend-kit/artifacts";
import { type CanvasDoc, LINK_ICON_FAVICON, LINK_ICON_NONE } from "../doc/schema";
import { iconNameSet, loadIconLib } from "../elements/iconLib";
import type { CanvasStore } from "../store";
import {
   type Area,
   CANVAS_EDIT,
   CANVAS_GET,
   CANVAS_VIEW,
   editSchema,
   type GetInput,
   getSchema,
   type ViewInput,
   viewSchema,
} from "../tools";
import { boundsOf, subcanvasOf, touches, VIEW_MAX_EDGE, viewArea, viewZoom } from "./area";
import { EditError, editAnswer, planEdit, sourceOps } from "./edit";
import { canvasGet } from "./get";
import { StaticBoard } from "./StaticBoard";

/** The files of the board's notes and html elements (in `area` when given). */
const panelPaths = (doc: CanvasDoc, area?: Area) =>
   doc.elements.flatMap((e) =>
      (e.type === "note" || e.type === "html") && (!area || touches(boundsOf(doc, e), area))
         ? [e.path]
         : [],
   );

/** An image over 5 MB is refused: drawn smaller until it fits under this. */
const MAX_BYTES = 3_500_000;
/** The capture stage's padding (`p-4`), on each side. */
const STAGE_PAD = 16;

type Schema = {
   validate: (v: unknown) => {
      valid: boolean;
      errors: { instanceLocation: string; error: string }[];
   };
};

/** `input` checked against a tool's schema (the core checks too; this covers other callers). */
function checked<T>(schema: Schema, input: unknown, tool: string): T {
   const r = schema.validate(input ?? {});
   if (r.valid) return (input ?? {}) as T;
   const e = r.errors[0];
   throw new EditError(
      `invalid input for ${tool}: ${e?.instanceLocation || "/"}: ${e?.error ?? "invalid"}`,
   );
}

const reply = (text: string): FrontendAnswer => ({ text, image: null, error: null });

/** Whether an op creates a task card. */
const makesTask = (o: unknown) => {
   const op = o as { op?: unknown; type?: unknown } | null;
   return op?.op === "create" && op.type === "task";
};

/**
 * The task list for task cards (ADR 0041), read once per request when the board has a task card;
 * null when there is none or the list cannot be read (cards then show their `taskId` only).
 */
async function taskList(store: CanvasStore, doc: CanvasDoc): Promise<TaskSummary[] | null> {
   if (!doc.elements.some((e) => e.type === "task")) return null;
   try {
      return await store.api.listTasks();
   } catch (e) {
      console.warn("canvas: task list not read:", errText(e));
      return null;
   }
}

/** Whether an op may name an icon (`create`'s `name`, not a frame's; `update`'s `set.name`; a link's Lucide `icon`). */
const namesIcon = (o: unknown) => {
   const op = o as {
      type?: unknown;
      name?: unknown;
      icon?: unknown;
      set?: { name?: unknown; icon?: unknown };
   } | null;
   const lucide = (v: unknown) =>
      typeof v === "string" && v !== LINK_ICON_FAVICON && v !== LINK_ICON_NONE;
   return (
      (typeof op?.name === "string" && op.type !== "frame") ||
      typeof op?.set?.name === "string" ||
      lucide(op?.icon) ||
      lucide(op?.set?.icon)
   );
};

/**
 * Time a `canvas_edit` keeps before its request expires: it is applied only when at least this much
 * is left, so the change and its answer reach the core while it still waits.
 */
const EDIT_EXPIRY_MARGIN_MS = 5000;

/**
 * Answers one canvas tool call through the Session's store, with or without the View on screen.
 * `canvas_edit` applies as one change with the calling Thread as origin and its Turn as `turn` (the
 * Turn's undo step and receipt), and is written before the answer; not once the request is about to
 * expire (`expires_at_ms`), since the Agent is then told no window answered and may make it again.
 * `canvas_view` draws the area off screen with `shoot`.
 */
export async function answerCanvas(
   store: CanvasStore,
   request: Pick<FrontendRequest, "tool" | "input" | "thread_id" | "turn_id" | "expires_at_ms">,
   shoot: Shoot,
): Promise<FrontendAnswer> {
   await store.load();
   const snap = store.getSnapshot();
   if (snap.status !== "ready")
      throw new Error(
         `The board file cannot be used (${snap.status}): ${snap.error ?? "unknown error"}. The user must fix it in the app first.`,
      );
   const doc = snap.doc;
   switch (request.tool) {
      case CANVAS_GET: {
         const input = checked<GetInput>(getSchema, request.input, request.tool);
         // Notes and html files are read first: their absolute path, and their text for `query` and `content`.
         await store.notes.load(panelPaths(doc));
         const tasks = await taskList(store, doc);
         return reply(
            canvasGet(
               doc,
               input,
               undefined,
               (p) => store.absPath(p),
               {
                  abs: (p) => store.notes.get(p).abs,
                  text: (p) => store.notes.text(p),
                  errors: store.frameErrorsOf,
               },
               tasks,
               store.api.sessionId,
               store.issueOf,
            ),
         );
      }
      case CANVAS_EDIT: {
         const ops = (request.input as { ops?: unknown } | null)?.ops;
         if (!Array.isArray(ops) || !ops.length)
            throw new EditError(
               "invalid input for canvas_edit: ops must be a list of at least one op",
            );
         // Checked before any file is copied: invalid input copies nothing.
         const input = checked<{ in?: string }>(editSchema, request.input, request.tool);
         // Icon names are checked against Lucide's list, loaded only when an op names an icon.
         const names = ops.some(namesIcon) ? await iconNameSet() : undefined;
         // Task cards must show an existing Task: the list is read once, when an op makes one.
         let tasks: Set<string> | undefined;
         if (ops.some(makesTask)) {
            try {
               tasks = new Set((await store.api.listTasks()).map((t) => t.id));
            } catch (e) {
               throw new EditError(
                  `canvas_edit: the task list could not be read: ${errText(e)}. Nothing was changed.`,
               );
            }
         }
         // Files named by path are copied first (the core checks they are in the Workspace or the
         // Session Directory), but only once everything else in the call checks out.
         const sources = sourceOps(ops);
         let added = new Map<number, AddedFile>();
         if (sources.length) {
            planEdit(doc, { ops, in: input.in }, request.thread_id, undefined, names, "dry", tasks);
            let copies: AddedFile[];
            try {
               copies = await store.addSources(sources.map((s) => s.source));
            } catch (e) {
               throw new EditError(`canvas_edit: ${errText(e)}. Nothing was changed.`);
            }
            added = new Map(sources.map((s, k) => [s.index, copies[k]!]));
         }
         // The board may have changed during the awaits above (the user's edits): plan on the
         // current one. Files copied before a failure here stay in the Session's files folder (the
         // API has no delete; they are small, named uniquely, and never shown).
         const plan = planEdit(
            store.getSnapshot().doc,
            { ops, in: input.in },
            request.thread_id,
            undefined,
            names,
            added,
            tasks,
            store.isIssueUrl,
         );
         const expires = request.expires_at_ms;
         if (expires != null && Date.now() > expires - EDIT_EXPIRY_MARGIN_MS)
            throw new EditError(
               "canvas_edit: the request expired before the board could change. Nothing was changed.",
            );
         // New files first: when one cannot be made, the board does not change.
         for (const f of plan.files) await store.notes.create(f.content, f.path);
         for (const f of plan.writes) await store.notes.replace(f.path, f.content);
         store.apply(plan.ops, { origin: request.thread_id, turn: request.turn_id });
         await store.flush();
         // Links read their page like a pasted one, with the board on screen or not.
         for (const o of plan.ops)
            if (o.op === "create" && o.element.type === "link")
               void store.readLinkPreview(o.element.id);
         return reply(editAnswer(plan, (p) => store.notes.get(p).abs));
      }
      case CANVAS_VIEW: {
         const input = checked<ViewInput>(viewSchema, request.input, request.tool);
         // In a subcanvas: its members only, in its local coordinates.
         const sub = input.in === undefined ? null : subcanvasOf(snap.doc, input.in);
         const doc = sub?.doc ?? snap.doc;
         const area = viewArea(doc, input, sub?.frame.id);
         const zoom = viewZoom(area);
         // Images in the area, read first: the picture is taken off screen, at once.
         const paths = new Set(
            doc.elements.flatMap((e) =>
               !touches(boundsOf(doc, e), area)
                  ? []
                  : e.type === "image"
                    ? [e.path]
                    : e.type === "link" && e.display === "card" && e.preview?.imagePath
                      ? [e.preview.imagePath]
                      : [],
            ),
         );
         // A link chip's Lucide icon is drawn from the lazy icon library: load it first.
         if (
            doc.elements.some(
               (e) =>
                  e.type === "link" &&
                  e.icon &&
                  e.icon !== LINK_ICON_FAVICON &&
                  e.icon !== LINK_ICON_NONE &&
                  touches(boundsOf(doc, e), area),
            )
         )
            await loadIconLib().catch(() => {});
         const images = new Map<string, string>();
         // And the text of notes and html elements.
         const textPaths = panelPaths(doc, area);
         await store.notes.load(textPaths);
         const notes = new Map(textPaths.map((p) => [p, store.notes.text(p)]));
         await Promise.all(
            [...paths].map((p) =>
               store.image(p).then(
                  (url) => void images.set(p, url),
                  () => {},
               ),
            ),
         );
         let maxEdge = VIEW_MAX_EDGE;
         const state = store.sessionState();
         const tasks = await taskList(store, doc);
         const draw = () =>
            shoot(
               (report) => (
                  <StaticBoard
                     doc={doc}
                     area={area}
                     zoom={zoom}
                     images={images}
                     notes={notes}
                     state={state}
                     tasks={tasks}
                     sessionId={store.api.sessionId}
                     report={report}
                  />
               ),
               { width: Math.ceil(area.w * zoom) + STAGE_PAD * 2, maxEdge },
            );
         let shot = await draw();
         while (shot.png.size > MAX_BYTES && maxEdge > 400) {
            maxEdge = Math.round(maxEdge * 0.7);
            shot = await draw();
         }
         const data = (await dataUrl(shot.png)).replace(/^data:[^,]*,/, "");
         const where = `x ${Math.round(area.x)}, y ${Math.round(area.y)}, w ${Math.round(area.w)}, h ${Math.round(area.h)}`;
         const errors = [...new Set(shot.errors)];
         const place = sub
            ? `Subcanvas ${sub.frame.id} ("${sub.frame.name}") at ${where} (its local canvas px: 0, 0 is the frame's top-left corner).`
            : `The board at ${where} (canvas px).`;
         return {
            text: `${place}${errors.length ? ` Script errors in html elements: ${errors.join("; ")}` : ""}`,
            image: { mime: "image/png", data },
            error: null,
         };
      }
   }
   throw new Error(`The canvas does not answer ${request.tool}.`);
}
