import type { HarnessClient, VoiceSettings, VoiceState } from "@harness/api";
import { errText } from "@harness/api";
import { refreshVoice } from "@harness/frontend-kit/voice";
import {
   Button,
   Select,
   SelectContent,
   SelectItem,
   SelectTrigger,
   SelectValue,
   Switch,
   Textarea,
} from "@harness/ui";
import { type ReactNode, useCallback, useEffect, useRef, useState } from "react";
import { megabytes, percentOf } from "../command-overlay/semantic";
import { SectionHeader } from "./SectionHeader";
import { SAVE_GRACE_MS } from "./SemanticSearchSection";
import { ShortcutRecorder } from "./ShortcutRecorder";

/** Read the state again this often while it downloads. */
const POLL_MS = 1000;
/** The helper's size on top of `VoiceStatus.download_bytes` (the models). */
const HELPER_BYTES = 30_000_000;
/** Shown before the first status read. */
const DEFAULT_DOWNLOAD = 670_000_000;

/** Defaults of the core (`VoiceSettings`): fields a file leaves out take these. */
export const VOICE_DEFAULTS = {
   enabled: false,
   keep_audio_days: 30,
   vad_silence_ms: 700,
   hold_key: null,
   words: [],
} as const satisfies Required<VoiceSettings>;

const KEEP_DAYS = [7, 30, 90, 365];
const SILENCE_MS = [500, 700, 1000, 1500];
/** Select value of "keep audio forever" (`keep_audio_days: null`). */
const FOREVER = "forever";

const daysLabel = (d: number) => (d === 365 ? "1 year" : d === 1 ? "1 day" : `${d} days`);

/** The stored settings with the core's defaults for missing fields. */
export function voiceSettings(raw: unknown): Required<VoiceSettings> {
   const v = (raw ?? {}) as VoiceSettings;
   return {
      enabled: v.enabled ?? VOICE_DEFAULTS.enabled,
      keep_audio_days:
         v.keep_audio_days === undefined ? VOICE_DEFAULTS.keep_audio_days : v.keep_audio_days,
      vad_silence_ms: v.vad_silence_ms ?? VOICE_DEFAULTS.vad_silence_ms,
      hold_key: v.hold_key ?? null,
      words: v.words ?? [],
   };
}

/** The word list from the field: one per line (commas split too), trimmed, no empty ones or repeats. */
export function parseWords(text: string): string[] {
   const seen = new Set<string>();
   return text
      .split(/[\n,]/)
      .map((w) => w.trim())
      .filter((w) => w && !seen.has(w.toLowerCase()) && seen.add(w.toLowerCase()));
}

const busyState = (s: VoiceState | null) => s?.type === "Downloading";

/**
 * Settings > Voice (ADR 0047): voice input in a Session's prompt box. One switch, saved as the `voice` app
 * setting; on, the host downloads a helper and the speech models once (the state line shows how far). Below:
 * how long audio is kept, the silence that ends a sentence, the hold-to-talk key and the user's words.
 */
