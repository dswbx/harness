import { fitScale, svgToPng } from "@harness/frontend-kit/artifacts";
import type { Board } from "../../board/board";
import type { Box } from "../../doc/geometry";
import { type CanvasElement, isArrow } from "../../doc/schema";
import {
   cssPaint,
   drawnBounds,
   prepareRaster,
   type Raster,
   themeBackground,
   vectorGroups,
} from "./capture";
import { type ExportOptions, effectiveOptions, MIME } from "./options";
import { exportBounds, exportElements, exportTitle, padded, vectorBlocker } from "./scope";
import { vectorSvg } from "./vector";

/** What one export takes, read once when it starts: the elements, edges and their box. */
export type ExportJob = {
   wrap: HTMLElement;
   els: CanvasElement[];
   title: string;
   /** Why SVG is not offered, or null. */
   svgBlocker: string | null;
   bounds: Box;
   /** The raster clone, made on first use. */
   raster: () => Promise<Raster>;
};

/** A flow edge of the board view (Dependency and Linear lines are edges only, no elements). */
type Edge = { id: string; type?: string; source: string; target: string };

/**
 * The export of the board's selection (nothing selected: the whole board), or a message why there
 * is none. `edges`: the board view's edges; `all`: the whole board, whatever is selected.
 */
export function startJob(
   board: Board,
   wrap: HTMLElement,
   edges: readonly Edge[],
   all = false,
): ExportJob | string {
   if (board.ui.get().openFrame) return "Close the subcanvas to export";
   const doc = board.doc();
   const sel = all ? [] : board.ui.get().selection;
   const els = exportElements(doc, sel);
   if (!els.length) return "Nothing to export";
   // The title names what was selected (a frame, not its members).
   const selected = els.filter((e) => sel.includes(e.id));
   const ids = new Set(els.filter((e) => !isArrow(e)).map((e) => e.id));
   const edgeIds = new Set(els.filter(isArrow).map((e) => e.id));
   for (const e of edges)
      if ((e.type === "dep" || e.type === "linear") && ids.has(e.source) && ids.has(e.target))
         edgeIds.add(e.id);
   const bounds = drawnBounds(wrap, doc, els, edgeIds, exportBounds(doc, els, board.sizes));
   if (!bounds) return "Nothing to export";
   let raster: Promise<Raster> | null = null;
   return {
      wrap,
      els,
      title: exportTitle(selected),
      svgBlocker: vectorBlocker(els),
      bounds,
      raster: () => {
         // A failed prepare (an HTML frame that did not answer) is tried again next time.
         raster ??= prepareRaster(wrap, doc, ids, edgeIds).catch((e) => {
            raster = null;
            throw e;
         });
         return raster;
      },
   };
}

/**
 * A made file: `width`×`height` is the file's size; `drawn` the pixels actually drawn (fewer for a
 * preview held to `maxEdge`).
 */
export type Output = {
   blob: Blob;
   width: number;
   height: number;
   drawn: { width: number; height: number };
   vector: boolean;
};

/** The longest side of a preview, px: the file itself is made at full size on Save and Copy. */
export const PREVIEW_EDGE = 1600;

/** The file size of `out` at full size: its own, or (a smaller preview) scaled by the pixel count. */
export function fullBytes(out: Output): { bytes: number; estimated: boolean } {
   const full = out.width * out.height;
   const drawn = out.drawn.width * out.drawn.height;
   if (out.vector || drawn >= full) return { bytes: out.blob.size, estimated: false };
   return { bytes: Math.round(out.blob.size * (full / drawn)), estimated: true };
}

/** The output's pixel size for these options (before it is made): what `render` makes. */
export function outputSize(job: ExportJob, o: ExportOptions): { width: number; height: number } {
   const b = padded(job.bounds, o.padding);
   if (o.format === "svg") return { width: b.w, height: b.h };
   const k = fitScale(b.w, b.h, o.scale);
   return { width: Math.max(1, Math.round(b.w * k)), height: Math.max(1, Math.round(b.h * k)) };
}

/** The ground color for these options (null: transparent). */
const groundOf = (job: ExportJob, o: ExportOptions): string | null =>
   o.ground === "transparent" ? null : o.ground === "color" ? o.color : themeBackground(job.wrap);

/** Makes the file for `opts` (applied as `effectiveOptions` says); `maxEdge`: a smaller raster, for a preview. */
export async function render(
   job: ExportJob,
   opts: ExportOptions,
   maxEdge?: number,
): Promise<Output> {
   const o = effectiveOptions(opts, !job.svgBlocker);
   const ground = groundOf(job, o);
   const size = outputSize(job, o);
   if (o.format === "svg") {
      const b = padded(job.bounds, o.padding);
      const xml = vectorSvg({
         width: b.w,
         height: b.h,
         ox: b.x,
         oy: b.y,
         ground: ground ? cssPaint(ground) : null,
         groups: vectorGroups(job.wrap, job.els),
      });
      return { blob: new Blob([xml], { type: MIME.svg }), ...size, drawn: size, vector: true };
   }
   const svg = (await job.raster()).svg(job.bounds, o.padding);
   const blob = await svgToPng(svg, {
      scale: o.scale,
      maxEdge,
      background: ground ?? "transparent",
      type: o.format === "jpeg" ? "image/jpeg" : "image/png",
      quality: 0.92,
   });
   const k = fitScale(svg.width, svg.height, o.scale, maxEdge);
   const drawn = {
      width: Math.max(1, Math.round(svg.width * k)),
      height: Math.max(1, Math.round(svg.height * k)),
   };
   return { blob, ...size, drawn, vector: false };
}

/**
 * Puts the export on the clipboard: SVG as its text, else a PNG (a JPEG choice copies a PNG). Starts
 * the write at once (the browser wants it in the click or key press), the image follows.
 */
export async function copyExport(job: ExportJob, opts: ExportOptions): Promise<"png" | "svg"> {
   const o = effectiveOptions(opts, !job.svgBlocker);
   const clip = navigator.clipboard;
   if (!clip) throw new Error("No clipboard here.");
   const items = typeof ClipboardItem !== "undefined" && !!clip.write;
   if (o.format === "svg") {
      const text = render(job, o).then(
         async (r) => new Blob([await r.blob.text()], { type: "text/plain" }),
      );
      if (items) await clip.write([new ClipboardItem({ "text/plain": text })]);
      else await clip.writeText(await (await text).text());
      return "svg";
   }
   if (!items) throw new Error("This window cannot copy images.");
   const png = render(job, { ...o, format: "png" }).then((r) => r.blob);
   await clip.write([new ClipboardItem({ [MIME.png]: png })]);
   return "png";
}
