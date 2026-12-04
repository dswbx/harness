import { baseName, isOpen, openBlockers, type TaskSummary } from "@harness/api";
import { FillFrame, HtmlFrame } from "@harness/frontend-kit/htmlFrame";
import { Markdown } from "@harness/frontend-kit/markdown";
import { lineTone, toneStyle } from "@harness/frontend-kit/tasks";
import { cn } from "@harness/ui";
import { File, FileCode, Image, StickyNote, Terminal } from "lucide-react";
import { depEdges, depLineTasks } from "../board/deps";
import { externalSession } from "../board/tasks";
import { labelAtOf } from "../doc/brace";
import { arrowGeo, arrowGeometry, resolveEnd } from "../doc/geometry";
import { FONT, fillColor, LEADING, STROKE, strokeColor, styleOf, unknownLabel } from "../doc/look";
import { TEXT_PAD } from "../doc/make";
import {
   type ArrowElement,
   type CanvasDoc,
   type CanvasElement,
   drawnSize,
   isUnknownElement,
} from "../doc/schema";
import { BoxLabel } from "../elements/BoxLabel";
import { BraceSvg } from "../elements/BraceNode";
import { FileCard } from "../elements/FileCard";
import { CV_VARS, NO_ACTIONS } from "../elements/HtmlNode";
import { IconBody } from "../elements/IconNode";
import { LinkCard } from "../elements/LinkCard";
import { DETAIL_HEIGHT, TaskCard } from "../elements/TaskCard";
import type { Area } from "../tools";
import { boundsOf, touches } from "./area";

// The board drawn without React Flow, for `canvas_view`: plain HTML and SVG at canvas px, no input,
// so it renders off screen and needs no measuring. It draws as the View does (`elements/`).

const ICON = { note: StickyNote, html: FileCode, terminal: Terminal, image: Image, file: File };
const CARD = "rounded-2xl border bg-card shadow-sm dark:border-card";

function Shape({ el }: { el: Extract<CanvasElement, { type: "rect" | "ellipse" }> }) {
   const st = styleOf(el);
   const sw = STROKE[st.strokeWidth];
   const paint = {
      fill: fillColor(st.color, st.fill),
      stroke: strokeColor(st.color),
      strokeWidth: sw,
   };
   return (
      <>
         <svg className="absolute inset-0 overflow-visible" width={el.w} height={el.h} aria-hidden>
            {el.type === "rect" ? (
               <rect
                  x={sw / 2}
                  y={sw / 2}
                  width={Math.max(0, el.w - sw)}
                  height={Math.max(0, el.h - sw)}
                  rx={10}
                  {...paint}
               />
            ) : (
               <ellipse
                  cx={el.w / 2}
                  cy={el.h / 2}
                  rx={Math.max(0, (el.w - sw) / 2)}
                  ry={Math.max(0, (el.h - sw) / 2)}
                  {...paint}
               />
            )}
         </svg>
         {el.label && (
            <div className="absolute inset-0 flex items-center justify-center overflow-hidden p-3">
               <div
                  className="max-w-full text-center font-medium break-words whitespace-pre-wrap"
                  style={{
                     fontSize: FONT[st.size],
                     lineHeight: LEADING,
                     color: strokeColor(st.color),
                  }}
               >
                  {el.label}
               </div>
            </div>
         )}
      </>
   );
}

function Text({ el }: { el: Extract<CanvasElement, { type: "text" }> }) {
   const auto = el.w <= 0;
   return (
      <div
         style={{
            padding: `${TEXT_PAD.y}px ${TEXT_PAD.x}px`,
            width: auto ? "max-content" : el.w,
            whiteSpace: auto ? "pre" : "pre-wrap",
            overflowWrap: "break-word",
            fontSize: el.fontSize,
            lineHeight: LEADING,
            fontWeight: el.weight === "bold" ? 700 : 400,
            textAlign: el.align === "start" ? "left" : el.align === "middle" ? "center" : "right",
            color: strokeColor(styleOf(el).color),
         }}
      >
         {el.text}
      </div>
   );
}

function Arrow({ doc, el }: { doc: CanvasDoc; el: ArrowElement }) {
   const st = styleOf(el);
   const sw = STROKE[st.strokeWidth];
   const color = strokeColor(st.color);
   const geo = arrowGeo(doc, el, sw);
   return (
      <>
         <svg className="absolute top-0 left-0 overflow-visible" width={1} height={1} aria-hidden>
            <path d={geo.path} fill="none" stroke={color} strokeWidth={sw} strokeLinecap="round" />
            {geo.heads && (
               <path
                  d={geo.heads}
                  fill="none"
                  stroke={color}
                  strokeWidth={sw}
                  strokeLinecap="round"
                  strokeLinejoin="round"
               />
            )}
         </svg>
         {el.label && (
            <div
               className="absolute top-0 left-0 rounded bg-background px-1.5 py-0.5 text-center font-medium whitespace-pre"
               style={{
                  transform: `translate(${geo.mid.x}px, ${geo.mid.y}px) translate(-50%, -50%)`,
                  color,
                  fontSize: Math.round(FONT[st.strokeWidth === "s" ? "s" : "m"] * 0.9),
               }}
            >
               {el.label}
            </div>
         )}
      </>
   );
}

