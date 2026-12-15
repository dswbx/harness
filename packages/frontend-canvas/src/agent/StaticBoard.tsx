import { baseName, isOpen, openBlockers, type TaskSummary } from "@harness/api";
import { FillFrame, HtmlFrame } from "@harness/frontend-kit/htmlFrame";
import { Markdown } from "@harness/frontend-kit/markdown";
import { lineTone, toneStyle } from "@harness/frontend-kit/tasks";
import { cn } from "@harness/ui";
import { File, FileCode, FileDiff, Frame, Image, StickyNote, Terminal } from "lucide-react";
import { DEP_ROUTE, depEdges, depLineTasks } from "../board/deps";
import { externalSession } from "../board/tasks";
import { labelAtOf } from "../doc/brace";
import { diffLabel } from "../doc/diff";
import {
   clipBox,
   clipInset,
   descendantEls,
   foldedMembers,
   frameTree,
   isContent,
   isFrame,
   mapBox,
} from "../doc/frames";
import { arrowGeo, arrowGeometry, type Fold, resolveEnd } from "../doc/geometry";
import { FONT, fillColor, LEADING, STROKE, strokeColor, styleOf, unknownLabel } from "../doc/look";
import { TEXT_PAD } from "../doc/make";
import { runsOf } from "../doc/runs";
import {
   type ArrowElement,
   boxOf,
   type CanvasDoc,
   type CanvasElement,
   drawnSize,
   type FrameElement,
   isBound,
   isUnknownElement,
} from "../doc/schema";
import { iconInline, labelLayout } from "../doc/shapeIcon";
import { BoxLabel } from "../elements/BoxLabel";
import { BraceSvg } from "../elements/BraceNode";
import { FileCard } from "../elements/FileCard";
import { CV_VARS, NO_ACTIONS } from "../elements/HtmlNode";
import { IconBody } from "../elements/IconNode";
import { LinkCard } from "../elements/LinkCard";
import { RichText } from "../elements/RichText";
import { InlineShapeIcon, PlacedShapeIcon } from "../elements/ShapeIcon";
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
         {(el.label || iconInline(el)) && (
            <div
               className="absolute inset-0 flex overflow-hidden p-3"
               style={labelLayout(el, iconInline(el))}
            >
               <InlineShapeIcon el={el} />
               {el.label && (
                  <div
                     className="max-w-full min-w-0 font-medium break-words whitespace-pre-wrap"
                     style={{
                        fontSize: FONT[st.size],
                        lineHeight: LEADING,
                        color: strokeColor(st.color),
                        textAlign: labelLayout(el, false).textAlign,
                     }}
                  >
                     <RichText text={el.label} runs={runsOf(el)} />
                  </div>
               )}
            </div>
         )}
         <PlacedShapeIcon el={el} />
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
         <RichText text={el.text} runs={runsOf(el)} />
      </div>
   );
}

/** As on the board: members of collapsed frames are drawn as their frame's card. */
const FOLD: Fold = { open: null };

