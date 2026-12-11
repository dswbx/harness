import { cn, Kbd, KbdGroup } from "@harness/ui";
import { type KeyboardEvent, useId, useRef, useState } from "react";
import { hotkeyKeys, RECORDING_ATTR, readHotkey } from "./hotkey";

/**
 * The global shortcut as keycaps. Click it, press the new keys, and it saves at once. Escape (or leaving the
 * field) cancels.
 */
export function ShortcutRecorder({
   value,
   onChange,
   defaultValue,
   error,
   "aria-label": label = "Shortcut",
}: {
   value: string;
   /** Saves the new shortcut; rejects when it fails (the parent shows `error`). */
   onChange: (value: string) => Promise<void>;
   defaultValue: string;
   /** Why the shortcut does not work, e.g. another app has it. */
   error: string | null;
   "aria-label"?: string;
}) {
   const ref = useRef<HTMLButtonElement>(null);
   const [recording, setRecording] = useState(false);
   const [held, setHeld] = useState<string[]>([]);
   /** Why the last key press was not taken, shown while recording. */
   const [problem, setProblem] = useState<string | null>(null);
   const [saved, setSaved] = useState(false);
   // The keyup of the Space/Enter that saved must not "click" the button and start again.
   const skipClick = useRef(false);
   const hintId = useId();

   const start = () => {
      setRecording(true);
      setHeld([]);
      setProblem(null);
      setSaved(false);
      ref.current?.focus();
   };
   const stop = () => {
      setRecording(false);
      setHeld([]);
      setProblem(null);
   };
   const commit = (next: string) => {
      stop();
      setSaved(false);
      onChange(next).then(
         () => setSaved(true),
         () => {},
      );
   };

   const onKeyDown = (e: KeyboardEvent<HTMLButtonElement>) => {
      if (!recording) return;
      e.preventDefault();
      e.stopPropagation();
      if (e.repeat) return;
      const read = readHotkey(e);
      if (read.kind === "held") setHeld(read.keys);
      else if (read.kind === "cancel") stop();
      else if (read.kind === "needs-modifier") setProblem("Add ⌘, ⌥ or ⌃ (⇧ alone is not enough).");
      else if (read.kind === "unsupported")
         setProblem("This key cannot be used in a global shortcut.");
      else {
         skipClick.current = true;
         commit(read.value);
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
      const read = readHotkey(e);
      // A key let go: show the modifiers still down.
      setHeld(read.kind === "held" ? read.keys : []);
   };

   const keys = hotkeyKeys(value);
   const defaultKeys = hotkeyKeys(defaultValue).join(" ");
   const showError = !!problem || (!recording && !!error);
   const showSaved = !recording && !error && saved;
   const canReset = !recording && keys.join(" ") !== defaultKeys;
   return (
      <div className="grid grid-cols-1 gap-1.5">
         <button
            ref={ref}
            type="button"
            {...{ [RECORDING_ATTR]: recording ? "" : undefined }}
            // The Settings dialog keeps Escape for us while recording.
            data-keep-escape={recording ? "" : undefined}
            aria-label={
               recording
                  ? `${label}: recording. Press the new keys, or Escape to cancel.`
                  : `${label}: ${keys.join(" ")}. Press to record.`
            }
            aria-describedby={hintId}
            onClick={() => {
               if (skipClick.current) {
                  skipClick.current = false;
                  return;
               }
               if (!recording) start();
            }}
            onKeyDown={onKeyDown}
            onKeyUp={onKeyUp}
            onBlur={() => recording && stop()}
            className={cn(
               "flex h-10 w-full min-w-0 select-none items-center gap-2 rounded-md border border-input bg-transparent px-3 text-left text-sm shadow-xs outline-none focus-visible:ring-2 focus-visible:ring-ring",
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
                  <KbdGroup keys={keys} />
               ) : held.length > 0 ? (
                  <>
                     <KbdGroup keys={held} />
                     <Kbd aria-hidden className="border-dashed bg-transparent" />
                  </>
               ) : (
                  <span className="truncate text-muted-foreground">Press the new shortcut…</span>
               )}
            </span>
            {recording ? (
               <span className="flex shrink-0 items-center gap-1 text-xs text-muted-foreground">
                  <Kbd className="h-5 min-w-5 px-1 text-[0.7rem]">esc</Kbd>
                  cancel
               </span>
            ) : (
               <span className="shrink-0 rounded border px-1.5 py-0.5 text-[0.7rem] text-muted-foreground">
                  Record
               </span>
            )}
         </button>
         {/* One slot for hint, status and error, and Reset always rendered: no layout shift (ADR 0046). */}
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
                    ? "Hold ⌘, ⌥ or ⌃ (and ⇧ if you like), then press a key."
                    : error
                      ? error
                      : saved
                        ? "Saved."
                        : "Click to record. Another app may already use the shortcut."}
            </span>
            <button
               type="button"
               aria-hidden={!canReset}
               tabIndex={canReset ? undefined : -1}
               className={cn(
                  "shrink-0 select-none text-muted-foreground underline-offset-2 hover:text-foreground hover:underline",
                  !canReset && "invisible",
               )}
               onClick={() => canReset && commit(defaultValue)}
            >
               Reset to {defaultKeys}
            </button>
         </div>
      </div>
   );
}