export function VoicePanel({ client }: { client: HarnessClient }) {
   const [settings, setSettings] = useState<Required<VoiceSettings> | null>(null);
   const [state, setState] = useState<VoiceState | null>(null);
   const [download, setDownload] = useState(DEFAULT_DOWNLOAD);
   const [error, setError] = useState<string | null>(null);
   const [busy, setBusy] = useState(false);
   const [removed, setRemoved] = useState(false);
   const savedOn = useRef(0);
   const read = useCallback(
      () =>
         client.getVoiceStatus().then(
            (s) => {
               setState(s.state);
               if (s.download_bytes > 0) setDownload(s.download_bytes);
            },
            (e) => setError(errText(e)),
         ),
      [client],
   );
   useEffect(() => {
      let live = true;
      client.getAppSetting("voice").then(
         (v) => live && setSettings(voiceSettings(v)),
         (e) => live && setError(errText(e)),
      );
      void read();
      return () => {
         live = false;
      };
   }, [client, read]);
   useEffect(() => {
      const starting =
         settings?.enabled === true &&
         (state?.type === "Off" || state?.type === "Failed") &&
         Date.now() - savedOn.current < SAVE_GRACE_MS;
      if (!busyState(state) && !starting) return;
      const t = setTimeout(() => void read(), POLL_MS);
      return () => clearTimeout(t);
   }, [state, read, settings]);

   const save = async (patch: Partial<VoiceSettings>) => {
      if (!settings) return false;
      const before = settings;
      const next = { ...settings, ...patch };
      setSettings(next);
      setError(null);
      setRemoved(false);
      setBusy(true);
      try {
         await client.setAppSetting("voice", next satisfies VoiceSettings);
         if (patch.enabled) savedOn.current = Date.now();
         await read();
         void refreshVoice();
         return true;
      } catch (e) {
         setSettings(before);
         setError(errText(e));
         return false;
      } finally {
         setBusy(false);
      }
   };

   const removeDownloads = async () => {
      // The host removes them only while voice input is off.
      if (!(await save({ enabled: false }))) return;
      setBusy(true);
      try {
         await client.removeVoiceDownloads();
         setRemoved(true);
      } catch (e) {
         setError(errText(e));
      } finally {
         setBusy(false);
      }
   };

   const unsupported = state?.type === "Unsupported";
   const on = settings?.enabled === true;
   return (
      <div className="grid gap-6">
         <SectionHeader
            title="Voice"
            description="Talk to the Agent in a Session's prompt box. The text goes into the box, and you send it."
         />
         <div className="grid gap-3 text-sm">
            <div className="flex items-start gap-4">
               <label htmlFor="voice-input" className="grid flex-1 gap-1">
                  <span className="font-medium">Voice input</span>
                  <span className="text-muted-foreground">
                     Turning this on downloads a helper and the Parakeet TDT v3 speech model (about{" "}
                     {megabytes(download + HELPER_BYTES)} MB) once. Speech turns into text on this
                     Mac: no audio leaves it. Needs a Mac with Apple Silicon.
                  </span>
               </label>
               <Switch
                  id="voice-input"
                  aria-label="Voice input"
                  checked={on}
                  disabled={!settings || busy || (unsupported && !on)}
                  onCheckedChange={(v) => void save({ enabled: v })}
               />
            </div>
            {unsupported && (
               <span className="text-muted-foreground">
                  Voice input is not available on this Mac. It needs Apple Silicon.
               </span>
            )}
            {on && state && !unsupported && (
               <StateLine
                  state={state}
                  busy={busy}
                  onCancel={() => void save({ enabled: false })}
                  onRetry={() => void save({ enabled: true })}
                  onRemove={() => void removeDownloads()}
               />
            )}
            {removed && !on && <span className="text-muted-foreground">Downloads removed.</span>}
            {error && (
               <span role="alert" className="select-text text-destructive">
                  {error}
               </span>
            )}
         </div>
         {settings && !unsupported && <Options settings={settings} disabled={busy} onSave={save} />}
      </div>
   );
}

function Options({
   settings,
   disabled,
   onSave,
}: {
   settings: Required<VoiceSettings>;
   disabled: boolean;
   onSave: (patch: Partial<VoiceSettings>) => Promise<boolean>;
}) {
   const keep = settings.keep_audio_days;
   const keepDays = keep === null || KEEP_DAYS.includes(keep) ? KEEP_DAYS : [...KEEP_DAYS, keep];
   const silence = SILENCE_MS.includes(settings.vad_silence_ms)
      ? SILENCE_MS
      : [...SILENCE_MS, settings.vad_silence_ms].sort((a, b) => a - b);
   return (
      <div className="grid max-w-lg grid-cols-1 gap-5 text-sm">
         <div className="grid gap-1.5">
            <span className="text-muted-foreground">Keep audio</span>
            <Select
               value={keep === null ? FOREVER : String(keep)}
               disabled={disabled}
               onValueChange={(v) =>
                  void onSave({ keep_audio_days: v === FOREVER ? null : Number(v) })
               }
            >
               <SelectTrigger aria-label="Keep audio" className="w-full">
                  <SelectValue />
               </SelectTrigger>
               <SelectContent>
                  {keepDays.map((d) => (
                     <SelectItem key={d} value={String(d)}>
                        {daysLabel(d)}
                     </SelectItem>
                  ))}
                  <SelectItem value={FOREVER}>Forever</SelectItem>
               </SelectContent>
            </Select>
            <span className="text-xs text-muted-foreground">
               Each recording's audio is kept in its Session for debugging, then deleted. The text
               and the timeline stay.
            </span>
         </div>
         <div className="grid gap-1.5">
            <span className="text-muted-foreground">Pause that ends a sentence</span>
            <Select
               value={String(settings.vad_silence_ms)}
               disabled={disabled}
               onValueChange={(v) => void onSave({ vad_silence_ms: Number(v) })}
            >
               <SelectTrigger aria-label="Pause that ends a sentence" className="w-full">
                  <SelectValue />
               </SelectTrigger>
               <SelectContent>
                  {silence.map((ms) => (
                     <SelectItem key={ms} value={String(ms)}>
                        {ms >= 1000 ? `${ms / 1000} s` : `${ms} ms`}
                     </SelectItem>
                  ))}
               </SelectContent>
            </Select>
            <span className="text-xs text-muted-foreground">
               Longer: you can stop to think without the sentence ending. Shorter: text shows
               sooner.
            </span>
         </div>
         <HoldKeyField value={settings.hold_key} disabled={disabled} onSave={onSave} />
         <WordsField value={settings.words} disabled={disabled} onSave={onSave} />
      </div>
   );
}

