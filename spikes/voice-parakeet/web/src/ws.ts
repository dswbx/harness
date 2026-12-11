export type Word = { w: string; startMs: number; endMs: number };
export type Lang = { code: string; name: string; confidence: number; reliable?: boolean };
export type Segment = { text: string; lang: Lang | null };

export type StartMsg = {
  type: "start";
  sampleRate: 16000;
  source: "mic" | "file";
  partialIntervalMs: number;
  vadSilenceMs: number;
  hotwords?: string[];
  hotwordAlpha?: number;
};

export type ServerMsg =
  | { type: "ready"; tdt: string; eou: boolean; vad: "silero" | "energy" }
  | { type: "vad"; speaking: boolean; tMs: number }
  | {
      type: "partial";
      utt: number;
      startMs: number;
      text: string;
      words: Word[];
      decodeMs: number;
      audioMs: number;
    }
  | { type: "eou"; tMs: number; source: "eou-model" }
  | {
      type: "final";
      utt: number;
      startMs: number;
      endMs: number;
      text: string;
      words: Word[];
      lang: Lang | null;
      segments: Segment[];
      decodeMs: number;
      endReason: "vad" | "eou" | "stop" | "max";
    }
  | { type: "stopped"; id: string; totalMs: number; wav: string }
  | { type: "error"; message: string };

export type WsStatus = "connecting" | "open" | "closed";

export class WsClient {
  private ws: WebSocket | null = null;
  private closedByUser = false;
  status: WsStatus = "closed";
  onMessage: (m: ServerMsg) => void = () => {};
  onStatus: (s: WsStatus) => void = () => {};

  connect() {
    this.closedByUser = false;
    this.setStatus("connecting");
    const proto = location.protocol === "https:" ? "wss" : "ws";
    const ws = new WebSocket(`${proto}://${location.host}/ws`);
    ws.binaryType = "arraybuffer";
    ws.onopen = () => this.setStatus("open");
    ws.onmessage = (e) => {
      if (typeof e.data !== "string") return;
      try {
        this.onMessage(JSON.parse(e.data) as ServerMsg);
      } catch {
        /* ignore bad frame */
      }
    };
    ws.onclose = () => {
      this.ws = null;
      this.setStatus("closed");
      if (!this.closedByUser) setTimeout(() => this.connect(), 1000);
    };
    this.ws = ws;
  }

  close() {
    this.closedByUser = true;
    this.ws?.close();
  }

  get isOpen() {
    return this.ws?.readyState === WebSocket.OPEN;
  }

  sendJson(msg: StartMsg | { type: "stop" }) {
    if (this.isOpen) this.ws!.send(JSON.stringify(msg));
  }

  sendAudio(samples: Float32Array) {
    if (this.isOpen) this.ws!.send(samples.buffer as ArrayBuffer);
  }

  private setStatus(s: WsStatus) {
    this.status = s;
    this.onStatus(s);
  }
}
