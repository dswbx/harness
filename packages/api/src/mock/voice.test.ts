import { afterEach, describe, expect, it, vi } from "vitest";
import { createSessionApi, HarnessClient } from "../client/client";
import type { Event, VoiceLive } from "../generated";
import { MockTransport } from "./mock";

afterEach(() => {
   vi.useRealTimers();
});

describe("mock voice input", () => {
   it("plays partials and finals, stops with a timeline, and a prompt carries it", async () => {
      vi.useFakeTimers();
      const transport = new MockTransport([], []);
      const client = new HarnessClient(transport);
      const sid = await client.createSession({
         folder: "/work/x",
         agentId: "codex",
         frontendId: "chat",
      });
      const api = createSessionApi(transport, sid);
      expect((await client.getVoiceStatus()).state).toEqual({ type: "Off" });
      await expect(api.voiceStart({ surface: "chat" }, () => {})).rejects.toMatchObject({
         code: "unavailable",
      });
      await client.setAppSetting("voice", { enabled: true });
      expect((await client.getVoiceStatus()).state.type).toBe("Downloading");
      await expect(client.removeVoiceDownloads()).rejects.toMatchObject({ code: "conflict" });
      vi.advanceTimersByTime(2000);
      expect((await client.getVoiceStatus()).state).toEqual({ type: "Ready" });

      const live: VoiceLive[] = [];
      const id = await api.voiceStart({ surface: "canvas" }, (l) => live.push(l));
      await api.voiceAudio(id, 0, new Uint8Array(3200));
      vi.advanceTimersByTime(2500);
      expect(live).toContainEqual({ type: "Partial", utt: 0, text: "Make this bigger." });
      expect(live).toContainEqual({
         type: "Final",
         utt: 0,
         text: "Make this bigger.",
         lang: "eng",
      });
      const r = await api.voiceStop(id, [
         {
            t_ms: 900,
            kind: "el.select",
            target: { id: "r1", label: "Login", type: "rect" },
            text: null,
         },
      ]);
      // The second utterance had started: the stop finishes it.
      expect(r.text).toBe("Make this bigger. Move it next to the notes box.");
      expect(r.timeline_md.split("\n")).toEqual([
         '[00:00.4] "Make this bigger."',
         '[00:00.9] → selected rect "Login" (#r1)',
         '[00:02.2] "Move it next to the notes box."',
      ]);
      expect(live.at(-1)).toMatchObject({ type: "Final", utt: 1 });
      await expect(api.voiceStop(id)).rejects.toMatchObject({ code: "conflict" });

      const events: Event[] = [];
      await transport.subscribe(sid, 0, (e) => events.push(e));
      expect(events.find((e) => e.kind.type === "VoiceRecorded")?.kind).toMatchObject({
         recording_id: id,
         utterances: 2,
         actions: 1,
      });
      expect(r.items.map((i) => [i.kind, i.action ?? null, i.text])).toEqual([
         ["speech", null, "Make this bigger."],
         ["action", 0, 'selected rect "Login" (#r1)'],
         ["speech", null, "Move it next to the notes box."],
      ]);
      // Unticked action 0: the Turn's timeline and the attachment go without it.
      await api.prompt(r.text, [], null, [], [id], [{ recording_id: id, actions: [0] }]);
      const turn = events.find((e) => e.kind.type === "TurnStarted")?.kind;
      expect(turn).toMatchObject({ voice: [id], attachments: [{ name: "voice-timeline.md" }] });
      expect(turn?.type === "TurnStarted" && turn.voice_timelines?.[0]).toMatchObject({
         recording_id: id,
         words: 10,
         actions: 0,
         excluded: 1,
         items: [{ kind: "speech" }, { kind: "speech" }],
      });
      vi.runOnlyPendingTimers();

      await client.setAppSetting("voice", { enabled: false });
      await client.removeVoiceDownloads();
   });
});
