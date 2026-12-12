import { Background, BackgroundVariant, useViewportStore } from "@xyflow/react";
import { memo } from "react";
import { useBoardOptions } from "../board/boardOptions";

/** A grid cell smaller than this on screen (px) is noise: its pattern is not drawn. */
const MIN_CELL = 6;

/**
 * The board's background (a board option): blank, dots, a grid, or a grid with a heavier line every
 * 4 cells. The cell is the grid size. A child of React Flow.
 */
export const BoardBackground = memo(function BoardBackground() {
   const { background, gridSize: g } = useBoardOptions();
   const zoom = useViewportStore((s) => s.transform[2]);
   if (background === "blank") return null;
   const minor = g * zoom >= MIN_CELL;
   const major = g * 4 * zoom >= MIN_CELL;
   if (background === "dots")
      return minor ? (
         <Background
            id="cv-dots"
            variant={BackgroundVariant.Dots}
            gap={g}
            size={1.5}
            color="var(--cv-grid-dot)"
         />
      ) : null;
   return (
      <>
         {minor && (
            <Background
               id="cv-grid"
               variant={BackgroundVariant.Lines}
               gap={g}
               lineWidth={1}
               color="var(--cv-grid)"
            />
         )}
         {background === "gridPlus" && major && (
            <Background
               id="cv-grid-major"
               variant={BackgroundVariant.Lines}
               gap={g * 4}
               lineWidth={1}
               color="var(--cv-grid-major)"
            />
         )}
      </>
   );
});