function Placeholder({ el }: { el: CanvasElement }) {
   const Icon = ICON[el.type as keyof typeof ICON] ?? File;
   const name = isUnknownElement(el)
      ? unknownLabel(el.type)
      : "name" in el
        ? el.name
        : "title" in el
          ? el.title
          : "path" in el
            ? el.path
            : el.type;
   return (
      <div className="flex h-full w-full items-center justify-center gap-2 overflow-hidden rounded-lg border border-dashed border-muted-foreground/40 bg-muted/30 p-2 text-xs text-muted-foreground">
         <Icon className="size-4 shrink-0" />
         <span className="truncate">{name}</span>
      </div>
   );
}

/** An image as on the board, or a box with its name when it could not be read. */
function ImageShot({ el, url }: { el: Extract<CanvasElement, { type: "image" }>; url?: string }) {
   if (!url) return <Placeholder el={el} />;
   return <img src={url} alt="" className="block h-full w-full rounded-sm object-contain" />;
}

/** A note as on the board: its Markdown in the prompt-box card (a box with its path while unread). */
function NoteShot({ el, text }: { el: Extract<CanvasElement, { type: "note" }>; text?: string }) {
   if (text === undefined) return <Placeholder el={el} />;
   return (
      <div
         className={cn(
            "flex h-full w-full flex-col overflow-hidden px-3 pt-3 pb-2",
            el.frame !== "none" && CARD,
         )}
      >
         <div className="min-h-0 flex-1 overflow-hidden px-1">
            <Markdown html className="text-sm">
               {text}
            </Markdown>
         </div>
         <div className="truncate px-1 pt-1 text-xs text-muted-foreground">{baseName(el.path)}</div>
      </div>
   );
}

const none = async () => {};

/**
 * An html element as on the board: its HTML in a live frame (the capture takes the frame's snapshot),
 * with the Session State; it cannot change the state or send. A box with its path while unread.
 */
function HtmlShot({
   el,
   text,
   state,
   report,
}: {
   el: Extract<CanvasElement, { type: "html" }>;
   text?: string;
   state: unknown;
   report?: (message: string) => void;
}) {
   if (text === undefined) return <Placeholder el={el} />;
   const bare = el.frame === "none";
   return (
      <div className={cn("relative h-full w-full", !bare && cn("overflow-hidden", CARD))}>
         <FillFrame.Provider value>
            <HtmlFrame
               html={text}
               state={state}
               patch={none}
               send={none}
               run={none}
               checkActions={() => NO_ACTIONS}
               report={report}
               transparent={bare}
               vars={CV_VARS}
            />
         </FillFrame.Provider>
      </div>
   );
}

/** A terminal: its frame with a label (its output is not drawn). */
function TerminalShot({ el }: { el: Extract<CanvasElement, { type: "terminal" }> }) {
   return (
      <div className="flex h-full w-full flex-col overflow-hidden rounded-xl border bg-background shadow-sm">
         <div className="flex h-7 shrink-0 items-center gap-1.5 border-b px-3 text-xs text-muted-foreground">
            <Terminal className="size-3.5" />
            Terminal {el.terminalId}
         </div>
      </div>
   );
}

/** A Dependency Line's width, canvas px (as `DepEdge`). */
const DEP_WIDTH = 1.5;

/**
 * The Dependency Lines between the task cards drawn (ADR 0040), as on the board at rest: straight
 * arrows between the card edges, solid for `blocks`, dashed for `follow_up`, in the muted status
 * color of the task waited on, under the elements.
 */
function DepLines({
   doc,
   tasks,
   shown,
}: {
   doc: CanvasDoc;
   tasks: ReadonlyMap<string, TaskSummary>;
   shown: ReadonlySet<string>;
}) {
   const lines = depEdges(doc, tasks).filter((l) => shown.has(l.from) && shown.has(l.to));
   if (!lines.length) return null;
   return (
      <svg
         className="absolute top-0 left-0 overflow-visible"
         width={1}
         height={1}
         aria-hidden
         fill="none"
         strokeWidth={DEP_WIDTH}
      >
         {lines.map((l) => {
            const geo = arrowGeometry(
               resolveEnd(doc, { element: l.from }),
               resolveEnd(doc, { element: l.to }),
               { bend: 0, heads: "end" },
               DEP_WIDTH,
            );
            const from = depLineTasks(l.id)?.from;
            const tone = lineTone(l.kind, from ? tasks.get(from) : undefined);
            const look = toneStyle(tone, false);
            return (
               <g
                  key={l.id}
                  data-dep={l.kind}
                  data-tone={tone}
                  className={look.className}
                  stroke="currentColor"
                  style={look.paint ? { stroke: look.paint } : undefined}
               >
                  <path d={geo.path} strokeDasharray={l.kind === "follow_up" ? "6 5" : undefined} />
                  <path d={geo.heads} strokeLinecap="round" strokeLinejoin="round" />
               </g>
            );
         })}
      </svg>
   );
}

