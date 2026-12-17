import { errText, saveFile, useStoredValue } from "@harness/api";
import { dataUrl } from "@harness/frontend-kit/artifacts";
import {
   Button,
   cn,
   Dialog,
   DialogContent,
   DialogDescription,
   DialogFooter,
   DialogHeader,
   DialogTitle,
   Input,
   Spinner,
   ToggleGroup,
   ToggleGroupItem,
   Tooltip,
} from "@harness/ui";
import { type ReactNode, useEffect, useId, useRef, useState } from "react";
import { formatBytes } from "../../doc/files";
import {
   clampPadding,
   EXTENSION,
   type ExportOptions,
   effectiveOptions,
   exportOptionsStore,
   type Ground,
   type ImageFormat,
   PADDING_MAX,
   PADDING_PRESETS,
   PADDING_STEP,
   parseHex,
   SCALES,
   type Scale,
   SWATCHES,
   withExtension,
} from "./options";
import {
   copyExport,
   type ExportJob,
   fullBytes,
   type Output,
   outputSize,
   PREVIEW_EDGE,
   render,
} from "./render";

/** How long options rest before the preview is made again, ms. */
const PREVIEW_DELAY = 150;

const FORMATS: { value: ImageFormat; label: string }[] = [
   { value: "png", label: "PNG" },
   { value: "jpeg", label: "JPG" },
   { value: "svg", label: "SVG" },
];
const GROUNDS: { value: Ground; label: string }[] = [
   { value: "theme", label: "Theme" },
   { value: "color", label: "Color" },
   { value: "transparent", label: "Transparent" },
];

/** A light and dark checkerboard behind the preview: transparent parts show. */
const CHECKER: React.CSSProperties = {
   backgroundImage:
      "conic-gradient(var(--muted) 25%, var(--background) 0 50%, var(--muted) 0 75%, var(--background) 0)",
   backgroundSize: "16px 16px",
};

const setOptions = (patch: Partial<ExportOptions>) =>
   void exportOptionsStore.set({ ...exportOptionsStore.get(), ...patch });

type Preview = { url: string; out: Output } | { error: string };

/**
 * The export dialog for `job`: a live preview of the file on the left, its options on the right
 * (kept for all boards), Copy and Save below. `name`: the file name it suggests.
 */