function Arrow({ doc, el }: { doc: CanvasDoc; el: ArrowElement }) {
   const st = styleOf(el);
   const sw = STROKE[st.strokeWidth];
   const color = strokeColor(st.color);
   const geo = arrowGeo(doc, el, sw, undefined, FOLD);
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
               <RichText text={el.label} runs={runsOf(el)} />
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

/** A diff: its header with what it shows (its files are not drawn). */
function DiffShot({ el }: { el: Extract<CanvasElement, { type: "diff" }> }) {
   return (
      <div className="flex h-full w-full flex-col overflow-hidden rounded-xl border bg-card shadow-sm">
         <div className="flex h-7 shrink-0 items-center gap-1.5 border-b px-3 text-xs text-muted-foreground">
            <FileDiff className="size-3.5" />
            {diffLabel(el)}
         </div>
      </div>
   );
}

/** An open frame: its box behind its members, its name above the top-left corner. */
function FrameBox({ el }: { el: FrameElement }) {
   return (
      <>
         <div className="cv-frame-box absolute inset-0" style={{ borderWidth: 1.5 }} />
         <div className="absolute bottom-full left-0 max-w-80 truncate px-0.5 pb-1 text-[13px] font-medium whitespace-pre text-muted-foreground">
            {el.name}
         </div>
      </>
   );
}

/** A collapsed frame: a card with its name, member count and a small map of its members. */
function FrameCard({ doc, el }: { doc: CanvasDoc; el: FrameElement }) {
   // The map shows all below; the count, content only (inner frames not counted).
   const members = descendantEls(doc, el.id);
   const count = members.filter(isContent).length;
   const box = mapBox(doc, el);
   return (
      <div className="flex h-full w-full flex-col overflow-hidden rounded-xl border bg-card shadow-sm">
         <div className="flex h-[34px] shrink-0 items-center gap-1.5 border-b px-2.5">
            <Frame className="size-3.5 shrink-0 text-muted-foreground" />
            <span className="min-w-0 flex-1 truncate text-[13px] font-semibold whitespace-pre">
               {el.name}
            </span>
            <span className="rounded bg-muted px-1.5 text-[11px] text-muted-foreground tabular-nums">
               {count}
            </span>
         </div>
         <svg
            className="min-h-0 w-full flex-1 bg-muted/40"
            viewBox={`${box.x} ${box.y} ${Math.max(1, box.w)} ${Math.max(1, box.h)}`}
            preserveAspectRatio="xMidYMid meet"
            aria-hidden
         >
            {members.map((m) => {
               if (m.type === "arrow") return null;
               const b = boxOf(m);
               const color =
                  m.type === "rect" || m.type === "ellipse" || m.type === "text"
                     ? strokeColor(styleOf(m).color)
                     : "var(--muted-foreground)";
               return (
                  <rect
                     key={m.id}
                     x={b.x}
                     y={b.y}
                     width={Math.max(1, b.w)}
                     height={Math.max(1, b.h)}
                     rx={Math.min(8, b.w / 4, b.h / 4)}
                     fill={color}
                     fillOpacity={isFrame(m) ? 0 : 0.18}
                     stroke={color}
                     strokeOpacity={0.7}
                     strokeWidth={2}
                     vectorEffect="non-scaling-stroke"
                  />
               );
            })}
         </svg>
      </div>
   );
}

/** Whether the board draws `el`: not a member of a collapsed frame, nor an arrow with both ends in the same one. */
function drawn(el: CanvasElement, folded: ReadonlyMap<string, string>): boolean {
   if (folded.has(el.id)) return false;
   if (el.type !== "arrow" || !isBound(el.from) || !isBound(el.to)) return true;
   const a = folded.get(el.from.element);
   return !a || a !== folded.get(el.to.element);
}

/** A Dependency Line's width, canvas px (as `DepEdge`). */
const DEP_WIDTH = 1.5;

/**
 * The Dependency Lines between the task cards drawn (ADR 0041), as on the board at rest: straight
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
               DEP_ROUTE,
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

/** An open comment: a white bubble with its message count, as on the board (resolved ones are hidden). */
function CommentMark({ box, count }: { box: Area; count: number }) {
   return (
      <div
         className="absolute flex items-center justify-center rounded-[50%_50%_50%_4px] border border-neutral-300 bg-white font-medium text-[11px] text-neutral-700 shadow-sm"
         style={{ left: box.x, top: box.y, width: box.w, height: box.h }}
      >
         {count}
      </div>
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
   // Frames behind everything else, a parent behind its children (as on the board, `flow.ts`);
   // descendants of collapsed frames hidden (their card stands for them).
   const folded = foldedMembers(doc);
   const { depth } = frameTree(doc);
   const visible = doc.elements.filter((e) => drawn(e, folded));
   const frames = visible.filter(isFrame).sort((a, b) => depth.get(a.id)! - depth.get(b.id)!);
   const shown = [...frames, ...visible.filter((e) => !isFrame(e))].filter((e) =>
      touches(boundsOf(doc, e, undefined, FOLD), area),
   );
   /** An element in open frames is cut at the box they share (a CSS clip-path), else undefined. */
   const clipOf = (el: CanvasElement) => {
      const b = clipBox(doc, el.id);
      return (b && clipInset(b, boxOf(el))) || undefined;
   };
   /** The size drawn: a collapsed frame's card, a task card within the card limits, else its own. */
   const sizeOf = (el: CanvasElement) => (el.type === "frame" ? boxOf(el) : drawnSize(el));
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
               ) : el.type === "comment" ? (
                  el.resolved ? null : (
                     <CommentMark key={el.id} box={boundsOf(doc, el)} count={el.messages.length} />
                  )
               ) : (
                  <div
                     key={el.id}
                     data-element={el.id}
                     className="absolute"
                     style={{
                        left: el.x,
                        top: el.y,
                        width: el.type === "text" ? undefined : sizeOf(el).w,
                        height: el.type === "text" ? undefined : sizeOf(el).h,
                        clipPath: clipOf(el),
                     }}
                  >
                     {el.type === "frame" ? (
                        el.collapsed ? (
                           <FrameCard doc={doc} el={el} />
                        ) : (
                           <FrameBox el={el} />
                        )
                     ) : el.type === "rect" || el.type === "ellipse" ? (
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
                     ) : el.type === "diff" ? (
                        <DiffShot el={el} />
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
