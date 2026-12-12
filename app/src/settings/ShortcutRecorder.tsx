import { hotkeyKeys, RECORDING_ATTR, readHotkey } from "@harness/api";
import { parseHoldKey } from "@harness/frontend-kit/voice";
import { cn, Kbd, KbdGroup } from "@harness/ui";
import { Pencil, Plus } from "lucide-react";
import { type KeyboardEvent, useEffect, useId, useRef, useState } from "react";

/** A modifier key alone as a hold key (`AltRight`). */
const MOD_CODE = /^(Alt|Control|Shift|Meta)(Left|Right)$/;
const MOD_SYMBOL: Record<string, string> = { Alt: "⌥", Control: "⌃", Shift: "⇧", Meta: "⌘" };

/** The keycaps of a stored key: a hotkey string, or (hold keys) a modifier alone like "AltRight". */
export function recorderKeys(value: string | null): string[] {
   if (!value) return [];
   const m = MOD_CODE.exec(value);
   if (m) return [`${m[2]} ${MOD_SYMBOL[m[1] ?? ""] ?? ""}`];
   return hotkeyKeys(value);
}

export type RecorderStatus = { recording: boolean; problem: string | null; saved: boolean };

/**
 * A shortcut as keycaps. Click it, press the new keys, and it saves at once. Escape (or leaving the field)
 * cancels. Two shapes: the full field with its own hint line (Quick overlay, Voice), and a compact one for
 * a row of the shortcuts list, which reports its status to the row (`onStatus`).
 */
