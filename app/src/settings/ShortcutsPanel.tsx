import {
   canon,
   errText,
   type HarnessClient,
   inTauri,
   SHORTCUT_IDS,
   type ShortcutGroup,
   type ShortcutId,
   saveShortcut,
   shortcutBinding,
   shortcutChanged,
   shortcutDef,
   shortcutUsing,
   useShortcutsVersion,
   type VoiceSettings,
   watchShortcuts,
} from "@harness/api";
import { refreshVoice } from "@harness/frontend-kit/voice";
import { Badge, Button, cn, Input, KbdGroup, ToggleGroup, ToggleGroupItem } from "@harness/ui";
import { Lock, RotateCcw } from "lucide-react";
import { Fragment, useEffect, useMemo, useState } from "react";
import { getOverlaySettings, type OverlayConfig, setOverlaySettings } from "../overlay/overlayHost";
import { SectionHeader } from "./SectionHeader";
import { type RecorderStatus, recorderKeys, ShortcutRecorder } from "./ShortcutRecorder";
import { voiceSettings } from "./VoicePanel";

/** The Quick overlay shortcut the core ships with. */
const OVERLAY_DEFAULT = "Alt+Space";

type Filter = "all" | "changed" | "unset";
type RowGroup = "global" | "voice" | ShortcutGroup;

const GROUPS: { id: RowGroup; title: string }[] = [
   { id: "global", title: "Global" },
   { id: "voice", title: "Voice" },
   { id: "app", title: "App" },
   { id: "session", title: "Session" },
   { id: "canvas", title: "Canvas text" },
];

type Row = {
   key: string;
   group: RowGroup;
   label: string;
   hint?: string;
   badge?: string;
   /** The binding; null: no key. */
   value: string | null;
   def: string | null;
   changed: boolean;
   /** A key that cannot be changed here (alternatives). */
   fixed?: string[][];
   mode: "global" | "hold" | "app";
   disabled?: boolean;
   /** Replaces the hint, e.g. why the row is disabled. */
   note?: string;
   error?: string | null;
   /** The catalog id: its keys are checked for conflicts. */
   id?: ShortcutId;
   save?: (value: string | null) => Promise<void>;
};

const spoken = (v: string | null) => (v ? recorderKeys(v).join("") : "Not set");

