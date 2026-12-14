import type { EdgeTypes, NodeTypes } from "@xyflow/react";
import { ArrowEdge } from "../elements/ArrowEdge";
import { BraceNode } from "../elements/BraceNode";
import { DepEdge } from "../elements/DepEdge";
import { DiffNode } from "../elements/DiffNode";
import { FrameNode } from "../elements/FrameNode";
import { HtmlNode } from "../elements/HtmlNode";
import { IconNode } from "../elements/IconNode";
import { LinearEdge } from "../elements/LinearEdge";
import { LinkNode } from "../elements/LinkNode";
import { NoteNode } from "../elements/NoteNode";
import {
   FileNode,
   GeoNode,
   ImageNode,
   PlaceholderNode,
   PointNode,
   TextNode,
} from "../elements/nodes";
import { TaskNode } from "../elements/TaskNode";
import { TerminalNode } from "../elements/TerminalNode";

/** The node components by node type (`board/flow.ts`), for the board and the frame overlay. */
export const nodeTypes: NodeTypes = {
   rect: GeoNode,
   ellipse: GeoNode,
   text: TextNode,
   image: ImageNode,
   file: FileNode,
   note: NoteNode,
   html: HtmlNode,
   terminal: TerminalNode,
   diff: DiffNode,
   link: LinkNode,
   brace: BraceNode,
   icon: IconNode,
   frame: FrameNode,
   task: TaskNode,
   point: PointNode,
   placeholder: PlaceholderNode,
};

export const edgeTypes: EdgeTypes = { arrow: ArrowEdge, dep: DepEdge, linear: LinearEdge };
