import type { KnownRepo, PrCheck, PrDetails, PrInfo, RepoId } from "../../generated";

/** PRs for PR references, one per state, in two repos; the mock `gh` user is `dswbx`. */
export const MOCK_ME = "dswbx";
export const repo = (full: string): RepoId => {
   const [owner, name] = full.split("/");
   return { owner, name };
};
export const prInfo = (
   full: string,
   number: number,
   title: string,
   author: string,
   state: PrInfo["state"],
   checks: [PrInfo["checks"], number, number],
   stats: [number, number, number],
   hoursAgo: number,
   more?: Partial<PrInfo>,
): PrInfo => ({
   repo: repo(full),
   number,
   title,
   author,
   state,
   checks: checks[0],
   checks_passed: checks[1],
   checks_total: checks[2],
   additions: stats[0],
   deletions: stats[1],
   changed_files: stats[2],
   updated_at: new Date(Date.now() - hoursAgo * 3600e3).toISOString(),
   url: `https://github.com/${full}/pull/${number}`,
   ...more,
});
export const MOCK_PR_INFOS: PrInfo[] = [
   prInfo(
      "dswbx/harness",
      24,
      "PR reference chips and # autocomplete",
      "dswbx",
      "open",
      ["passing", 4, 4],
      [812, 64, 14],
      1,
   ),
   prInfo(
      "dswbx/harness",
      23,
      "Slash commands: popup fixes, highlight used command",
      "dswbx",
      "merged",
      ["passing", 4, 4],
      [121, 10, 5],
      5,
   ),
   prInfo(
      "dswbx/harness",
      21,
      "Terminal: keep scrollback on resize",
      "contributor",
      "open",
      ["failing", 2, 4],
      [45, 12, 2],
      30,
   ),
   prInfo(
      "dswbx/harness",
      20,
      "Draft: side thread summaries",
      "dswbx",
      "draft",
      ["failing", 1, 3],
      [230, 18, 6],
      50,
   ),
   prInfo(
      "dswbx/harness",
      17,
      "Slash popup: keyboard navigation",
      "dswbx",
      "merged",
      ["passing", 4, 4],
      [88, 21, 3],
      170,
   ),
   prInfo(
      "dswbx/harness",
      18,
      "Drop the old sidebar layout",
      "contributor",
      "closed",
      ["none", 0, 0],
      [3, 140, 4],
      200,
   ),
   prInfo(
      "supabase/spark",
      17,
      "Edge runtime: stream request bodies",
      "dswbx",
      "open",
      ["pending", 3, 5],
      [96, 20, 3],
      3,
   ),
   // Conflicts with its base, and its required checks have not reported yet (0 of 5).
   prInfo(
      "supabase/spark",
      19,
      "Queue: retry failed jobs with backoff",
      "contributor",
      "open",
      ["pending", 0, 5],
      [210, 35, 7],
      8,
      { mergeable: "conflicting", merge_state: "dirty" },
   ),
   prInfo(
      "supabase/spark",
      12,
      "Fix auth token refresh race",
      "kiwicopple",
      "merged",
      ["passing", 6, 6],
      [18, 4, 1],
      120,
   ),
   prInfo(
      "supabase/spark",
      9,
      "Spike: WASM extensions",
      "dswbx",
      "draft",
      ["none", 0, 0],
      [1400, 0, 22],
      400,
   ),
];
export const MOCK_KNOWN_REPOS: KnownRepo[] = [
   ["dswbx/harness", 9, 4.2, 0.2],
   ["supabase/spark", 4, 2.1, 26],
   ["supabase/supabase", 3, 1.1, 150],
   ["supabase/lite", 2, 0.6, 380],
   ["dswbx/spikes", 3, 1.8, 330],
].map(([full, sessions, score, hoursAgo]) => ({
   repo: repo(full as string),
   sessions: sessions as number,
   score: score as number,
   last_ms: Date.now() - (hoursAgo as number) * 3600e3,
}));
export const sameRepo = (a: RepoId, b: RepoId) =>
   `${a.owner}/${a.name}`.toLowerCase() === `${b.owner}/${b.name}`.toLowerCase();
/** A mock Session's GitHub repo, from its folder name. */
export const folderRepo = (folder: string): RepoId | null =>
   folder.includes("norepo") || folder.includes("nogh")
      ? null
      : folder.includes("spark")
        ? repo("supabase/spark")
        : repo("dswbx/harness");

const CHECK_NAMES = ["build", "test", "lint", "typecheck", "e2e", "docs"];

/** Made-up details of a mock PR, matching its check counts: failed checks first for a failing PR, pending for a
 * pending one. A pending PR with none passed: every check is required and expected (not reported yet), plus one
 * skipped check. */
export function mockPrDetails(pr: PrInfo): PrDetails {
   const open = pr.checks_total - pr.checks_passed;
   const waiting = pr.checks === "pending" && pr.checks_passed === 0;
   const checks: PrCheck[] = waiting
      ? [
           ...CHECK_NAMES.slice(0, pr.checks_total).map(
              (name): PrCheck => ({ name, state: "expected", url: null, required: true }),
           ),
           { name: "preview", state: "skipped", url: null },
        ]
      : CHECK_NAMES.slice(0, pr.checks_total).map((name, i) => ({
           name,
           state:
              i >= pr.checks_passed
                 ? pr.checks === "failing" && i === pr.checks_passed
                    ? "failed"
                    : "pending"
                 : "passed",
           url: `https://github.com/${pr.repo.owner}/${pr.repo.name}/actions/runs/${1000 + i}`,
        }));
   if (pr.checks === "failing" && open > 1)
      for (const c of checks.slice(pr.checks_passed)) c.state = "failed";
   const done = pr.state === "merged" || pr.state === "closed";
   return {
      body:
         pr.number % 3 === 0
            ? ""
            : `## What\n\n${pr.title}.\n\n- Keeps the old behavior behind a setting\n- Adds tests\n\nRun \`bun run test\` to check.`,
      base_ref: "main",
      head_ref: `${pr.author}/${pr.title
         .toLowerCase()
         .replace(/[^a-z0-9]+/g, "-")
         .slice(0, 40)}`,
      review_decision: done
         ? "approved"
         : pr.checks === "failing"
           ? "changes_requested"
           : "review_required",
      reviews: done
         ? [{ author: "reviewer", state: "approved" }]
         : pr.checks === "failing"
           ? [
                { author: "reviewer", state: "changes_requested" },
                { author: "helper", state: "commented" },
             ]
           : [],
      checks,
      labels: pr.number % 2 ? ["enhancement"] : ["bug", "ui"],
      linked_issues:
         pr.number % 2
            ? [
                 {
                    number: pr.number + 100,
                    title: "Make it faster",
                    url: `https://github.com/${pr.repo.owner}/${pr.repo.name}/issues/${pr.number + 100}`,
                    repo: pr.repo,
                 },
              ]
            : [],
   };
}
