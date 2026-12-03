import { errText } from "@harness/api";
import { cn } from "@harness/ui";
import { FitAddon } from "@xterm/addon-fit";
import { WebglAddon } from "@xterm/addon-webgl";
import { type ITheme, Terminal } from "@xterm/xterm";
import { useEffect, useRef } from "react";
import "@xterm/xterm/css/xterm.css";
import { onOptionIsMetaChange, readOptionIsMeta } from "./terminalOptions";
import type { TerminalHandle, TerminalViewProps } from "./types";

/** Acknowledge drawn output in batches of this size, or after `ACK_DELAY` (core flow control, ADR 0017). */
const ACK_BATCH = 64 * 1024;
const ACK_DELAY = 100;

/** Any CSS color (oklch etc.) as `rgb()`, which xterm can parse. */
function toRgb(color: string): string {
   const ctx = document.createElement("canvas").getContext("2d", { willReadFrequently: true });
   if (!ctx) return color;
   ctx.fillStyle = color;
   ctx.fillRect(0, 0, 1, 1);
   const [r, g, b, a] = ctx.getImageData(0, 0, 1, 1).data;
   return a === 255 ? `rgb(${r}, ${g}, ${b})` : `rgba(${r}, ${g}, ${b}, ${(a! / 255).toFixed(3)})`;
}

function themeFrom(el: HTMLElement): ITheme {
   const css = getComputedStyle(el);
   const v = (name: string) => toRgb(css.getPropertyValue(name).trim() || "black");
   return {
      background: v("--background"),
      foreground: v("--foreground"),
      cursor: v("--foreground"),
      cursorAccent: v("--background"),
      selectionBackground: toRgb(
         `color-mix(in oklab, ${css.getPropertyValue("--primary").trim() || "gray"} 30%, transparent)`,
      ),
   };
}

/** Font from the host's Appearance (`--terminal-font`, else `--font-mono`; `--terminal-font-size`). */
function fontFrom(el: HTMLElement): { fontFamily: string; fontSize: number } {
   const css = getComputedStyle(el);
   const family =
      css.getPropertyValue("--terminal-font").trim() ||
      css.getPropertyValue("--font-mono").trim() ||
      "ui-monospace, monospace";
   const size = parseFloat(css.getPropertyValue("--terminal-font-size"));
   return { fontFamily: family, fontSize: Number.isFinite(size) && size > 0 ? size : 12 };
}

