import type { FrontendAnswer, FrontendRequest } from "@harness/api";
import { dataUrl, type Shoot } from "@harness/frontend-kit/artifacts";
import type { CanvasDoc } from "../doc/schema";
import type { CanvasStore } from "../store";
import {
   CANVAS_EDIT,
   CANVAS_GET,
   CANVAS_VIEW,
   editSchema,
   type GetInput,
   getSchema,
   type ViewInput,
   viewSchema,
} from "../tools";
import { boundsOf, touches, VIEW_MAX_EDGE, viewArea, viewZoom } from "./area";
import { EditError, editAnswer, planEdit } from "./edit";
import { canvasGet } from "./get";
import { StaticBoard } from "./StaticBoard";

/** The note files on the board. */
const notePaths = (doc: CanvasDoc) =>
   doc.elements.flatMap((e) => (e.type === "note" ? [e.path] : []));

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

/**
 * Answers one canvas tool call through the Session's store, with or without the View on screen.
 * `canvas_edit` applies as one change with the calling Thread as origin and its Turn as `turn` (the
 * Turn's undo step and receipt), and is written before the answer. `canvas_view` draws the area off screen with `shoot`.
 */
export async function answerCanvas(
   store: CanvasStore,
   request: Pick<FrontendRequest, "tool" | "input" | "thread_id" | "turn_id">,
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
         // Notes are read first: their absolute path, and their text for `query`.
         await store.notes.load(notePaths(doc));
         return reply(
            canvasGet(doc, input, undefined, (p) => store.absPath(p), {
               abs: (p) => store.notes.get(p).abs,
               text: (p) => store.notes.text(p),
            }),
         );
      }
      case CANVAS_EDIT: {
         const ops = (request.input as { ops?: unknown } | null)?.ops;
         if (!Array.isArray(ops) || !ops.length)
            throw new EditError(
               "invalid input for canvas_edit: ops must be a list of at least one op",
            );
         const plan = planEdit(doc, { ops }, request.thread_id);
         checked(editSchema, request.input, request.tool);
         // New notes' files first: when one cannot be made, the board does not change.
         for (const n of plan.notes) await store.notes.create(n.markdown, n.path);
         store.apply(plan.ops, { origin: request.thread_id, turn: request.turn_id });
         await store.flush();
         return reply(editAnswer(plan, (p) => store.notes.get(p).abs));
      }
      case CANVAS_VIEW: {
         const input = checked<ViewInput>(viewSchema, request.input, request.tool);
         const area = viewArea(doc, input);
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
         const images = new Map<string, string>();
         // And the notes' text.
         const notePathsIn = doc.elements.flatMap((e) =>
            e.type === "note" && touches(boundsOf(doc, e), area) ? [e.path] : [],
         );
         await store.notes.load(notePathsIn);
         const notes = new Map(notePathsIn.map((p) => [p, store.notes.text(p)]));
         await Promise.all(
            [...paths].map((p) =>
               store.image(p).then(
                  (url) => void images.set(p, url),
                  () => {},
               ),
            ),
         );
         let maxEdge = VIEW_MAX_EDGE;
         const draw = () =>
            shoot(<StaticBoard doc={doc} area={area} zoom={zoom} images={images} notes={notes} />, {
               width: Math.ceil(area.w * zoom) + STAGE_PAD * 2,
               maxEdge,
            });
         let shot = await draw();
         while (shot.png.size > MAX_BYTES && maxEdge > 400) {
            maxEdge = Math.round(maxEdge * 0.7);
            shot = await draw();
         }
         const data = (await dataUrl(shot.png)).replace(/^data:[^,]*,/, "");
         const where = `x ${Math.round(area.x)}, y ${Math.round(area.y)}, w ${Math.round(area.w)}, h ${Math.round(area.h)}`;
         return {
            text: `The board at ${where} (canvas px).`,
            image: { mime: "image/png", data },
            error: null,
         };
      }
   }
   throw new Error(`The canvas does not answer ${request.tool}.`);
}