/** Settings > Keyboard shortcuts: every shortcut in one list, each rebindable in place. */
export function ShortcutsPanel({ client }: { client: HarnessClient }) {
   const version = useShortcutsVersion();
   const [filter, setFilter] = useState<Filter>("all");
   const [query, setQuery] = useState("");
   const [overlay, setOverlay] = useState<{ settings: OverlayConfig; error: string | null } | null>(
      null,
   );
   const [voice, setVoice] = useState<Required<VoiceSettings> | null>(null);
   const desktop = inTauri();

   useEffect(() => watchShortcuts(client), [client]);
   useEffect(() => {
      if (!desktop) return;
      let live = true;
      getOverlaySettings().then(
         (st) => live && setOverlay({ settings: st.settings, error: st.shortcut_error }),
         () => {}, // the row stays disabled
      );
      return () => {
         live = false;
      };
   }, [desktop]);
   useEffect(() => {
      let live = true;
      client.getAppSetting("voice").then(
         (v) => live && setVoice(voiceSettings(v)),
         () => {},
      );
      return () => {
         live = false;
      };
   }, [client]);

   // biome-ignore lint/correctness/useExhaustiveDependencies: `version` is the store's change counter.
   const rows = useMemo<Row[]>(() => {
      const out: Row[] = [
         {
            key: "overlay",
            group: "global",
            label: "Open Quick overlay",
            badge: "Global",
            value: overlay?.settings.shortcut ?? OVERLAY_DEFAULT,
            def: OVERLAY_DEFAULT,
            changed: !!overlay && canon(overlay.settings.shortcut) !== canon(OVERLAY_DEFAULT),
            mode: "global",
            disabled: !overlay,
            note: desktop ? undefined : "Only in the desktop app.",
            error: overlay?.error ?? null,
            save: async (shortcut) => {
               if (!overlay) return;
               try {
                  const st = await setOverlaySettings({
                     ...overlay.settings,
                     shortcut: shortcut ?? OVERLAY_DEFAULT,
                  });
                  setOverlay({ settings: st.settings, error: null });
               } catch (e) {
                  setOverlay({ ...overlay, error: errText(e) });
                  throw e;
               }
            },
         },
         {
            key: "hold",
            group: "voice",
            label: "Hold to talk",
            badge: "Hold",
            hint: "Hold it to talk, let go to stop",
            value: voice?.hold_key ?? null,
            def: null,
            changed: !!voice?.hold_key,
            mode: "hold",
            disabled: !voice,
            save: async (hold_key) => {
               if (!voice) return;
               await client.setAppSetting("voice", {
                  ...voice,
                  hold_key,
               } satisfies VoiceSettings);
               setVoice({ ...voice, hold_key });
               void refreshVoice();
            },
         },
      ];
      for (const id of SHORTCUT_IDS) {
         const def = shortcutDef(id);
         out.push({
            key: id,
            id,
            group: def.group,
            label: def.label,
            hint: def.hint,
            value: shortcutBinding(id),
            def: def.default,
            changed: shortcutChanged(id),
            fixed: def.fixed,
            mode: "app",
            save: (v) => saveShortcut(client, id, v),
         });
      }
      return out;
   }, [client, overlay, voice, desktop, version]);

   const counts = {
      all: rows.length,
      changed: rows.filter((r) => r.changed).length,
      unset: rows.filter((r) => !r.fixed && !r.value).length,
   };
   const q = query.trim().toLowerCase();
   const held = useMemo<Held[]>(
      () => rows.filter((r) => !r.id).map((r) => ({ key: r.key, label: r.label, value: r.value })),
      [rows],
   );
   const shown = rows.filter(
      (r) =>
         r.label.toLowerCase().includes(q) &&
         (filter === "all" || (filter === "changed" ? r.changed : !r.fixed && !r.value)),
   );

   return (
      <div>
         <SectionHeader
            title="Keyboard shortcuts"
            description="Click a shortcut, then press the new keys. It saves at once; Escape cancels. Global shortcuts work in any app, the rest only while Harness is in front."
         />
         <div className="mb-4 flex items-center gap-3">
            <Input
               className="h-8 min-w-0 flex-1"
               aria-label="Search shortcuts"
               placeholder="Search shortcuts by name"
               value={query}
               onChange={(e) => setQuery(e.target.value)}
            />
            <ToggleGroup
               type="single"
               className="h-8"
               aria-label="Filter shortcuts"
               value={filter}
               onValueChange={(v) => v && setFilter(v as Filter)}
            >
               {(
                  [
                     ["all", "All"],
                     ["changed", "Changed"],
                     ["unset", "Not set"],
                  ] as const
               ).map(([id, text]) => (
                  <ToggleGroupItem key={id} value={id} aria-label={text}>
                     {text}
                     <span className="tabular-nums opacity-60">{counts[id]}</span>
                  </ToggleGroupItem>
               ))}
            </ToggleGroup>
         </div>
         {shown.length === 0 && (
            <p className="select-none py-6 text-center text-sm text-muted-foreground">
               No shortcuts match.
            </p>
         )}
         {GROUPS.map((g) => {
            const list = shown.filter((r) => r.group === g.id);
            if (list.length === 0) return null;
            return (
               <section key={g.id} className="mb-5" aria-label={g.title}>
                  <h3 className="select-none border-b pb-1.5 text-xs font-medium text-muted-foreground">
                     {g.title}
                  </h3>
                  <div className="flex flex-col divide-y">
                     {list.map((r) => (
                        <ShortcutRow key={r.key} row={r} client={client} held={held} />
                     ))}
                  </div>
               </section>
            );
         })}
      </div>
   );
}

/** A key held by a row outside the catalog (the overlay's, the hold key): checked for conflicts too. */
type Held = { key: string; label: string; value: string | null };

