import { type Frontend, storedValue } from "@harness/api";
import {
   setGuessInlineCode,
   setWrapCode,
   useGuessInlineCode,
   useWrapCode,
} from "@harness/frontend-kit/markdown";
import { MarkdownEditor } from "@harness/frontend-kit/prompt";
import { setOptionIsMeta, useOptionIsMeta } from "@harness/frontend-kit/terminal";
import manifest from "../manifest.json";
import { ArtifactRequest } from "./features/artifacts/ArtifactRequest";
import { RenderUiGallery } from "./features/artifacts/Gallery";
import { SharedArtifactView } from "./features/artifacts/SharedArtifactView";
import { FolderDiff, SessionDiff } from "./features/changes/DiffWindow";
import { PanelPreview } from "./features/renderUi/PanelPreview";
import { LentTaskDetail } from "./features/tasks/LentTaskDetail";
import { TasksView } from "./features/tasks/TasksView";
import { PANELS } from "./shell/panels";
import { View } from "./shell/Root";

export const frontend: Frontend = {
   manifest,
   View,
   Request: ArtifactRequest,
   SharedView: SharedArtifactView,
   FolderDiff,
   SessionDiff,
   TasksView,
   Gallery: RenderUiGallery,
   MarkdownEditor,
   PanelPreview,
   TaskDetail: LentTaskDetail,
   panels: PANELS.map((p) => ({ id: p.id, title: p.label })),
   toggles: [
      {
         id: "guess-inline-code",
         group: "chat",
         label: "Inline code",
         toggleLabel: "Guess the language",
         help: "From the message's code blocks and file names, else TypeScript",
         useValue: useGuessInlineCode,
         set: setGuessInlineCode,
      },
      {
         id: "wrap-code",
         group: "chat",
         label: "Code blocks",
         toggleLabel: "Wrap long lines",
         help: "Same as the wrap button on any code block",
         useValue: useWrapCode,
         set: setWrapCode,
      },
      {
         id: "option-is-meta",
         group: "terminal",
         label: "Option key",
         toggleLabel: "Use as Meta key",
         help: "On: Option sends Esc for shell shortcuts (Opt+B). Off: Option types characters like @ [ ] { }",
         useValue: useOptionIsMeta,
         set: setOptionIsMeta,
      },
   ],
};
export {
   components,
   frontendTools,
   type RenderUiInput,
   renderUiSchema,
   type UiNode,
} from "./features/renderUi/tools";

// Cards were removed; drop the stored tool display choice. Can go after a few releases.
storedValue({ key: "harness.chat.toolDisplay", scope: "app", parse: () => null }).remove();
