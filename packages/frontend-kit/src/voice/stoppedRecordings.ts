// The stopped Voice Recordings waiting in a prompt box, by id: their words and action chips are in the
// editor, and the next message takes them (ADR 0047). Per composer (`composerKey`), outside React: a
// recording outlives switching to another Session and back. Not stored: after a reload the recording's
// outcome stays open in its Voice Bundle.
const EMPTY: string[] = [];
const byKey = new Map<string, string[]>();

export const getStoppedRecordings = (key: string) => byKey.get(key) ?? EMPTY;

export function setStoppedRecordings(key: string, ids: string[]) {
   if (ids.length) byKey.set(key, ids);
   else byKey.delete(key);
}