function ShortcutRow({
   row,
   client,
   held,
}: {
   row: Row;
   client: HarnessClient;
   held: readonly Held[];
}) {
   const [status, setStatus] = useState<RecorderStatus>({
      recording: false,
      problem: null,
      saved: false,
   });
   /** `other`: the catalog entry that has the key and may give it up (Replace); null: it can't (fixed, overlay, hold). */
   const [conflict, setConflict] = useState<{
      value: string | null;
      label: string;
      other: ShortcutId | null;
   } | null>(null);
   const [failed, setFailed] = useState<string | null>(null);

   /** True when another shortcut has `value`: the row asks before it saves. */
   const takenBy = (value: string | null): boolean => {
      if (!value) return false;
      const other = shortcutUsing(value, row.id);
      if (other) {
         const def = shortcutDef(other);
         setConflict({ value, label: def.label, other: def.fixed ? null : other });
         return true;
      }
      const h = held.find((x) => x.key !== row.key && x.value && canon(x.value) === canon(value));
      if (h) setConflict({ value, label: h.label, other: null });
      return !!h;
   };
   const save = (value: string | null) => {
      setFailed(null);
      setConflict(null);
      return (row.save?.(value) ?? Promise.resolve()).catch((e) => {
         setFailed(errText(e));
         throw e;
      });
   };
   const reset = () => {
      if (!takenBy(row.def)) void save(row.def).catch(() => {});
   };
   const replace = async () => {
      if (!conflict) return;
      const { value, other } = conflict;
      if (!other) return;
      setConflict(null);
      try {
         await saveShortcut(client, other, null);
         await save(value);
      } catch {}
   };

   const resetLabel = `Reset to ${spoken(row.def)}`;
   const line = conflict ? null : failed ? failed : row.error;
   const text = conflict
      ? `${spoken(conflict.value)} is used by ${conflict.label}.${conflict.other ? "" : " Pick another key."}`
      : status.problem
        ? status.problem
        : line
          ? line
          : status.recording
            ? "Press the new keys…"
            : status.saved
              ? "Saved."
              : (row.note ?? row.hint ?? "");
   const isError = !conflict && (!!status.problem || !!line);
   const fixedKeys = row.fixed;
   return (
      <div className="flex items-center gap-3 py-2">
         <div className="min-w-0 flex-1">
            <div className="flex select-none items-center gap-2 text-sm font-medium">
               <span className="truncate">{row.label}</span>
               {row.badge && (
                  <Badge variant="secondary" className="px-1.5 py-0 text-[0.65rem]">
                     {row.badge}
                  </Badge>
               )}
            </div>
            {/* Hint, status, error and the conflict question share one slot: no layout shift (ADR 0046). */}
            <div className="flex h-5 items-center gap-2 text-xs">
               <span
                  role="status"
                  aria-live="polite"
                  className={cn(
                     "min-w-0 truncate",
                     isError ? "select-text text-destructive" : "select-none text-muted-foreground",
                     !isError &&
                        status.saved &&
                        !row.note &&
                        "text-emerald-700 dark:text-emerald-400",
                  )}
               >
                  {text || "\u00a0"}
               </span>
               {conflict && (
                  <>
                     {conflict.other && (
                        <Button
                           size="sm"
                           variant="outline"
                           className="h-5 px-2 text-xs"
                           onClick={() => void replace()}
                        >
                           Replace
                        </Button>
                     )}
                     <Button
                        size="sm"
                        variant="ghost"
                        className="h-5 px-2 text-xs"
                        onClick={() => setConflict(null)}
                     >
                        Cancel
                     </Button>
                  </>
               )}
            </div>
         </div>
         <Button
            variant="ghost"
            size="icon"
            className={cn("size-7 shrink-0", !(row.changed && !fixedKeys) && "invisible")}
            aria-label={resetLabel}
            aria-hidden={!row.changed || !!fixedKeys}
            tabIndex={row.changed && !fixedKeys ? undefined : -1}
            onClick={reset}
         >
            <RotateCcw className="size-3.5" />
         </Button>
         <div className="w-[232px] shrink-0">
            {fixedKeys ? (
               <div className="flex h-8 items-center gap-2 px-2">
                  <span className="flex min-w-0 flex-1 items-center gap-1.5">
                     {fixedKeys.map((keys, i) => (
                        // biome-ignore lint/suspicious/noArrayIndexKey: a fixed list.
                        <Fragment key={i}>
                           {i > 0 && <span className="text-xs text-muted-foreground">or</span>}
                           <KbdGroup keys={keys} />
                        </Fragment>
                     ))}
                  </span>
                  <span className="flex shrink-0 select-none items-center gap-1 text-[0.7rem] text-muted-foreground">
                     <Lock className="size-3" aria-hidden />
                     Fixed
                  </span>
               </div>
            ) : (
               <ShortcutRecorder
                  variant="compact"
                  aria-label={row.label}
                  mode={row.mode}
                  disabled={row.disabled}
                  value={row.value}
                  error={failed ?? row.error ?? null}
                  onStatus={setStatus}
                  onRecorded={takenBy}
                  onChange={save}
               />
            )}
         </div>
      </div>
   );
}