export function ExportDialog({
   job,
   name,
   onClose,
}: {
   job: ExportJob;
   name: string;
   onClose: () => void;
}) {
   const stored = useStoredValue(exportOptionsStore);
   const o = effectiveOptions(stored, !job.svgBlocker);
   const [file, setFile] = useState(name);
   const [preview, setPreview] = useState<Preview | null>(null);
   const [busy, setBusy] = useState(false);
   const [status, setStatus] = useState<{ text: string; error?: boolean } | null>(null);
   const [hex, setHex] = useState(o.color);
   useEffect(() => setHex(o.color), [o.color]);
   // Typed text, set once it is a valid padding (on the grid, in range) or on blur / Enter.
   const [pad, setPad] = useState(String(o.padding));
   useEffect(() => setPad(String(o.padding)), [o.padding]);
   const commitPad = () => {
      const n = clampPadding(Number(pad.trim() || Number.NaN));
      if (n !== null) setOptions({ padding: n });
      setPad(String(n ?? o.padding));
   };
   const saving = useRef(false);
   const [isSaving, setIsSaving] = useState(false);

   // The preview is the file itself, made again once the options rest.
   const key = JSON.stringify(o);
   // biome-ignore lint/correctness/useExhaustiveDependencies: `key` stands for `o`
   useEffect(() => {
      let live = true;
      setBusy(true);
      const t = setTimeout(() => {
         render(job, o, PREVIEW_EDGE)
            .then(async (out) => ({ url: await dataUrl(out.blob), out }))
            .then(
               (p) => live && setPreview(p),
               (e) => live && setPreview({ error: errText(e) }),
            )
            .finally(() => live && setBusy(false));
      }, PREVIEW_DELAY);
      return () => {
         live = false;
         clearTimeout(t);
      };
   }, [job, key]);

   const size = outputSize(job, o);
   const ready = preview && "out" in preview ? fullBytes(preview.out) : null;
   const jpeg = o.format === "jpeg";
   const svg = o.format === "svg";

   const save = async () => {
      if (saving.current) return;
      saving.current = true;
      setIsSaving(true);
      setStatus(null);
      try {
         const out = await render(job, o);
         const where = await saveFile(withExtension(file, o.format), out.blob);
         if (where !== null) onClose();
      } catch (e) {
         setStatus({ text: errText(e), error: true });
      } finally {
         saving.current = false;
         setIsSaving(false);
      }
   };
   const copy = () => {
      setStatus(null);
      copyExport(job, o).then(
         (what) =>
            setStatus({
               text: what === "svg" ? "Copied the SVG as text" : jpeg ? "Copied as PNG" : "Copied",
            }),
         (e) => setStatus({ text: errText(e), error: true }),
      );
   };

   const hint = status?.text ?? (jpeg ? "Copy puts a PNG on the clipboard" : "");
   return (
      <Dialog open onOpenChange={(open) => !open && onClose()}>
         <DialogContent
            className="max-w-[min(56rem,calc(100vw-2rem))] gap-5 select-none"
            onOpenAutoFocus={(e) => {
               // No focus on the file name: typing would replace it. The dialog itself takes focus (keys, Esc).
               e.preventDefault();
               (e.currentTarget as HTMLElement | null)?.focus();
            }}
         >
            <DialogHeader>
               <DialogTitle>{job.title}</DialogTitle>
               <DialogDescription className="sr-only">
                  Export as an image file or copy to the clipboard.
               </DialogDescription>
            </DialogHeader>
            <div className="grid grid-cols-[minmax(0,1fr)_16rem] gap-5">
               <div className="flex min-w-0 flex-col gap-2">
                  <div
                     className="relative min-h-[18rem] flex-1 overflow-hidden rounded-md border"
                     style={CHECKER}
                  >
                     <div className="absolute inset-4 flex items-center justify-center">
                        {preview && "url" in preview && (
                           <img
                              src={preview.url}
                              alt="Preview"
                              className="max-h-full max-w-full object-contain"
                           />
                        )}
                        {preview && "error" in preview && (
                           <p className="max-w-sm text-center text-sm text-destructive select-text">
                              {preview.error}
                           </p>
                        )}
                     </div>
                     <Spinner
                        className={cn(
                           "absolute top-2 right-2 text-muted-foreground",
                           !busy && "invisible",
                        )}
                     />
                  </div>
                  <div className="flex justify-between text-xs text-muted-foreground tabular-nums">
                     <span>
                        {size.width} × {size.height} {svg ? "(vector)" : "px"}
                     </span>
                     <span className={cn(!ready && "invisible")}>
                        {ready
                           ? `${ready.estimated ? "about " : ""}${formatBytes(ready.bytes)}`
                           : "0 B"}
                     </span>
                  </div>
               </div>
               <div className="flex flex-col gap-3.5">
                  <Field label="File name">
                     {(id) => (
                        <div className="flex items-center gap-1.5">
                           <Input
                              id={id}
                              value={file}
                              onChange={(e) => setFile(e.target.value)}
                              onKeyDown={(e) => e.key === "Enter" && void save()}
                              className="h-8"
                           />
                           <span className="w-8 shrink-0 text-xs text-muted-foreground">
                              .{EXTENSION[o.format]}
                           </span>
                        </div>
                     )}
                  </Field>
                  <Field label="Format" hint={job.svgBlocker ?? undefined}>
                     {() => (
                        <ToggleGroup
                           type="single"
                           aria-label="Format"
                           value={o.format}
                           onValueChange={(v) => {
                              const hit = FORMATS.find((f) => f.value === v);
                              if (hit) setOptions({ format: hit.value });
                           }}
                           className="w-full"
                        >
                           {FORMATS.map((f) => {
                              const off = f.value === "svg" && !!job.svgBlocker;
                              const item = (
                                 <ToggleGroupItem
                                    key={f.value}
                                    value={f.value}
                                    disabled={off}
                                    className="flex-1"
                                 >
                                    {f.label}
                                 </ToggleGroupItem>
                              );
                              return off ? (
                                 <Tooltip key={f.value} content={job.svgBlocker}>
                                    <span className="flex h-full flex-1">{item}</span>
                                 </Tooltip>
                              ) : (
                                 item
                              );
                           })}
                        </ToggleGroup>
                     )}
                  </Field>
                  <Field label="Background" hint={jpeg ? "JPG has no transparency" : undefined}>
                     {() => (
                        <div className="flex flex-col gap-2">
                           <ToggleGroup
                              type="single"
                              aria-label="Background"
                              value={o.ground}
                              onValueChange={(v) => {
                                 const hit = GROUNDS.find((g) => g.value === v);
                                 if (hit) setOptions({ ground: hit.value });
                              }}
                              className="w-full"
                           >
                              {GROUNDS.map((g) => (
                                 <ToggleGroupItem
                                    key={g.value}
                                    value={g.value}
                                    disabled={g.value === "transparent" && jpeg}
                                    className="flex-1 px-2"
                                 >
                                    {g.label}
                                 </ToggleGroupItem>
                              ))}
                           </ToggleGroup>
                           <div
                              className={cn(
                                 "flex items-center gap-1.5",
                                 o.ground !== "color" && "opacity-60",
                              )}
                           >
                              {SWATCHES.map((c) => (
                                 <button
                                    key={c}
                                    type="button"
                                    aria-label={c}
                                    onClick={() => setOptions({ ground: "color", color: c })}
                                    className={cn(
                                       "size-6 shrink-0 rounded-full border outline-none focus-visible:ring-2 focus-visible:ring-ring",
                                       o.ground === "color" &&
                                          o.color === c &&
                                          "ring-2 ring-ring ring-offset-1 ring-offset-background",
                                    )}
                                    style={{ background: c }}
                                 />
                              ))}
                              <Input
                                 aria-label="Background color"
                                 value={hex}
                                 onChange={(e) => {
                                    setHex(e.target.value);
                                    const c = parseHex(e.target.value);
                                    if (c) setOptions({ ground: "color", color: c });
                                 }}
                                 onBlur={() => setHex(o.color)}
                                 className="h-7 min-w-0 px-2 font-mono text-xs"
                              />
                           </div>
                        </div>
                     )}
                  </Field>
                  <Field label="Padding">
                     {(id) => (
                        <div className="flex items-center gap-1.5">
                           <ToggleGroup
                              type="single"
                              aria-label="Padding presets"
                              value={String(o.padding)}
                              onValueChange={(v) => {
                                 const n = clampPadding(Number(v));
                                 if (v && n !== null) setOptions({ padding: n });
                              }}
                           >
                              {PADDING_PRESETS.map((p) => (
                                 <ToggleGroupItem key={p} value={String(p)} className="px-2.5">
                                    {p}
                                 </ToggleGroupItem>
                              ))}
                           </ToggleGroup>
                           <Input
                              id={id}
                              type="number"
                              min={0}
                              max={PADDING_MAX}
                              step={PADDING_STEP}
                              value={pad}
                              onChange={(e) => {
                                 setPad(e.target.value);
                                 const v = e.target.valueAsNumber;
                                 if (clampPadding(v) === v) setOptions({ padding: v });
                              }}
                              onBlur={commitPad}
                              onKeyDown={(e) => e.key === "Enter" && commitPad()}
                              className="h-7 min-w-0 px-2 text-xs tabular-nums"
                           />
                        </div>
                     )}
                  </Field>
                  <Field label="Scale" hint={svg ? "SVG has no pixel scale" : undefined}>
                     {() => (
                        <ToggleGroup
                           type="single"
                           aria-label="Scale"
                           value={String(o.scale)}
                           disabled={svg}
                           onValueChange={(v) => {
                              const n = SCALES.find((s) => String(s) === v);
                              if (n) setOptions({ scale: n as Scale });
                           }}
                           className="w-full"
                        >
                           {SCALES.map((s) => (
                              <ToggleGroupItem key={s} value={String(s)} className="flex-1">
                                 {s}×
                              </ToggleGroupItem>
                           ))}
                        </ToggleGroup>
                     )}
                  </Field>
               </div>
            </div>
            <DialogFooter className="items-center sm:justify-between">
               <span
                  className={cn(
                     "min-w-0 flex-1 truncate text-xs",
                     status?.error ? "text-destructive select-text" : "text-muted-foreground",
                     !hint && "invisible",
                  )}
               >
                  {hint || "–"}
               </span>
               <Button variant="outline" onClick={copy}>
                  Copy
               </Button>
               <Button onClick={() => void save()} disabled={isSaving}>
                  Save…
               </Button>
            </DialogFooter>
         </DialogContent>
      </Dialog>
   );
}

/** A labeled option, with a hint line below when there is one. */
function Field({
   label,
   hint,
   children,
}: {
   label: string;
   hint?: string;
   children: (id: string) => ReactNode;
}) {
   const id = useId();
   return (
      <div className="flex flex-col gap-1.5">
         <label htmlFor={id} className="text-xs font-medium text-foreground">
            {label}
         </label>
         {children(id)}
         {hint && <span className="text-[11px] leading-4 text-muted-foreground">{hint}</span>}
      </div>
   );
}
