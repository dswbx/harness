import { CommandError, type VoiceLive } from "@harness/api";
import { act, cleanup, renderHook, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { type ActionInput, registerActionSource } from "./actions";
import { type CaptureChunk, CaptureError } from "./capture";
import { useVoice, type VoiceCapture } from "./useVoice";

afterEach(cleanup);

function fakeMic() {
   let push: (c: CaptureChunk) => void = () => {};
   const cap: VoiceCapture = {
      device: "Test mic",
      clock: { toVoiceClock: (device) => ({ method: "perf-fallback", device }) },
      start: vi.fn(async (onChunk: (c: CaptureChunk) => void) => {
         push = onChunk;
      }),
      audioMs: (perf = 0) => perf,
      flush: vi.fn(async () => {}),
      stop: vi.fn(async () => {}),
   };
   let n = 0;
   const chunk = (rms = 0.05) => {
      push({ firstSample: n * 1600, pcm: new Uint8Array([n]), rms, samples: 1600 });
      n++;
   };
   return { cap, chunk };
}

type Stopped = { recording_id: string; text: string; items: [] };

function fakeApi() {
   let live: (l: VoiceLive) => void = () => {};
   let n = 0;
   return {
      live: (l: VoiceLive) => live(l),
      /** Each recording gets the next id: `rec_1`, `rec_2`. */
      voiceStart: vi.fn(async (_o: unknown, onLive: (l: VoiceLive) => void) => {
         live = onLive;
         return `rec_${++n}`;
      }),
      voiceAudio: vi.fn(async (_id: string, _first: number, _pcm: Uint8Array) => {}),
      voiceStop: vi.fn(
         async (id: string, _actions?: unknown, _clock?: unknown): Promise<Stopped> => ({
            recording_id: id,
            text: " Make this bigger. ",
            items: [],
         }),
      ),
      voiceCancel: vi.fn(async (_id: string) => {}),
      voiceDiscard: vi.fn(async (_id: string) => {}),
   };
}

/** Makes the next `voiceStop` wait until the returned function is called. */
function holdStop(api: ReturnType<typeof fakeApi>) {
   let release: () => void = () => {};
   api.voiceStop.mockImplementationOnce(
      (id) =>
         new Promise((r) => {
            release = () => r({ recording_id: id, text: "Old words.", items: [] });
         }),
   );
   return () => release();
}

function setup(
   over: { capture?: () => Promise<VoiceCapture>; api?: ReturnType<typeof fakeApi> } = {},
) {
   const mic = fakeMic();
   const api = over.api ?? fakeApi();
   const onDone = vi.fn();
   const hook = renderHook(() =>
      useVoice({
         api,
         threadId: null,
         surface: "chat",
         onDone,
         capture: over.capture ?? (async () => mic.cap),
      }),
   );
   return { mic, api, onDone, hook };
}

describe("useVoice", () => {
   it("records: audio in order with sample indexes, live text, stop puts the text out", async () => {
      const { mic, api, onDone, hook } = setup();
      act(() => hook.result.current.start());
      expect(hook.result.current.model.phase).toBe("starting");
      await waitFor(() => expect(hook.result.current.model.phase).toBe("recording"));
      expect(api.voiceStart).toHaveBeenCalledWith(
         { threadId: null, surface: "chat", hotwords: [], labels: [] },
         expect.any(Function),
      );
      act(() => {
         mic.chunk();
         mic.chunk();
         api.live({ type: "Partial", utt: 0, text: "Make this" });
      });
      expect(hook.result.current.model.partials).toEqual({ 0: "Make this" });
      await act(async () => hook.result.current.stop());
      await waitFor(() => expect(hook.result.current.model.phase).toBe("done"));
      expect(api.voiceAudio.mock.calls.map((c) => [c[0], c[1]])).toEqual([
         ["rec_1", 0],
         ["rec_1", 1600],
      ]);
      expect(mic.cap.flush).toHaveBeenCalled();
      expect(mic.cap.stop).toHaveBeenCalled();
      expect(api.voiceStop).toHaveBeenCalledWith("rec_1", [], {
         method: "perf-fallback",
         device: "Test mic",
      });
      expect(onDone).toHaveBeenCalledWith({
         recordingId: "rec_1",
         text: "Make this bigger.",
         items: [],
      });
   });

   it("actions from the surface's sources show live and go to VoiceStop; the context shows too", async () => {
      let emit: (a: ActionInput) => void = () => {};
      const off = registerActionSource(
         "chat",
         (e) => {
            emit = e;
            return () => {
               emit = () => {};
            };
         },
         () => "Files panel",
      );
      const offOther = registerActionSource("canvas", () => () => {});
      try {
         const { mic, api, onDone, hook } = setup();
         act(() => hook.result.current.start());
         await waitFor(() => expect(hook.result.current.model.phase).toBe("recording"));
         act(() => {
            mic.chunk();
            emit({ kind: "panel.open", target: { id: "files", label: "Files" }, at: 50 });
         });
         expect(hook.result.current.model.context).toBe("Files panel");
         await waitFor(() =>
            expect(hook.result.current.model.actions.map((a) => a.kind)).toEqual(["panel.open"]),
         );
         await act(async () => hook.result.current.stop());
         await waitFor(() => expect(hook.result.current.model.phase).toBe("done"));
         const sent = api.voiceStop.mock.calls[0]?.[1];
         expect(sent).toEqual([
            {
               kind: "panel.open",
               target: { id: "files", label: "Files" },
               t_ms: 50,
               perf_ms: 50,
            },
         ]);
         expect(onDone).toHaveBeenCalledOnce();
         // The source stopped listening with the recording.
         emit({ kind: "panel.open", target: { id: "tasks", label: "Tasks" } });
         expect(hook.result.current.model.actions).toHaveLength(1);
      } finally {
         off();
         offOther();
      }
   });

   it("a second stop while one runs does nothing (one VoiceStop)", async () => {
      const { api, hook } = setup();
      act(() => hook.result.current.start());
      await waitFor(() => expect(hook.result.current.model.phase).toBe("recording"));
      await act(async () => {
         hook.result.current.stop();
         hook.result.current.stop();
         hook.result.current.toggle();
      });
      await waitFor(() => expect(hook.result.current.model.phase).toBe("done"));
      expect(api.voiceStop).toHaveBeenCalledOnce();
   });

   it("chunks before the recording id are queued, then sent", async () => {
      const api = fakeApi();
      let resolve: (id: string) => void = () => {};
      api.voiceStart.mockImplementation(() => new Promise((r) => (resolve = r)));
      const { mic, hook } = setup({ api });
      act(() => hook.result.current.start());
      await waitFor(() => expect(mic.cap.start).toHaveBeenCalled());
      act(() => mic.chunk(0.0001));
      expect(api.voiceAudio).not.toHaveBeenCalled();
      await act(async () => resolve("rec_1"));
      await waitFor(() =>
         expect(api.voiceAudio).toHaveBeenCalledWith("rec_1", 0, expect.any(Uint8Array)),
      );
   });

   it("a stop while starting (hold key let go early) stops once it started", async () => {
      const { api, hook } = setup();
      act(() => {
         hook.result.current.start();
         hook.result.current.stop();
      });
      await waitFor(() => expect(api.voiceStop).toHaveBeenCalledOnce());
   });

   it("cancel ends the recording without text", async () => {
      const { mic, api, onDone, hook } = setup();
      act(() => hook.result.current.start());
      await waitFor(() => expect(hook.result.current.model.phase).toBe("recording"));
      act(() => hook.result.current.cancel());
      expect(hook.result.current.model.phase).toBe("idle");
      expect(api.voiceCancel).toHaveBeenCalledWith("rec_1");
      await waitFor(() => expect(mic.cap.stop).toHaveBeenCalled());
      expect(onDone).not.toHaveBeenCalled();
      // A new recording can start.
      act(() => hook.result.current.start());
      await waitFor(() => expect(hook.result.current.model.phase).toBe("recording"));
   });

   it("a denied mic shows the permission error and cancels the recording", async () => {
      const mic = fakeMic();
      vi.mocked(mic.cap.start).mockRejectedValue(new CaptureError("permission", "Allow the mic."));
      const { api, hook } = setup({ capture: async () => mic.cap });
      act(() => hook.result.current.start());
      await waitFor(() => expect(hook.result.current.model.phase).toBe("error"));
      expect(hook.result.current.model.error).toEqual({
         kind: "permission",
         message: "Allow the mic.",
      });
      expect(api.voiceCancel).toHaveBeenCalledWith("rec_1");
   });

   it("voice off in the core: an `off` error, the mic is closed", async () => {
      const api = fakeApi();
      api.voiceStart.mockRejectedValue(new CommandError("unavailable", "off"));
      const { mic, hook } = setup({ api });
      act(() => hook.result.current.start());
      await waitFor(() => expect(hook.result.current.model.phase).toBe("error"));
      expect(hook.result.current.model.error?.kind).toBe("off");
      expect(mic.cap.stop).toHaveBeenCalled();
   });

   it("unmounting cancels a running recording", async () => {
      const { api, hook } = setup();
      act(() => hook.result.current.start());
      await waitFor(() => expect(hook.result.current.model.phase).toBe("recording"));
      hook.unmount();
      expect(api.voiceCancel).toHaveBeenCalledWith("rec_1");
   });

   describe("a cancel while it stops", () => {
      it("Escape while VoiceStop runs: no result, the stopped recording is discarded, no error", async () => {
         const api = fakeApi();
         const release = holdStop(api);
         const { onDone, hook } = setup({ api });
         act(() => hook.result.current.start());
         await waitFor(() => expect(hook.result.current.model.phase).toBe("recording"));
         act(() => hook.result.current.stop());
         await waitFor(() => expect(api.voiceStop).toHaveBeenCalledOnce());
         expect(hook.result.current.model.phase).toBe("stopping");
         act(() => hook.result.current.cancel());
         expect(hook.result.current.model.phase).toBe("idle");
         await act(async () => release());
         await waitFor(() => expect(api.voiceDiscard).toHaveBeenCalledWith("rec_1"));
         expect(onDone).not.toHaveBeenCalled();
         expect(hook.result.current.model).toMatchObject({ phase: "idle", error: null });
         // The stop was sent: the core gets no cancel after it.
         expect(api.voiceCancel).not.toHaveBeenCalled();
      });

      it("Escape before VoiceStop was sent: cancelled, VoiceStop never goes", async () => {
         const { mic, api, onDone, hook } = setup();
         let flushed: () => void = () => {};
         vi.mocked(mic.cap.flush).mockImplementationOnce(
            () => new Promise<void>((r) => (flushed = r)),
         );
         act(() => hook.result.current.start());
         await waitFor(() => expect(hook.result.current.model.phase).toBe("recording"));
         act(() => hook.result.current.stop());
         act(() => hook.result.current.cancel());
         await act(async () => flushed());
         expect(api.voiceCancel).toHaveBeenCalledWith("rec_1");
         expect(api.voiceStop).not.toHaveBeenCalled();
         expect(onDone).not.toHaveBeenCalled();
         expect(hook.result.current.model).toMatchObject({ phase: "idle", error: null });
      });

      it("a failed VoiceStop after the cancel shows no error", async () => {
         const api = fakeApi();
         let reject: (e: Error) => void = () => {};
         api.voiceStop.mockImplementationOnce(() => new Promise((_, r) => (reject = r)));
         const { hook } = setup({ api });
         act(() => hook.result.current.start());
         await waitFor(() => expect(hook.result.current.model.phase).toBe("recording"));
         act(() => hook.result.current.stop());
         await waitFor(() => expect(api.voiceStop).toHaveBeenCalledOnce());
         act(() => hook.result.current.cancel());
         await act(async () => reject(new Error("recording rec_1 was cancelled")));
         expect(hook.result.current.model).toMatchObject({ phase: "idle", error: null });
      });

      it("a new recording started after the cancel keeps its own state: the old result does not land", async () => {
         const api = fakeApi();
         const release = holdStop(api);
         const { onDone, hook } = setup({ api });
         act(() => hook.result.current.start());
         await waitFor(() => expect(hook.result.current.model.phase).toBe("recording"));
         act(() => hook.result.current.stop());
         await waitFor(() => expect(api.voiceStop).toHaveBeenCalledOnce());
         act(() => hook.result.current.cancel());
         act(() => hook.result.current.start());
         await waitFor(() => expect(hook.result.current.model.phase).toBe("recording"));
         await act(async () => release());
         await waitFor(() => expect(api.voiceDiscard).toHaveBeenCalledWith("rec_1"));
         expect(hook.result.current.model.phase).toBe("recording");
         expect(onDone).not.toHaveBeenCalled();
         // The new one still stops with its own result.
         await act(async () => hook.result.current.stop());
         await waitFor(() => expect(hook.result.current.model.phase).toBe("done"));
         expect(onDone).toHaveBeenCalledOnce();
         expect(onDone).toHaveBeenCalledWith(expect.objectContaining({ recordingId: "rec_2" }));
      });

      it("unmount (a Session switch) while VoiceStop runs: no result for that box, the recording is discarded", async () => {
         const api = fakeApi();
         const release = holdStop(api);
         const { onDone, hook } = setup({ api });
         act(() => hook.result.current.start());
         await waitFor(() => expect(hook.result.current.model.phase).toBe("recording"));
         act(() => hook.result.current.stop());
         await waitFor(() => expect(api.voiceStop).toHaveBeenCalledOnce());
         hook.unmount();
         await act(async () => release());
         await waitFor(() => expect(api.voiceDiscard).toHaveBeenCalledWith("rec_1"));
         expect(onDone).not.toHaveBeenCalled();
      });

      it("unmount before VoiceStop was sent cancels the recording", async () => {
         const { mic, api, onDone, hook } = setup();
         let flushed: () => void = () => {};
         vi.mocked(mic.cap.flush).mockImplementationOnce(
            () => new Promise<void>((r) => (flushed = r)),
         );
         act(() => hook.result.current.start());
         await waitFor(() => expect(hook.result.current.model.phase).toBe("recording"));
         act(() => hook.result.current.stop());
         hook.unmount();
         await act(async () => flushed());
         expect(api.voiceCancel).toHaveBeenCalledWith("rec_1");
         expect(api.voiceStop).not.toHaveBeenCalled();
         expect(onDone).not.toHaveBeenCalled();
      });
   });
});
