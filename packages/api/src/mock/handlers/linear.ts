import { CommandError } from "../../errors";
import type { LinearSettings, LinearStatus } from "../../generated";
import { MOCK_ME } from "../fixtures/prs";
import type { MockTransport } from "../mock";
import type { Handlers } from "./types";

const DEFAULT_SETTINGS: LinearSettings = { prefixes: [], issue_context: true, agent_tools: true };

/** Not connected for now: the mock has no Linear key. */
function status(mock: MockTransport): LinearStatus {
   const stored = mock.appSettings.linear as Partial<LinearSettings> | undefined;
   return {
      connected: false,
      source: null,
      workspace: null,
      user: null,
      teams: [],
      settings: { ...DEFAULT_SETTINGS, ...stored },
      error: null,
   };
}

const notConnected = () => new CommandError("auth_required", "Linear: not connected");

export const linearHandlers = {
   LinearStatus: (mock) => ({ type: "LinearStatus", status: status(mock) }),
   LinearSetKey: () => {
      throw new CommandError("auth_required", "Linear: the API key was rejected");
   },
   LinearClearKey: (mock) => ({ type: "LinearStatus", status: status(mock) }),
   LookupIssues: () => {
      throw notConnected();
   },
   SearchIssues: () => {
      throw notConnected();
   },
   GithubStatus: () => ({ type: "GithubStatus", login: MOCK_ME }),
} satisfies Partial<Handlers>;
