import { useMemo } from "react";
import { recorderStore } from "../actions/recorder";
import { onScreenLabels } from "../session";
import { allWords, transcriptStore } from "../transcript/store";
import { suggestLabelFixes } from "./labelFix";
import { timelineToMarkdown } from "./markdown";
import { mergeTimeline } from "./merge";

export function useTimeline() {
  const t = transcriptStore.use();
  const { actions } = recorderStore.use();
  const items = useMemo(() => mergeTimeline(allWords(t), actions), [t, actions]);
  const finalWords = useMemo(() => t.finals.flatMap((f) => f.words), [t.finals]);
  // Labels are read at render time, so fixes reflect the current screen (e.g. after an edit).
  const fixes = useMemo(
    () => suggestLabelFixes(finalWords, onScreenLabels()),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [finalWords, actions],
  );
  const markdown = useMemo(
    () => timelineToMarkdown(mergeTimeline(finalWords, actions), fixes),
    [finalWords, actions, fixes],
  );
  return { items, markdown, fixes };
}
