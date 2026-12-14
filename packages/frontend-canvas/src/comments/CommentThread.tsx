import { formatRelativeTime, fullMessageTime, useNow } from "@harness/frontend-kit/lib";
import {
   Button,
   cn,
   DropdownMenu,
   DropdownMenuContent,
   DropdownMenuItem,
   DropdownMenuTrigger,
   ScrollArea,
   Textarea,
   Tooltip,
} from "@harness/ui";
import {
   Check,
   Copy,
   Ellipsis,
   MapPin,
   Pencil,
   RotateCcw,
   Square,
   SquareDashed,
   Trash,
   Unlink,
   X,
} from "lucide-react";
import { type KeyboardEvent, type ReactNode, useEffect, useRef, useState } from "react";
import { useBoard, useDoc } from "../board/board";
import {
   commentLabel,
   deleteMessageOps,
   editMessageOps,
   isDetached,
   replyOps,
   resolveOps,
} from "../doc/comment";
import { anchorLabel } from "../doc/pin";
import type { CommentElement, CommentMessage, PinAnchor } from "../doc/schema";

// A comment's card beside its marker (ADR 0049): its messages and a box for the next one. The user's
// own notes: plain text, no Agent.

/** The card's width, screen px. */
export const COMMENT_W = 320;
/** The most the card grows to (its messages scroll), screen px: where it is placed. */
export const COMMENT_MAX_H = 420;

/** The icon of what a comment is on: an element, an area, a point, or an element that is gone. */
export function AnchorIcon({
   anchor,
   detached,
   className,
}: {
   anchor: PinAnchor;
   detached: boolean;
   className?: string;
}) {
   const Icon = detached
      ? Unlink
      : "element" in anchor
        ? Square
        : "area" in anchor
          ? SquareDashed
          : MapPin;
   return <Icon aria-hidden className={cn("size-3.5 shrink-0", className)} />;
}

/** Whether a key press sends the text: Enter without Shift, not while an IME composes. */
const isSend = (e: KeyboardEvent) => e.key === "Enter" && !e.shiftKey && !e.nativeEvent.isComposing;

/** The card's frame: header and body, Escape (not from a menu) closes it. */
function Card({
   label,
   header,
   children,
   onClose,
}: {
   label: string;
   header: ReactNode;
   children: ReactNode;
   onClose: () => void;
}) {
   return (
      <section
         aria-label={label}
         className="flex flex-col overflow-hidden rounded-xl border bg-background text-foreground shadow-overlay [--background:var(--card)] dark:[--background:oklch(0.18_0_0)]"
         style={{ maxHeight: COMMENT_MAX_H }}
         onKeyDown={(e) => {
            // A menu's keys come through its portal: not ours.
            if (e.key !== "Escape" || !e.currentTarget.contains(e.target as Node)) return;
            e.stopPropagation();
            onClose();
         }}
      >
         <header className="flex h-9 shrink-0 items-center gap-2 border-b pr-1 pl-3 select-none">
            {header}
            <Tooltip content="Close" shortcut={["Esc"]}>
               <Button
                  variant="ghost"
                  size="icon"
                  aria-label="Close comment"
                  className="size-7 shrink-0 text-muted-foreground [&_svg]:size-4"
                  onClick={onClose}
               >
                  <X />
               </Button>
            </Tooltip>
         </header>
         {children}
      </section>
   );
}

/**
 * The text box at the card's bottom: Enter sends, Shift+Enter makes a new line. Escape goes up to
 * the card (closes it). The send button keeps its place while the box is empty (disabled).
 */