/** One Terminal tab's xterm, with no panel around it. Stays mounted while hidden so the shell's screen is kept. */
export default function TerminalView({
   api,
   id,
   visible,
   onHandle,
   onActivity,
   onShortcut,
   className,
   scale = 1,
   autoFocus = true,
}: TerminalViewProps) {
   const host = useRef<HTMLDivElement>(null);
   const handle = useRef<TerminalHandle | null>(null);
   const visibleRef = useRef(visible);
   visibleRef.current = visible;
   const scaleRef = useRef(scale);
   scaleRef.current = scale;
   /** Sets the font for `scaleRef` and fits (the effect below calls it when `scale` changes). */
   const rescale = useRef<() => void>(() => {});
   const onShortcutRef = useRef(onShortcut);
   onShortcutRef.current = onShortcut;

   // biome-ignore lint/correctness/useExhaustiveDependencies: one xterm per tab: owners pass stable `onHandle` and `onActivity`
   useEffect(() => {
      const el = host.current!;
      // xterm measures the font once per change: start on the system mono until a web font has loaded (`restyle`).
      const initial = fontFrom(el);
      const t = new Terminal({
         fontSize: initial.fontSize * scaleRef.current,
         fontFamily: document.fonts.check(`${initial.fontSize}px ${initial.fontFamily}`)
            ? initial.fontFamily
            : "ui-monospace, monospace",
         lineHeight: 1.2,
         cursorBlink: true,
         scrollback: 10000,
         minimumContrastRatio: 3,
         macOptionIsMeta: readOptionIsMeta(),
         theme: themeFrom(el),
      });
      const fitAddon = new FitAddon();
      t.loadAddon(fitAddon);
      t.open(el);
      try {
         const webgl = new WebglAddon();
         webgl.onContextLoss(() => webgl.dispose()); // falls back to the DOM renderer
         t.loadAddon(webgl);
      } catch {
         // No WebGL2: the DOM renderer is slower but works.
      }
      const fit = () => {
         if (el.clientWidth > 0 && el.clientHeight > 0) fitAddon.fit();
      };
      fit();

      let disposed = false;
      /** Replays being written: xterm's answers to their queries are dropped. */
      let replaying = 0;
      let unsubscribe: (() => void) | null = null;
      let exited = false;

      // Flow control: tell the core what xterm has drawn.
      let unacked = 0;
      let ackTimer: ReturnType<typeof setTimeout> | null = null;
      const flushAck = () => {
         if (ackTimer) clearTimeout(ackTimer);
         ackTimer = null;
         if (unacked > 0) void api.terminalAck(id, unacked).catch(() => {});
         unacked = 0;
      };
      const drawn = (n: number) => {
         unacked += n;
         if (unacked >= ACK_BATCH) flushAck();
         else ackTimer ??= setTimeout(flushAck, ACK_DELAY);
      };

      // Input in order: IPC calls can overtake each other, so one is in flight at a time and keys typed meanwhile go together.
      let pending = "";
      let sending = false;
      const send = (data: string) => {
         pending += data;
         if (sending) return;
         sending = true;
         const next = (): void => {
            const chunk = pending;
            pending = "";
            if (!chunk || disposed) {
               sending = false;
               return;
            }
            api.terminalInput(id, chunk).then(next, next);
         };
         next();
      };

      // Each attach has a generation, so a killed shell's late exit does not touch the new one.
      let generation = 0;
      const attach = () => {
         const gen = ++generation;
         unsubscribe?.();
         unsubscribe = null;
         exited = false;
         api.terminalAttach(id, t.cols, t.rows, (o) => {
            if (gen !== generation) return;
            if (o instanceof Uint8Array) {
               if (!visibleRef.current) onActivity?.(id);
               t.write(o, () => drawn(o.length));
            } else if ("replay" in o) {
               // Old output holds the shell's old queries (cursor position, modes); xterm's answers
               // would reach the shell as typed text, so they are dropped until the replay is drawn.
               if (!o.replay.length) return;
               replaying++;
               t.write(o.replay, () => replaying--);
            } else {
               exited = true;
               unsubscribe = null;
               t.write(
                  `\r\n\x1b[2m[Process exited${o.exit != null ? ` with code ${o.exit}` : ""}. Press any key to restart.]\x1b[0m\r\n`,
               );
            }
         }).then(
            (off) => (disposed || gen !== generation ? off() : (unsubscribe = off)),
            (e) => t.write(`\x1b[31m${errText(e)}\x1b[0m\r\n`),
         );
      };
      const restart = () => {
         t.reset();
         attach();
      };
      handle.current = { fit, restart, focus: () => t.focus(), blur: () => t.blur() };
      onHandle?.(id, handle.current);
      attach();

      // macOS text editing keys as shell input, as VS Code's terminal sends them: Option+Left/Right word, Cmd+Left/Right line
      // (xterm itself sends `ESC[1;3D`, which shells do not bind, and nothing for Cmd).
      const editKeys: Record<string, string> = {
         "alt+ArrowLeft": "\x1bb",
         "alt+ArrowRight": "\x1bf",
         "meta+ArrowLeft": "\x01",
         "meta+ArrowRight": "\x05",
      };

      // Tab shortcuts while this Terminal has focus (Cmd+T new, Cmd+W close, Cmd+1..9 switch).
      t.attachCustomKeyEventHandler((e) => {
         const mods =
            e.ctrlKey || e.shiftKey || (e.altKey && e.metaKey)
               ? null
               : e.altKey
                 ? "alt"
                 : e.metaKey
                   ? "meta"
                   : null;
         const seq = mods && editKeys[`${mods}+${e.key}`];
         if (seq) {
            if (e.type === "keydown") {
               e.preventDefault();
               t.input(seq);
            }
            return false;
         }
         if (!onShortcutRef.current || !e.metaKey || e.ctrlKey || e.altKey || e.shiftKey)
            return true;
         const key = /^[1-9]$/.test(e.key)
            ? Number(e.key)
            : e.key === "t" || e.key === "w"
              ? e.key
              : null;
         if (key === null) return true;
         if (e.type === "keydown") {
            e.preventDefault();
            onShortcutRef.current?.(key);
         }
         return false;
      });

      const subs = [
         t.onData((d) => (replaying ? undefined : exited ? restart() : send(d))),
         t.onResize(({ cols, rows }) => void api.terminalResize(id, cols, rows).catch(() => {})),
      ];
      let frame = 0;
      const ro = new ResizeObserver(() => {
         cancelAnimationFrame(frame);
         frame = requestAnimationFrame(fit);
      });
      ro.observe(el);
      // Appearance changes set tokens on <html>. A web font is measured only once loaded, so wait for it.
      // The font size is the Appearance's times `scale` (see `TerminalViewProps.scale`).
      let baseSize = initial.fontSize;
      const restyle = () => {
         t.options.theme = themeFrom(el);
         const font = fontFrom(el);
         const size = font.fontSize * scaleRef.current;
         if (font.fontFamily === t.options.fontFamily && size === t.options.fontSize) return;
         void document.fonts
            .load(`${font.fontSize}px ${font.fontFamily}`)
            .catch(() => {})
            .then(() => {
               if (disposed) return;
               baseSize = font.fontSize;
               t.options.fontFamily = font.fontFamily;
               t.options.fontSize = baseSize * scaleRef.current;
               fit();
            });
      };
      rescale.current = () => {
         const size = baseSize * scaleRef.current;
         if (t.options.fontSize !== size) t.options.fontSize = size;
         fit();
      };
      restyle();
      const mo = new MutationObserver(restyle);
      mo.observe(document.documentElement, {
         attributes: true,
         attributeFilter: ["class", "style", "data-theme"],
      });
      const offOptionIsMeta = onOptionIsMetaChange(
         () => (t.options.macOptionIsMeta = readOptionIsMeta()),
      );

      return () => {
         disposed = true;
         offOptionIsMeta();
         flushAck();
         subs.forEach((s) => s.dispose());
         ro.disconnect();
         mo.disconnect();
         cancelAnimationFrame(frame);
         unsubscribe?.();
         onHandle?.(id, null);
         handle.current = null;
         t.dispose();
      };
   }, [api, id]);

   // biome-ignore lint/correctness/useExhaustiveDependencies: on show only, not when `autoFocus` changes
   useEffect(() => {
      if (!visible || !handle.current) return;
      handle.current.fit();
      if (autoFocus) handle.current.focus();
   }, [visible]);

   // biome-ignore lint/correctness/useExhaustiveDependencies: `rescale` reads the new `scale`
   useEffect(() => rescale.current(), [scale]);

   return (
      <div
         className={cn(
            className ?? "absolute inset-0 py-1 pl-2",
            !visible && "pointer-events-none invisible",
         )}
      >
         <div
            ref={host}
            className="h-full w-full"
            style={
               scale === 1
                  ? undefined
                  : {
                       width: `${scale * 100}%`,
                       height: `${scale * 100}%`,
                       transform: `scale(${1 / scale})`,
                       transformOrigin: "0 0",
                    }
            }
         />
      </div>
   );
}
