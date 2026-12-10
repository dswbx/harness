import { Channel, convertFileSrc, invoke } from "@tauri-apps/api/core";
import { toCommandError } from "../errors";
import type {
   AppEvent,
   Command,
   CommandResult,
   Event,
   LogPage,
   SessionMessage,
   VoiceLabel,
   VoiceLive,
   VoiceSurface,
} from "../generated";
import { withRetry } from "./retry";

export type Unsubscribe = () => void;

/**
 * Terminal output (ADR 0017): first `replay` (once, may be empty: earlier output to redraw, whose
 * terminal queries must not be answered), then live bytes, then the shell's end.
 */
export type TerminalOutput = Uint8Array | { replay: Uint8Array } | { exit: number | null };

/** What a Voice Recording starts with (ADR 0044). */
export type VoiceStartOptions = {
   /** The Thread the user speaks to. Default: the Main Thread. */
   threadId?: string | null;
   surface: VoiceSurface;
   /** Words on screen the speech model should prefer (board labels, file names). */
   hotwords?: string[];
   /** Labels on screen when the recording starts, kept in the Voice Bundle. */
   labels?: VoiceLabel[];
};

/** Boundary between the UI and the Rust core (ADR 0001): Commands, Session Logs, AppEvents, and the Terminal byte stream. */
export interface Transport {
   execute(cmd: Command): Promise<CommandResult>;
   /**
    * One page of the Session Log (ADR 0029): the Events with `fromSeq <= seq < end`, oldest first,
    * within the core's page limits but at least one while any is left. `end` is `toSeq`, else the
    * `seq` the next Event gets. A View opening a Session reads up to the `end` of its first page,
    * one page at a time, and subscribes from that `end`.
    */
   readLogPage(sessionId: string, fromSeq: number, toSeq: number | null): Promise<LogPage>;
   /**
    * Replays the Session Log from `fromSeq`, then streams live. When the core drops the
    * subscription because this View fell too far behind it calls `onLagged` once and sends
    * nothing more: subscribe again (see `subscribeResilient`).
    */
   subscribe(
      sessionId: string,
      fromSeq: number,
      onEvent: (e: Event) => void,
      onLagged?: () => void,
   ): Promise<Unsubscribe>;
   /** Harness-wide notifications (session list, attention, agents). Live only, no replay. */
   subscribeApp(onEvent: (e: AppEvent) => void): Promise<Unsubscribe>;
   /** A Terminal tab of the Session (shell started if none runs): its replay buffer, then live output. Input, resize and acks are Commands. */
   attachTerminal(
      sessionId: string,
      terminalId: number,
      cols: number,
      rows: number,
      onOutput: (o: TerminalOutput) => void,
   ): Promise<Unsubscribe>;
   /**
    * Starts a Voice Recording in the Session (ADR 0044) and returns its id. Live text comes on
    * `onLive` until `VoiceStop`, `VoiceCancel` or `VoiceDiscard` ends it, or the window reloads (the
    * host then cancels it). Fails (`unavailable`) while voice input is off or not ready. Missing:
    * this transport has no voice input.
    */
   voiceStart?(
      sessionId: string,
      opts: VoiceStartOptions,
      onLive: (l: VoiceLive) => void,
   ): Promise<string>;
   /**
    * Audio of a running recording: 16 kHz mono PCM, signed 16-bit little-endian. `firstSample`: the
    * index of its first sample since the recording started. The core fills a gap with silence and
    * drops an overlap.
    */
   voiceAudio?(recordingId: string, firstSample: number, pcm: Uint8Array): Promise<void>;
}

/**
 * Subscribes to a Session Log and keeps the stream whole: when the core drops this View for
 * lagging, it subscribes again from the next `seq` it has not seen, so the UI catches up on its
 * own with no gaps and no duplicates. A failed open (the first one too) is tried again with a
 * growing delay. Resolves with an unsubscribe function once the first open succeeded; rejects
 * when it still fails after the retries. When `signal` aborts first, it stops trying and resolves
 * (nothing is open then).
 */
export async function subscribeResilient(
   transport: Transport,
   sessionId: string,
   fromSeq: number,
   onEvent: (e: Event) => void,
   { retryMs = 250, signal }: { retryMs?: number; signal?: AbortSignal } = {},
): Promise<Unsubscribe> {
   let next = fromSeq;
   const stop = new AbortController();
   if (signal?.aborted) stop.abort();
   else signal?.addEventListener("abort", () => stop.abort(), { once: true });
   const stopped = () => stop.signal.aborted;
   let off: Unsubscribe | null = null;
   // Opens can resolve out of order: a handle of an older open is closed as soon as it arrives.
   let generation = 0;
   const open = async (): Promise<void> => {
      const mine = ++generation;
      const handle = await transport.subscribe(
         sessionId,
         next,
         (e) => {
            // A late Event of a dropped subscription, or a replay overlap: already delivered.
            if (stopped() || mine !== generation || e.seq < next) return;
            next = e.seq + 1;
            onEvent(e);
         },
         () => {
            if (stopped() || mine !== generation) return;
            off?.();
            off = null;
            withRetry(open, stop.signal, retryMs).catch((err) => {
               if (!stopped()) console.error("could not resubscribe to the Session Log", err);
            });
         },
      );
      if (stopped() || mine !== generation) handle();
      else off = handle;
   };
   const unsubscribe = () => {
      stop.abort();
      off?.();
      off = null;
   };
   try {
      await withRetry(open, stop.signal, retryMs);
   } catch (err) {
      if (!stopped()) throw err;
   }
   return unsubscribe;
}