/**
 * A task card as on the board, from the task list (`null`: not read, the card shows loading). A
 * task not part of Session `sessionId` is external: dashed, with the title its origin stored.
 */
function TaskShot({
   el,
   tasks,
   sessionId,
}: {
   el: Extract<CanvasElement, { type: "task" }>;
   tasks: readonly TaskSummary[] | null;
   sessionId?: string;
}) {
   const task = tasks ? (tasks.find((t) => t.id === el.taskId) ?? null) : undefined;
   const external = task ? externalSession({ sessionId }, task) : null;
   return (
      <TaskCard
         taskId={el.taskId}
         task={task}
         detail={drawnSize(el).h >= DETAIL_HEIGHT}
         outside={!!external}
         session={external?.title}
         waitsOn={task && isOpen(task.status) && tasks ? openBlockers(tasks, task.id) : 0}
      />
   );
}

/** A side chat's pin: the marker only, as on the board. */
function PinMark({ box }: { box: Area }) {
   return (
      <div
         className="absolute rounded-[50%_50%_50%_4px] bg-amber-400 shadow-sm"
         style={{ left: box.x, top: box.y, width: box.w, height: box.h }}
      />
   );
}

/**
 * `area` of the board at `zoom` CSS px per canvas px: the elements touching it, in z-order. `images`:
 * data URLs of the images by path, link cards' stored images too (read before; one missing is drawn
 * as a box with its name, a card without its image). `notes`: the text of notes and html elements by
 * path (read before; one missing is drawn as a box with its path). Html elements run in frames with
 * `state` (the Session State); their script errors go to `report`. Task cards and their Dependency
 * Lines come from `tasks` (the task list; null: cards show loading, no lines); a card of a task not
 * part of Session `sessionId` is drawn external.
 */
export function StaticBoard({
   doc,
   area,
   zoom,
   images = new Map(),
   notes = new Map(),
   state = null,
   tasks = null,
   sessionId,
   report,
}: {
   doc: CanvasDoc;
   area: Area;
   zoom: number;
   images?: ReadonlyMap<string, string>;
   notes?: ReadonlyMap<string, string | undefined>;
   state?: unknown;
   tasks?: readonly TaskSummary[] | null;
   sessionId?: string;
   report?: (message: string) => void;
}) {
   const shown = doc.elements.filter((e) => touches(boundsOf(doc, e), area));
   const byId = tasks ? new Map(tasks.map((t) => [t.id, t])) : null;
   return (
      <div
         className="harness-canvas relative overflow-hidden bg-background"
         style={{ width: Math.ceil(area.w * zoom), height: Math.ceil(area.h * zoom) }}
      >
         <div
            className="absolute top-0 left-0"
            style={{
               transform: `scale(${zoom}) translate(${-area.x}px, ${-area.y}px)`,
               transformOrigin: "0 0",
            }}
         >
            {byId && <DepLines doc={doc} tasks={byId} shown={new Set(shown.map((e) => e.id))} />}
            {shown.map((el) =>
               el.type === "arrow" ? (
                  <Arrow key={el.id} doc={doc} el={el} />
               ) : el.type === "pin" ? (
                  <PinMark key={el.id} box={boundsOf(doc, el)} />
               ) : (
                  <div
                     key={el.id}
                     data-element={el.id}
                     className="absolute"
                     style={{
                        left: el.x,
                        top: el.y,
                        width: el.type === "text" ? undefined : drawnSize(el).w,
                        height: el.type === "text" ? undefined : drawnSize(el).h,
                     }}
                  >
                     {el.type === "rect" || el.type === "ellipse" ? (
                        <Shape el={el} />
                     ) : el.type === "brace" ? (
                        <>
                           <BraceSvg el={el} />
                           <BoxLabel el={el} at={labelAtOf(el)} editing={false} />
                        </>
                     ) : el.type === "icon" ? (
                        <>
                           <IconBody el={el} />
                           <BoxLabel el={el} at={labelAtOf(el)} editing={false} />
                        </>
                     ) : el.type === "text" ? (
                        <Text el={el} />
                     ) : el.type === "image" ? (
                        <ImageShot el={el} url={images.get(el.path)} />
                     ) : el.type === "file" ? (
                        <FileCard el={el} />
                     ) : el.type === "note" ? (
                        <NoteShot el={el} text={notes.get(el.path)} />
                     ) : el.type === "html" ? (
                        <HtmlShot el={el} text={notes.get(el.path)} state={state} report={report} />
                     ) : el.type === "terminal" ? (
                        <TerminalShot el={el} />
                     ) : el.type === "task" ? (
                        <TaskShot el={el} tasks={tasks} sessionId={sessionId} />
                     ) : el.type === "link" ? (
                        <LinkCard
                           el={el}
                           image={el.preview?.imagePath && images.get(el.preview.imagePath)}
                           favicon={false}
                        />
                     ) : (
                        <Placeholder el={el} />
                     )}
                  </div>
               ),
            )}
         </div>
      </div>
   );
}
