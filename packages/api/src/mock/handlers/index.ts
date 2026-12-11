import { agentsHandlers } from "./agents";
import { appsHandlers } from "./apps";
import { commentsHandlers } from "./comments";
import { frontendFilesHandlers } from "./frontendFiles";
import { gitHandlers } from "./git";
import { instructionsHandlers } from "./instructions";
import { linearHandlers } from "./linear";
import { noteHandlers } from "./note";
import { promptHandlers } from "./prompt";
import { prsHandlers } from "./prs";
import { searchHandlers } from "./search";
import { sessionsHandlers } from "./sessions";
import { settingsHandlers } from "./settings";
import { sharedHandlers } from "./shared";
import { tasksHandlers } from "./tasks";
import { terminalHandlers } from "./terminal";
import { threadsHandlers } from "./threads";
import type { Handlers } from "./types";
import { voiceHandlers } from "./voice";

export const handlers: Handlers = {
   ...agentsHandlers,
   ...sessionsHandlers,
   ...gitHandlers,
   ...prsHandlers,
   ...linearHandlers,
   ...sharedHandlers,
   ...tasksHandlers,
   ...noteHandlers,
   ...commentsHandlers,
   ...terminalHandlers,
   ...appsHandlers,
   ...frontendFilesHandlers,
   ...threadsHandlers,
   ...promptHandlers,
   ...settingsHandlers,
   ...instructionsHandlers,
   ...searchHandlers,
   ...voiceHandlers,
};