function Composer({
   placeholder,
   send,
   onSend,
}: {
   placeholder: string;
   /** The send button's label. */
   send: string;
   /** Sends `text`; true when it was sent (the box empties). */
   onSend: (text: string) => boolean;
}) {
   const [text, setText] = useState("");
   const field = useRef<HTMLTextAreaElement>(null);
   useEffect(() => {
      field.current?.focus({ preventScroll: true });
   }, []);
   const post = () => {
      if (text.trim() && onSend(text)) setText("");
   };
   return (
      <div className="flex shrink-0 items-end gap-2 border-t p-2">
         <Textarea
            ref={field}
            // The board's context menu gives the focus here when it closes (it traps it until then).
            data-autofocus=""
            aria-label={placeholder}
            placeholder={placeholder}
            rows={1}
            value={text}
            className="field-sizing-content max-h-32 min-h-8 resize-none py-1.5"
            onChange={(e) => setText(e.target.value)}
            onKeyDown={(e) => {
               if (!isSend(e)) return;
               e.preventDefault();
               post();
            }}
         />
         <Button size="sm" className="h-8 shrink-0" disabled={!text.trim()} onClick={post}>
            {send}
         </Button>
      </div>
   );
}

/**
 * The card of a new comment on `anchor`: a box for its first message. Post makes the comment (one
 * undo step) and opens its thread; closing it with no post leaves nothing on the board.
 */
export function CommentDraft({ anchor, onClose }: { anchor: PinAnchor; onClose: () => void }) {
   const board = useBoard();
   const doc = useDoc(board);
   const label = anchorLabel(doc, anchor);
   return (
      <Card
         label="New comment"
         onClose={onClose}
         header={
            <>
               <AnchorIcon anchor={anchor} detached={false} className="text-muted-foreground" />
               <span className="min-w-0 flex-1 truncate text-sm font-medium">{label}</span>
            </>
         }
      >
         <Composer
            placeholder="Add a comment"
            send="Post"
            onSend={(text) => !!board.postComment(text)}
         />
      </Card>
   );
}

/**
 * The card of comment `comment`: where it is, Resolve or Reopen, its messages (each with its time,
 * "edited", and a menu: Edit, Copy text, Delete) and a box for a reply. Each change is one undo step.
 */
export function CommentThread({
   comment: c,
   onClose,
}: {
   comment: CommentElement;
   onClose: () => void;
}) {
   const board = useBoard();
   const doc = useDoc(board);
   const now = useNow();
   const [editing, setEditing] = useState<string | null>(null);
   const detached = isDetached(doc, c);
   const last = useRef<HTMLLIElement>(null);
   const count = c.messages.length;
   // A new message: shown at the bottom.
   // biome-ignore lint/correctness/useExhaustiveDependencies: on a new message only
   useEffect(() => {
      // Braces: `scrollIntoView` returns a Promise in newer browsers, not a cleanup.
      void last.current?.scrollIntoView?.({ block: "nearest" });
   }, [count]);

   return (
      <Card
         label={`Comment ${commentLabel(doc, c)}`}
         onClose={onClose}
         header={
            <>
               <AnchorIcon
                  anchor={c.anchor}
                  detached={detached}
                  className={detached ? "text-orange-500" : "text-muted-foreground"}
               />
               <span
                  className={cn(
                     "min-w-0 flex-1 truncate text-sm font-medium",
                     c.resolved && "text-muted-foreground",
                  )}
               >
                  {commentLabel(doc, c)}
               </span>
               <Button
                  variant="ghost"
                  size="sm"
                  className="h-7 w-[5.5rem] shrink-0 gap-1.5 px-2 text-xs text-muted-foreground [&_svg]:size-3.5"
                  onClick={() => board.apply(resolveOps(c, !c.resolved))}
               >
                  {c.resolved ? <RotateCcw /> : <Check />}
                  {c.resolved ? "Reopen" : "Resolve"}
               </Button>
            </>
         }
      >
         <ScrollArea className="min-h-0">
            <ol className="flex flex-col gap-3 px-3 py-2.5">
               {c.messages.map((m, i) => (
                  <li key={m.id} ref={i === count - 1 ? last : undefined} className="group">
                     <Message
                        message={m}
                        now={now}
                        editing={editing === m.id}
                        onEdit={() => setEditing(m.id)}
                        onCancel={() => setEditing(null)}
                        onSave={(text) => {
                           board.apply(editMessageOps(c, m.id, text));
                           setEditing(null);
                        }}
                        onDelete={() => board.apply(deleteMessageOps(c, m.id))}
                     />
                  </li>
               ))}
            </ol>
         </ScrollArea>
         <Composer
            placeholder="Reply"
            send="Reply"
            onSend={(text) => !!board.apply(replyOps(c, text))}
         />
      </Card>
   );
}