export function ShortcutRecorder({
   value,
   onChange,
   defaultValue,
   error = null,
   "aria-label": label = "Shortcut",
   variant = "field",
   mode = "global",
   clearable = false,
   disabled = false,
   hint = "Click to record. Another app may already use the shortcut.",
   validate,
   onRecorded,
   onStatus,
}: {
   value: string | null;
   /** Saves the new shortcut (null: cleared); rejects when it fails (the parent shows `error`). */
   onChange: (value: string | null) => Promise<void>;
   /** What "Reset" goes back to; null: no Reset. */
   defaultValue?: string | null;
   /** Why the shortcut does not work, e.g. another app has it. */
   error?: string | null;
   "aria-label"?: string;
   /** "field": own hint line below. "compact": just the button; status goes to `onStatus`. */
   variant?: "field" | "compact";
   /** "global": a hotkey with ⌘, ⌥ or ⌃. "hold": also F-keys alone and a modifier alone, as `parseHoldKey` reads. */
   /** "app": an in-app shortcut, read by the keyboard layout (letters, digits, punctuation by `key`). */
   mode?: "global" | "hold" | "app";
   /** Shows a Clear action (field variant): the value may be empty. */
   clearable?: boolean;
   disabled?: boolean;
   /** The hint line when idle (field variant). */
   hint?: string;
   /** A problem with a recorded key (null: fine); it shows and recording goes on. */
   validate?: (value: string) => string | null;
   /** Sees a recorded key first; true: the parent takes it (e.g. a conflict) and nothing is saved here. */
   onRecorded?: (value: string) => boolean;
   onStatus?: (s: RecorderStatus) => void;
}) {
   const ref = useRef<HTMLButtonElement>(null);
   const [recording, setRecording] = useState(false);
   /** The pointer is over it, or it has keyboard focus: the edit icon shows. */
   const [hot, setHot] = useState(false);
   const [keyFocus, setKeyFocus] = useState(false);
   const byPointer = useRef(false);
   const [held, setHeld] = useState<string[]>([]);
   /** Why the last key press was not taken, shown while recording. */
   const [problem, setProblem] = useState<string | null>(null);
   const [saved, setSaved] = useState(false);
   // The keyup of the Space/Enter that saved must not "click" the button and start again.
   const skipClick = useRef(false);
   // A non-modifier key went down since recording began (else a modifier let go alone is the hold key).
   const sawKey = useRef(false);
   const hintId = useId();
   const compact = variant === "compact";

   const onStatusRef = useRef(onStatus);
   onStatusRef.current = onStatus;
   useEffect(() => {
      onStatusRef.current?.({ recording, problem, saved });
   }, [recording, problem, saved]);

   const start = () => {
      // Our own focus below is not keyboard focus.
      byPointer.current = true;
      setRecording(true);
      setHeld([]);
      setProblem(null);
      setSaved(false);
      sawKey.current = false;
      ref.current?.focus();
   };
   const stop = () => {
      setRecording(false);
      setHeld([]);
      setProblem(null);
   };
   const commit = (next: string | null) => {
      stop();
      setSaved(false);
      onChange(next).then(
         () => setSaved(true),
         () => {},
      );
   };
   /** A key was read: the checks, then the parent's say, then the save. */
   const take = (next: string) => {
      const bad =
         validate?.(next) ??
         (mode === "hold" && !parseHoldKey(next)
            ? "Harness cannot use this key to hold to talk."
            : null);
      if (bad) {
         setProblem(bad);
         return;
      }
      if (onRecorded?.(next)) {
         stop();
         return;
      }
      commit(next);
   };

   const onKeyDown = (e: KeyboardEvent<HTMLButtonElement>) => {
      if (!recording) return;
      e.preventDefault();
      e.stopPropagation();
      if (e.repeat) return;
      const read = readHotkey(e, mode === "app");
      if (read.kind === "held") setHeld(read.keys);
      else if (read.kind === "cancel") stop();
      else {
         sawKey.current = true;
         if (read.kind === "needs-modifier") setProblem("Add ⌘, ⌥ or ⌃ (⇧ alone is not enough).");
         else if (read.kind === "unsupported")
            setProblem("This key cannot be used in a global shortcut.");
         else {
            skipClick.current = true;
            take(read.value);
         }
      }
   };
   const onKeyUp = (e: KeyboardEvent<HTMLButtonElement>) => {
      if (skipClick.current) {
         e.preventDefault();
         // The click (if any) comes right after this keyup.
         setTimeout(() => {
            skipClick.current = false;
         }, 0);
      }
      if (!recording) return;
      e.preventDefault();
      e.stopPropagation();
      // A modifier pressed and let go alone is a hold key (AltRight).
      if (mode === "hold" && !sawKey.current && MOD_CODE.test(e.code)) {
         take(e.code);
         return;
      }
      const read = readHotkey(e, mode === "app");
      // A key let go: show the modifiers still down.
      setHeld(read.kind === "held" ? read.keys : []);
   };

   const keys = recorderKeys(value);
   const defaultKeys = recorderKeys(defaultValue ?? null).join(" ");
   const showError = !!problem || (!recording && !!error);
   const showSaved = !recording && !error && saved;
   const canReset =
      !recording && !disabled && defaultValue != null && keys.join(" ") !== defaultKeys;
   const canClear = !recording && !disabled && clearable && !!value;
   const spoken = keys.length ? keys.join(" ") : "not set";

   const button = (
      <button
         ref={ref}
         type="button"
         disabled={disabled}
         {...{ [RECORDING_ATTR]: recording ? "" : undefined }}
         // The Settings dialog keeps Escape for us while recording.
         data-keep-escape={recording ? "" : undefined}
         aria-label={
            recording
               ? `${label}: recording. Press the new keys, or Escape to cancel.`
               : `${label}: ${spoken}. Press to record.`
         }
         aria-describedby={compact ? undefined : hintId}
         onClick={() => {
            if (skipClick.current) {
               skipClick.current = false;
               return;
            }
            if (!recording) start();
         }}
         onKeyDown={onKeyDown}
         onKeyUp={onKeyUp}
         onPointerEnter={() => setHot(true)}
         onPointerLeave={() => setHot(false)}
         onPointerDown={() => {
            byPointer.current = true;
         }}
         // Focus that came by Tab (not a click, not our own focus() when recording starts).
         onFocus={() => setKeyFocus(!byPointer.current)}
         onBlur={() => {
            setKeyFocus(false);
            byPointer.current = false;
            if (recording) stop();
         }}
         className={cn(
            "flex w-full min-w-0 select-none items-center gap-2 rounded-md border border-input bg-transparent text-left text-sm shadow-xs outline-none focus-visible:ring-2 focus-visible:ring-ring disabled:opacity-50",
            compact ? "h-8 px-2" : "h-10 px-3",
            recording && "border-ring ring-2 ring-ring/40",
            !recording && error && "border-destructive",
         )}
      >
         {recording && (
            <span
               aria-hidden
               className="size-2 shrink-0 animate-pulse rounded-full bg-destructive"
            />
         )}
         <span className="flex min-w-0 flex-1 items-center gap-1">
            {!recording ? (
               keys.length ? (
                  <KbdGroup keys={keys} />
               ) : (
                  <span className="text-muted-foreground">Not set</span>
               )
            ) : held.length > 0 ? (
               <>
                  <KbdGroup keys={held} />
                  <Kbd aria-hidden className="border-dashed bg-transparent" />
               </>
            ) : compact ? (
               <Kbd aria-hidden className="border-dashed bg-transparent" />
            ) : (
               <span className="truncate text-muted-foreground">Press the new shortcut…</span>
            )}
         </span>
         {recording ? (
            <span className="flex shrink-0 items-center gap-1 text-xs text-muted-foreground">
               <Kbd className="h-5 min-w-5 px-1 text-[0.7rem]">esc</Kbd>
               cancel
            </span>
         ) : compact ? (
            // Hover or keyboard focus only, tracked in state. `invisible`, not an opacity transition: WebKit
            // (the app's webview) left the faded icon painted after the transition back to 0.
            <span
               aria-hidden
               className={cn("shrink-0 text-muted-foreground", !(hot || keyFocus) && "invisible")}
            >
               {keys.length ? <Pencil className="size-3.5" /> : <Plus className="size-3.5" />}
            </span>
         ) : (
            <span className="shrink-0 rounded border px-1.5 py-0.5 text-[0.7rem] text-muted-foreground">
               Record
            </span>
         )}
      </button>
   );
   if (compact) return button;

   const link =
      "shrink-0 select-none text-muted-foreground underline-offset-2 hover:text-foreground hover:underline";
   return (
      <div className="grid grid-cols-1 gap-1.5">
         {button}
         {/* One slot for hint, status and error, and Reset/Clear always rendered: no layout shift (ADR 0046). */}
         <div className="flex min-h-5 items-start gap-3 text-xs">
            <span
               id={hintId}
               // One live region with fixed settings: a role swap is often not read out (VoiceOver).
               role="status"
               aria-live="polite"
               className={cn(
                  "min-w-0 flex-1",
                  showError ? "select-text text-destructive" : "select-none",
                  !showError &&
                     (showSaved
                        ? "text-emerald-700 dark:text-emerald-400"
                        : "text-muted-foreground"),
               )}
            >
               {problem
                  ? problem
                  : recording
                    ? mode === "hold"
                       ? "Press a key (F5), modifiers and a key, or a modifier alone."
                       : "Hold ⌘, ⌥ or ⌃ (and ⇧ if you like), then press a key."
                    : error
                      ? error
                      : saved
                        ? "Saved."
                        : hint}
            </span>
            {clearable && (
               <button
                  type="button"
                  aria-hidden={!canClear}
                  tabIndex={canClear ? undefined : -1}
                  className={cn(link, !canClear && "invisible")}
                  onClick={() => canClear && commit(null)}
               >
                  Clear
               </button>
            )}
            {defaultValue != null && (
               <button
                  type="button"
                  aria-hidden={!canReset}
                  tabIndex={canReset ? undefined : -1}
                  className={cn(link, !canReset && "invisible")}
                  onClick={() => canReset && commit(defaultValue)}
               >
                  Reset to {defaultKeys}
               </button>
            )}
         </div>
      </div>
   );
}