/** Names and terms the speech model gets wrong. Saved when the field loses focus. */
function WordsField({
   value,
   disabled,
   onSave,
}: {
   value: readonly string[];
   disabled: boolean;
   onSave: (patch: Partial<VoiceSettings>) => Promise<boolean>;
}) {
   const stored = value.join("\n");
   const [text, setText] = useState(stored);
   useEffect(() => setText(stored), [stored]);
   return (
      <div className="grid gap-1.5">
         <span className="select-none text-muted-foreground">Your words</span>
         <Textarea
            aria-label="Your words"
            rows={4}
            placeholder={"Turso\nSupabase"}
            disabled={disabled}
            value={text}
            onChange={(e) => setText(e.target.value)}
            onBlur={() => {
               const words = parseWords(text);
               if (words.join("\n") !== stored) void onSave({ words });
               else setText(stored);
            }}
         />
         <span className="text-xs text-muted-foreground">
            Names and terms the mic often gets wrong, one per line. Voice input prefers them, and a
            word that sounds close becomes yours ("Tirso" → "Turso").
         </span>
      </div>
   );
}

function HoldKeyField({
   value,
   disabled,
   onSave,
}: {
   value: string | null;
   disabled: boolean;
   onSave: (patch: Partial<VoiceSettings>) => Promise<boolean>;
}) {
   return (
      <div className="grid gap-1.5">
         <span className="select-none text-muted-foreground">Hold-to-talk key</span>
         <ShortcutRecorder
            aria-label="Hold-to-talk key"
            mode="hold"
            clearable
            disabled={disabled}
            value={value}
            hint="Hold it to talk, let go to stop. Works in the focused prompt box, else the main one."
            onChange={async (hold_key) => {
               if (!(await onSave({ hold_key }))) throw new Error("not saved");
            }}
         />
      </div>
   );
}

function StateLine({
   state,
   busy,
   onCancel,
   onRetry,
   onRemove,
}: {
   state: VoiceState;
   busy: boolean;
   onCancel: () => void;
   onRetry: () => void;
   onRemove: () => void;
}) {
   const action = (label: string, onClick: () => void) => (
      <Button size="sm" variant="outline" disabled={busy} onClick={onClick}>
         {label}
      </Button>
   );
   const line = (text: string, button?: ReactNode) => (
      <div className="flex min-h-8 items-center gap-3">
         <span className="flex-1 tabular-nums text-muted-foreground">{text}</span>
         {button}
      </div>
   );
   switch (state.type) {
      case "Off":
      case "Unsupported":
         return line("Starting…");
      case "Downloading":
         return (
            <div className="grid gap-2">
               <div className="h-1.5 overflow-hidden rounded-full bg-muted">
                  <div
                     className="h-full bg-foreground/60 transition-[width]"
                     style={{ width: `${percentOf(state.done, state.total)}%` }}
                  />
               </div>
               {line(
                  `Downloading helper and models · ${megabytes(state.done)} / ${megabytes(state.total)} MB`,
                  action("Cancel", onCancel),
               )}
            </div>
         );
      case "Ready":
         return line(
            "Ready. Click the mic in a prompt box to talk.",
            action("Remove downloads", onRemove),
         );
      case "Failed":
         return (
            <div className="flex min-h-8 items-center gap-3">
               <span role="alert" className="flex-1 select-text text-destructive">
                  {state.error}
               </span>
               {action("Retry", onRetry)}
               {action("Remove downloads", onRemove)}
            </div>
         );
   }
}