function Message({
   message: m,
   now,
   editing,
   onEdit,
   onCancel,
   onSave,
   onDelete,
}: {
   message: CommentMessage;
   now: number;
   editing: boolean;
   onEdit: () => void;
   onCancel: () => void;
   onSave: (text: string) => void;
   onDelete: () => void;
}) {
   return (
      <div className="flex flex-col gap-0.5">
         <div className="flex h-6 items-center gap-1.5 text-[11px] text-muted-foreground select-none">
            <Tooltip content={fullMessageTime(m.at)}>
               <time dateTime={new Date(m.at).toISOString()} className="tabular-nums">
                  {formatRelativeTime(m.at, now)}
               </time>
            </Tooltip>
            {m.edited !== undefined && <span>· edited</span>}
            <DropdownMenu>
               <DropdownMenuTrigger asChild>
                  <Button
                     variant="ghost"
                     size="icon"
                     aria-label="Message actions"
                     className="invisible ml-auto size-6 text-muted-foreground group-focus-within:visible group-hover:visible data-[state=open]:visible [&_svg]:size-3.5"
                  >
                     <Ellipsis />
                  </Button>
               </DropdownMenuTrigger>
               <DropdownMenuContent align="end" className="w-40">
                  <DropdownMenuItem onSelect={onEdit}>
                     <Pencil />
                     Edit
                  </DropdownMenuItem>
                  <DropdownMenuItem
                     onSelect={() => void navigator.clipboard?.writeText(m.text).catch(() => {})}
                  >
                     <Copy />
                     Copy text
                  </DropdownMenuItem>
                  <DropdownMenuItem
                     className="text-destructive focus:text-destructive"
                     onSelect={onDelete}
                  >
                     <Trash />
                     Delete
                  </DropdownMenuItem>
               </DropdownMenuContent>
            </DropdownMenu>
         </div>
         {editing ? (
            <EditBox text={m.text} onCancel={onCancel} onSave={onSave} />
         ) : (
            <p className="text-sm break-words whitespace-pre-wrap select-text">{m.text}</p>
         )}
      </div>
   );
}

/** Edits a message in place: Enter saves, Shift+Enter makes a new line, Escape cancels. */
function EditBox({
   text: initial,
   onCancel,
   onSave,
}: {
   text: string;
   onCancel: () => void;
   onSave: (text: string) => void;
}) {
   const [text, setText] = useState(initial);
   const field = useRef<HTMLTextAreaElement>(null);
   useEffect(() => {
      const f = field.current;
      f?.focus({ preventScroll: true });
      f?.setSelectionRange(f.value.length, f.value.length);
   }, []);
   const save = () => (text.trim() ? onSave(text) : onCancel());
   const onKeyDown = (e: KeyboardEvent<HTMLTextAreaElement>) => {
      if (e.key === "Escape") {
         // Cancels the edit, the card stays.
         e.preventDefault();
         e.stopPropagation();
         return onCancel();
      }
      if (!isSend(e)) return;
      e.preventDefault();
      save();
   };
   return (
      <div className="flex flex-col gap-1.5">
         <Textarea
            ref={field}
            aria-label="Edit message"
            rows={1}
            value={text}
            className="field-sizing-content max-h-40 min-h-8 resize-none py-1.5"
            onChange={(e) => setText(e.target.value)}
            onKeyDown={onKeyDown}
         />
         <div className="flex justify-end gap-1.5">
            <Button variant="ghost" size="sm" className="h-7" onClick={onCancel}>
               Cancel
            </Button>
            <Button size="sm" className="h-7" disabled={!text.trim()} onClick={save}>
               Save
            </Button>
         </div>
      </div>
   );
}
