import type { Transport } from "../../transport/transport";
import { linearChanged, linearStatus, lookupIssues, searchIssues } from "../linear";
import type { SessionApi } from "../session";

type Linear = Pick<
   SessionApi,
   "linearStatus" | "lookupIssues" | "searchIssues" | "onLinearChanged"
>;

export const linearApi = (transport: Transport, _sessionId: string): Linear => ({
   linearStatus: (refresh) => linearStatus(transport, refresh),
   lookupIssues: (keys) => lookupIssues(transport, keys),
   searchIssues: (query) => searchIssues(transport, query),
   onLinearChanged: (cb) => linearChanged(transport, cb),
});
