import type { HarnessClient, VoiceSettings, VoiceState } from "@harness/api";
import { useEffect, useSyncExternalStore } from "react";

// Whether voice input can be used now, and its settings, for every prompt box of the window (ADR 0044).
// The host (the app) gives the client once (`setVoiceHost`); without one, voice stays hidden.

export type VoiceHost = Pick<HarnessClient, "getVoiceStatus" | "getAppSetting">;
export type VoiceAvailability = { state: VoiceState; settings: VoiceSettings };

/** Read again this often while it downloads. */
export const VOICE_POLL_MS = 1000;

let host: VoiceHost | null = null;
let current: VoiceAvailability | null = null;
let reading: Promise<void> | null = null;
let poll: ReturnType<typeof setTimeout> | undefined;
const listeners = new Set<() => void>();

function set(next: VoiceAvailability | null) {
   current = next;
   for (const l of listeners) l();
   clearTimeout(poll);
   // Downloading, or on in Settings but not ready yet (starting): read again until it changes.
   const waiting =
      next?.state.type === "Downloading" ||
      (next?.state.type === "Off" && next.settings.enabled === true);
   if (waiting && listeners.size > 0) poll = setTimeout(() => void refreshVoice(), VOICE_POLL_MS);
}

/** Sets the host (the app does, once per window) and reads the state. */
export function setVoiceHost(h: VoiceHost | null) {
   if (h === host) return;
   host = h;
   // A read of the previous host is not this one's.
   reading = null;
   if (!h) set(null);
   else void refreshVoice();
}

/** Reads the state and settings again (after a change in Settings, or when the window gets focus). */
export function refreshVoice(): Promise<void> {
   const h = host;
   if (!h) return Promise.resolve();
   reading ??= Promise.all([h.getVoiceStatus(), h.getAppSetting("voice")])
      .then(
         ([status, settings]) => {
            if (h === host)
               set({ state: status.state, settings: (settings as VoiceSettings | null) ?? {} });
         },
         () => {
            // A host without voice (an older core): no mic.
            if (h === host) set(null);
         },
      )
      .finally(() => {
         if (host === h) reading = null;
      });
   return reading;
}

function subscribe(cb: () => void) {
   listeners.add(cb);
   return () => void listeners.delete(cb);
}

/** The voice state and settings now; null while unknown or when the host has no voice. */
export function useVoiceAvailability(): VoiceAvailability | null {
   const v = useSyncExternalStore(subscribe, () => current);
   useEffect(() => {
      void refreshVoice();
      const onFocus = () => void refreshVoice();
      window.addEventListener("focus", onFocus);
      return () => window.removeEventListener("focus", onFocus);
   }, []);
   return v;
}

/** @internal tests */
export function resetVoiceAvailability() {
   host = null;
   reading = null;
   clearTimeout(poll);
   current = null;
}
