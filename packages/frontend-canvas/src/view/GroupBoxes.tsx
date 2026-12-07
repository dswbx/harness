import { useReactFlow, useViewportStore, ViewportPortal } from "@xyflow/react";
import { memo, type PointerEvent as ReactPointerEvent, useCallback } from "react";
import { type Board, newGestureKey } from "../board/board";
import { useUi } from "../board/uiState";
import { useDocSelect } from "../board/useDocSelect";
import type { Box } from "../doc/geometry";
import { boundsOf, membersOf, resizeBox, scaleOps, selectedGroups } from "../doc/groups";
import type { CanvasDoc } from "../doc/schema";

/** The 8 resize handles of a Group box: where they sit (0..1) and which sides they move. */
const HANDLES = [
   { hx: -1, hy: -1, cursor: "nwse-resize" },
   { hx: 0, hy: -1, cursor: "ns-resize" },
   { hx: 1, hy: -1, cursor: "nesw-resize" },
   { hx: 1, hy: 0, cursor: "ew-resize" },
   { hx: 1, hy: 1, cursor: "nwse-resize" },
   { hx: 0, hy: 1, cursor: "ns-resize" },
   { hx: -1, hy: 1, cursor: "nesw-resize" },
   { hx: -1, hy: 0, cursor: "ew-resize" },
] as const;

const HANDLE = 9;

type GroupBox = { id: string; box: Box; whole: boolean };

const sameBoxes = (a: GroupBox[], b: GroupBox[]) =>
   a.length === b.length &&
   a.every((x, i) => {
      const y = b[i]!;
      return (
         x.id === y.id &&
         x.whole === y.whole &&
         x.box.x === y.box.x &&
         x.box.y === y.box.y &&
         x.box.w === y.box.w &&
         x.box.h === y.box.h
      );
   });

/**
 * A dashed box around each selected Group (drawn over the board in canvas space, not a node). When
 * the selection is exactly one Group, its box has resize handles that scale the members
 * proportionally (Shift keeps the ratio): one undo step per drag.
 */
export const GroupBoxes = memo(function GroupBoxes({ board }: { board: Board }) {
   const selection = useUi(board.ui, (s) => s.selection);
   const drill = useUi(board.ui, (s) => s.drill);
   const editing = useUi(board.ui, (s) => s.editing !== null);
   const zoom = useViewportStore((s) => s.transform[2]);
   const rf = useReactFlow();
   // The boxes only: a change elsewhere on the board does not render them.
   const boxes = useDocSelect(
      board,
      useCallback(
         (doc: CanvasDoc): GroupBox[] => {
            if (selection.length < 2) return [];
            const sel = new Set(selection);
            return selectedGroups(doc, selection, drill).flatMap((id) => {
               const members = membersOf(doc, id);
               const box = boundsOf(members);
               if (!box || members.length < 2 || !members.every((m) => sel.has(m.id))) return [];
               return [{ id, box, whole: members.length === selection.length }];
            });
         },
         [selection, drill],
      ),
      sameBoxes,
   );
   if (!boxes.length) return null;

   const startResize = (e: ReactPointerEvent, group: string, hx: -1 | 0 | 1, hy: -1 | 0 | 1) => {
      e.stopPropagation();
      e.preventDefault();
      const members = membersOf(board.doc(), group);
      const b0 = boundsOf(members);
      if (!b0) return;
      const key = newGestureKey("resize");
      const x0 = e.clientX;
      const y0 = e.clientY;
      board.ui.set({ gesture: key });
      const move = (ev: PointerEvent) => {
         if (ev.shiftKey !== board.ui.get().shift) board.ui.set({ shift: ev.shiftKey });
         const z = rf.getZoom();
         const to = resizeBox(
            b0,
            hx,
            hy,
            (ev.clientX - x0) / z,
            (ev.clientY - y0) / z,
            ev.shiftKey || board.ui.get().shift,
         );
         try {
            board.apply(scaleOps(members, b0, to), { undoKey: key });
         } catch {
            // A member went away mid-gesture (an Agent edit): end the gesture, keep what was done.
            up();
         }
      };
      function up() {
         window.removeEventListener("pointermove", move);
         window.removeEventListener("pointerup", up);
         window.removeEventListener("pointercancel", up);
         board.ui.set({ gesture: null });
      }
      window.addEventListener("pointermove", move);
      window.addEventListener("pointerup", up);
      window.addEventListener("pointercancel", up);
   };

   const size = HANDLE / zoom;
   return (
      <ViewportPortal>
         {boxes.map(({ id, box, whole }) => (
            <div
               key={id}
               data-group={id}
               className="pointer-events-none absolute"
               style={{
                  left: box.x,
                  top: box.y,
                  width: box.w,
                  height: box.h,
                  border: `${1.5 / zoom}px dashed var(--cv-sel)`,
                  boxSizing: "border-box",
               }}
            >
               {whole &&
                  !editing &&
                  boxes.length === 1 &&
                  HANDLES.map((h) => (
                     <div
                        key={`${h.hx}${h.hy}`}
                        className="pointer-events-auto absolute touch-none bg-background"
                        style={{
                           left: `${(h.hx + 1) * 50}%`,
                           top: `${(h.hy + 1) * 50}%`,
                           width: size,
                           height: size,
                           marginLeft: -size / 2,
                           marginTop: -size / 2,
                           border: `${1.5 / zoom}px solid var(--cv-sel)`,
                           borderRadius: 2 / zoom,
                           cursor: h.cursor,
                        }}
                        onPointerDown={(e) => startResize(e, id, h.hx, h.hy)}
                     />
                  ))}
            </div>
         ))}
      </ViewportPortal>
   );
});
