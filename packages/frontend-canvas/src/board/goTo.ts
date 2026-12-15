import type { ReactFlowInstance } from "@xyflow/react";
import { foldedInto } from "../doc/frames";
import type { Box } from "../doc/geometry";
import { isMarker, pinSpace, shownBox } from "../doc/pin";
import type { Board } from "./board";
import { cameraFor } from "./camera";

/** Room (screen px) around the element a jump zooms to. */
const GO_PAD = 120;

/**
 * What a jump needs of the board's view: its camera, and the part of the board the Master Chat
 * leaves free (screen px, `freeArea`).
 */
export type GoView = {
   rf: Pick<ReactFlowInstance, "setViewport" | "getViewport">;
   free: Box;
};

/**
 * Shows element `id` (the Finder's and the comments panel's row click): in its subcanvas (opened, or
 * already open), else on the board, panned and zoomed to in `free`.
 * An element gets selected; a marker (pin, comment) does not: the caller opens its card.
 */
export function goTo(board: Board, id: string, { rf, free }: GoView) {
   const el = board.find(id);
   if (!el) return;
   const doc = board.doc();
   // A member of a subcanvas: shown in it.
   const card = isMarker(el) ? undefined : foldedInto(doc, el);
   if (card) {
      if (board.ui.get().openFrame === card.id) board.reveal([el.id]);
      else board.openFrame(card.id, [el.id]);
      return board.select([el.id]);
   }
   // A marker in a subcanvas: shown in it, next to what it is on.
   const space = isMarker(el) ? pinSpace(doc, el) : null;
   if (isMarker(el) && space) {
      const focus = "element" in el.anchor ? [el.anchor.element] : [];
      if (board.ui.get().openFrame === space) board.reveal(focus);
      else board.openFrame(space, focus);
      return board.select([]);
   }
   // On the board: an open subcanvas closes first.
   board.closeFrame();
   const cam = cameraFor([shownBox(doc, el, board.sizes)], free, {
      pad: GO_PAD,
      maxZoom: Math.max(1, rf.getViewport().zoom),
   });
   if (cam) void rf.setViewport(cam, { duration: 300 });
   board.select(isMarker(el) ? [] : [el.id]);
}
