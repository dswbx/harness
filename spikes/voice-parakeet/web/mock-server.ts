// Fake server for UI testing without models. Run: bun mock-server.ts
const SR = 16000;
const SENTENCES = [
  "make this bigger and move it next to the api notes",
  "open the log in box and rename it",
  "select the database block and change the color",
  "delete this note and then undo that",
];
const WORD_MS = 350;
const FINAL_EVERY_MS = 3000;
const PARTIAL_EVERY_MS = 500;

type St = {
  samples: number;
  utt: number;
  uttStart: number | null; // sample index
  lastPartial: number;
  speaking: boolean;
};

const fresh = (): St => ({ samples: 0, utt: 0, uttStart: null, lastPartial: 0, speaking: false });
const ms = (samples: number) => Math.round((samples / SR) * 1000);

function wordsFor(st: St, upToSamples: number) {
  const start = ms(st.uttStart ?? 0);
  const sentence = SENTENCES[st.utt % SENTENCES.length].split(" ");
  const n = Math.min(sentence.length, Math.floor((ms(upToSamples) - start) / WORD_MS));
  return sentence.slice(0, Math.max(0, n)).map((w, i) => ({
    w,
    startMs: start + i * WORD_MS,
    endMs: start + i * WORD_MS + WORD_MS - 50,
  }));
}

const cap = (s: string) => (s ? s[0].toUpperCase() + s.slice(1) : s);

Bun.serve<St>({
  hostname: "127.0.0.1",
  port: 7381,
  fetch(req, server) {
    const url = new URL(req.url);
    if (url.pathname === "/ws") {
      return server.upgrade(req, { data: fresh() }) ? undefined : new Response("upgrade failed", { status: 400 });
    }
    if (url.pathname === "/api/samples") return Response.json([]);
    if (url.pathname === "/api/health") return Response.json({ ok: true, models: { mock: true } });
    return new Response("not found", { status: 404 });
  },
  websocket: {
    open(ws) {
      ws.send(JSON.stringify({ type: "ready", tdt: "parakeet-tdt-0.6b-v3", eou: false, vad: "energy" }));
    },
    message(ws, data) {
      const st = ws.data;
      const send = (o: unknown) => ws.send(JSON.stringify(o));
      const finalize = (endSamples: number, reason: "vad" | "stop") => {
        if (st.uttStart === null) return;
        const words = wordsFor(st, endSamples);
        if (words.length) {
          const text = cap(words.map((w) => w.w).join(" ")) + ".";
          send({
            type: "final",
            utt: st.utt,
            startMs: ms(st.uttStart),
            endMs: ms(endSamples),
            text,
            words,
            lang: { code: "eng", name: "English", confidence: 0.97 },
            segments: [{ text, lang: { code: "eng", name: "English", confidence: 0.97 } }],
            decodeMs: 120,
            endReason: reason,
          });
        }
        if (st.speaking) send({ type: "vad", speaking: false, tMs: ms(endSamples) });
        st.speaking = false;
        st.uttStart = null;
        st.utt++;
      };

      if (typeof data !== "string") {
        const n = Math.floor((data as Buffer).byteLength / 4);
        st.samples += n;
        if (st.uttStart === null) {
          st.uttStart = st.samples - n;
          st.lastPartial = st.uttStart;
          st.speaking = true;
          send({ type: "vad", speaking: true, tMs: ms(st.uttStart) });
        }
        if (ms(st.samples - st.lastPartial) >= PARTIAL_EVERY_MS) {
          st.lastPartial = st.samples;
          const words = wordsFor(st, st.samples);
          send({
            type: "partial",
            utt: st.utt,
            startMs: ms(st.uttStart),
            text: words.map((w) => w.w).join(" "),
            words,
            decodeMs: 40,
            audioMs: ms(st.samples - st.uttStart),
          });
        }
        if (ms(st.samples - st.uttStart) >= FINAL_EVERY_MS) finalize(st.samples, "vad");
        return;
      }
      try {
        const msg = JSON.parse(data);
        if (msg.type === "start") Object.assign(st, fresh());
        if (msg.type === "stop") {
          finalize(st.samples, "stop");
          send({ type: "stopped", id: `mock-${Date.now()}`, totalMs: ms(st.samples), wav: "recordings/mock.wav" });
        }
      } catch {
        send({ type: "error", message: "bad json" });
      }
    },
  },
});
console.log("mock server on http://127.0.0.1:7381");