export function inTauri(): boolean {
   return typeof window !== "undefined" && "__TAURI_INTERNALS__" in window;
}

/**
 * Where an Html frame loads in Tauri: a document of its own with its own CSP (harness-tauri `frame_response`).
 * A `srcdoc` frame inherits the app's CSP, which blocks its scripts. `null` outside Tauri: `srcdoc` works there.
 */
export function htmlFrameUrl(): string | null {
   return inTauri() ? convertFileSrc("", "harness-frame") : null;
}

/**
 * One core `subscribe_app` channel per page, fanned out to all listeners: the core has no explicit
 * unsubscribe (its sink lives until the webview closes), so opening one per call would leak sinks.
 * A failed open is not cached: the next call retries.
 */
export function createAppSubscriber(): Transport["subscribeApp"] {
   const listeners = new Set<(e: AppEvent) => void>();
   let opened: Promise<void> | null = null;
   const open = (): Promise<void> => {
      const channel = new Channel<AppEvent>();
      channel.onmessage = (e) => {
         for (const l of [...listeners]) {
            try {
               l(e);
            } catch (err) {
               console.error("AppEvent listener failed", err);
            }
         }
      };
      return invoke<number>("subscribe_app", { channel }).then(() => {});
   };
   return async (onEvent) => {
      // A fresh entry per call, so subscribing the same function twice stays two subscriptions.
      const listener = (e: AppEvent) => onEvent(e);
      const attempt = (opened ??= open());
      try {
         await attempt;
      } catch (err) {
         if (opened === attempt) opened = null;
         throw err;
      }
      listeners.add(listener);
      return () => {
         listeners.delete(listener);
      };
   };
}

export const tauriTransport: Transport = {
   execute: (cmd) =>
      invoke<CommandResult>("execute", { cmd }).catch((e) => {
         throw toCommandError(e);
      }),
   readLogPage: (sessionId, fromSeq, toSeq) =>
      invoke<LogPage>("read_log_page", { sessionId, fromSeq, toSeq }),
   async subscribe(sessionId, fromSeq, onEvent, onLagged) {
      const channel = new Channel<SessionMessage>();
      channel.onmessage = (m) => {
         if ("kind" in m) onEvent(m);
         else onLagged?.();
      };
      const id = await invoke<number>("subscribe", { sessionId, fromSeq, channel });
      return () => {
         void invoke("unsubscribe", { sessionId, id }).catch(() => {});
      };
   },
   subscribeApp: createAppSubscriber(),
   async attachTerminal(sessionId, terminalId, cols, rows, onOutput) {
      // Raw bytes arrive as an ArrayBuffer, markers as JSON. Bytes before `replayed` are the replay.
      const channel = new Channel<ArrayBuffer | { replayed: true } | { exit: number | null }>();
      let live = true;
      let replay: Uint8Array | null = new Uint8Array();
      channel.onmessage = (m) => {
         if (!live) return;
         if (m instanceof ArrayBuffer) {
            if (replay) replay = new Uint8Array(m);
            else onOutput(new Uint8Array(m));
         } else if ("replayed" in m) {
            onOutput({ replay: replay ?? new Uint8Array() });
            replay = null;
         } else onOutput(m);
      };
      const id = await invoke<number>("terminal_attach", {
         sessionId,
         terminalId,
         cols,
         rows,
         channel,
      });
      return () => {
         live = false;
         void invoke("terminal_detach", { sessionId, terminalId, id }).catch(() => {});
      };
   },
   voiceStart(sessionId, opts, onLive) {
      const channel = new Channel<VoiceLive>();
      channel.onmessage = onLive;
      return invoke<string>("voice_start", {
         sessionId,
         threadId: opts.threadId ?? null,
         surface: opts.surface,
         hotwords: opts.hotwords ?? [],
         labels: opts.labels ?? [],
         channel,
      }).catch((e) => {
         throw toCommandError(e);
      });
   },
   // The bytes go as the raw request body (no JSON), the rest in headers.
   voiceAudio: (recordingId, firstSample, pcm) =>
      invoke<void>("voice_audio", pcm, {
         headers: { "x-recording-id": recordingId, "x-first-sample": String(firstSample) },
      }).catch((e) => {
         throw toCommandError(e);
      }),
};
