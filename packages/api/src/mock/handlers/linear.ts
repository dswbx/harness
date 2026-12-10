import { CommandError } from "../../errors";
import type { LinearIssue, LinearSettings, LinearStatus } from "../../generated";
import {
   MOCK_LINEAR_ISSUES,
   MOCK_LINEAR_SETTINGS,
   MOCK_LINEAR_TEAMS,
   MOCK_LINEAR_USER,
   MOCK_LINEAR_WORKSPACE,
} from "../fixtures/linear";
import { MOCK_ME } from "../fixtures/prs";
import type { MockTransport } from "../mock";
import type { Handlers } from "./types";

function status(mock: MockTransport): LinearStatus {
   const stored = mock.appSettings.linear as Partial<LinearSettings> | null | undefined;
   const settings = { ...MOCK_LINEAR_SETTINGS, ...stored };
   if (!mock.linearKey)
      return {
         connected: false,
         source: null,
         workspace: null,
         user: null,
         teams: [],
         settings,
         error: null,
      };
   // Unreachable: the key is still there and not rejected, so connected, with the error and no workspace.
   if (mock.linearOffline)
      return {
         connected: true,
         source: "keychain",
         workspace: null,
         user: null,
         teams: [],
         settings,
         error: OFFLINE,
      };
   return {
      connected: true,
      source: "keychain",
      workspace: MOCK_LINEAR_WORKSPACE,
      user: MOCK_LINEAR_USER,
      teams: MOCK_LINEAR_TEAMS,
      settings,
      error: null,
   };
}

const OFFLINE = "Linear: error sending request";
const notConnected = () => new CommandError("auth_required", "Linear: not connected");
const connected = (mock: MockTransport) => {
   if (!mock.linearKey) throw notConnected();
   if (mock.linearOffline) throw new CommandError("unavailable", OFFLINE);
};
const byKey = (key: string): LinearIssue | undefined =>
   MOCK_LINEAR_ISSUES.find((i) => i.identifier === key.trim().toUpperCase());
const isDone = (i: LinearIssue) => i.state.type === "completed" || i.state.type === "canceled";

export const linearHandlers = {
   LinearStatus: (mock) => ({ type: "LinearStatus", status: status(mock) }),
   LinearSetKey: (mock, cmd) => {
      if (cmd.key.trim() === "bad")
         throw new CommandError("auth_required", "Linear: the API key was rejected");
      mock.linearKey = true;
      mock.emitApp({ type: "LinearChanged" });
      return { type: "LinearStatus", status: status(mock) };
   },
   LinearClearKey: (mock) => {
      mock.linearKey = false;
      mock.emitApp({ type: "LinearChanged" });
      return { type: "LinearStatus", status: status(mock) };
   },
   LookupIssues: (mock, cmd) => {
      connected(mock);
      return {
         type: "LinearIssues",
         issues: cmd.keys.map((k) => {
            const issue = byKey(k);
            return issue ? { status: "found", issue } : { status: "missing" };
         }),
      };
   },
   SearchIssues: (mock, cmd) => {
      connected(mock);
      const q = cmd.query?.trim() ?? "";
      let issues: LinearIssue[];
      if (!q)
         issues = MOCK_LINEAR_ISSUES.filter((i) => i.assignee === MOCK_LINEAR_USER && !isDone(i));
      else {
         const hit = byKey(q);
         issues = hit
            ? [hit]
            : MOCK_LINEAR_ISSUES.filter((i) => i.title.toLowerCase().includes(q.toLowerCase()));
      }
      return { type: "LinearSearch", issues: issues.slice(0, 25) };
   },
   GithubStatus: () => ({ type: "GithubStatus", login: MOCK_ME }),
} satisfies Partial<Handlers>;
