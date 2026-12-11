import type { VoiceStatus } from "../generated";
import type { Transport } from "../transport/transport";
import { expectResult, run } from "./expect";

/** Whether voice input can be used now (ADR 0047): off, downloading, ready, failed or not on this Mac. */
export const getVoiceStatus = async (transport: Transport): Promise<VoiceStatus> =>
   (await expectResult(transport, { type: "GetVoiceStatus" }, "VoiceStatus")).status;

/** Deletes the downloaded voice helper and models. Fails while voice input is on. */
export const removeVoiceDownloads = (transport: Transport): Promise<void> =>
   run(transport, { type: "RemoveVoiceDownloads" });
