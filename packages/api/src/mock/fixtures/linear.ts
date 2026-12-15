import type {
   LinearIssue,
   LinearSettings,
   LinearState,
   LinearTeam,
   LinearWorkspace,
} from "../../generated";

/** A made-up Linear workspace for Issue Chips; the mock starts connected as `MOCK_LINEAR_USER`. */
export const MOCK_LINEAR_WORKSPACE: LinearWorkspace = { name: "Harness", url_key: "harness" };
export const MOCK_LINEAR_USER = "Sam Rivera";
export const MOCK_LINEAR_TEAMS: LinearTeam[] = [
   { key: "HAR", name: "Harness" },
   { key: "OPS", name: "Operations" },
];
export const MOCK_LINEAR_SETTINGS: Required<LinearSettings> = {
   prefixes: ["HAR"],
   issue_context: true,
   agent_tools: true,
};

const state = (name: string, type: LinearState["type"], color: string): LinearState => ({
   name,
   type,
   color,
});
const TRIAGE = state("Triage", "triage", "#bec2c8");
const BACKLOG = state("Backlog", "backlog", "#bec2c8");
const TODO = state("Todo", "unstarted", "#e2e2e2");
const DOING = state("In Progress", "started", "#f2c94c");
const REVIEW = state("In Review", "started", "#0f783c");
const DONE = state("Done", "completed", "#5e6ad2");
const CANCELED = state("Canceled", "canceled", "#95a2b3");

const label = (name: string, color: string) => ({ name, color });
const BUG = label("Bug", "#eb5757");
const FEATURE = label("Feature", "#bb87fc");
const INFRA = label("Infra", "#4cb782");
const IMPROVEMENT = label("Improvement", "#4ea7fc");

const [HAR, OPS] = MOCK_LINEAR_TEAMS as [LinearTeam, LinearTeam];
const ago = (hours: number) => new Date(Date.now() - hours * 3600e3).toISOString();

const issue = (
   team: LinearTeam,
   n: number,
   slug: string,
   title: string,
   st: LinearState,
   priority: [number, string],
   rest: Partial<LinearIssue>,
): LinearIssue => ({
   identifier: `${team.key}-${n}`,
   title,
   url: `https://linear.app/${MOCK_LINEAR_WORKSPACE.url_key}/issue/${team.key}-${n}/${slug}`,
   state: st,
   priority: priority[0],
   priority_label: priority[1],
   assignee: null,
   project: null,
   team,
   labels: [],
   description: null,
   updated_at: ago(5),
   ...rest,
});

const ME = MOCK_LINEAR_USER;
/** Every state type, a mix of priorities, labels, assignees and projects. */
export const MOCK_LINEAR_ISSUES: LinearIssue[] = [
   issue(HAR, 42, "release-v2026-12", "Release v2026.12", DOING, [2, "High"], {
      assignee: ME,
      project: "December release",
      milestone: "Code freeze",
      estimate: "3 points",
      labels: [FEATURE],
      description:
         "Cut the December release.\n\n- Freeze the changelog\n- Run the full test suite\n- Publish the build",
      updated_at: ago(2),
   }),
   issue(HAR, 480, "worktree-reliability", "Worktree reliability", REVIEW, [1, "Urgent"], {
      assignee: ME,
      project: "Reliability",
      labels: [BUG, INFRA],
      description:
         "Worktrees sometimes stay behind after a Session is deleted.\n\nFind the cause and clean them up on delete.",
      updated_at: ago(1),
   }),
   issue(HAR, 482, "cache-target", "Share the build cache between worktrees", TODO, [3, "Medium"], {
      assignee: ME,
      project: "Reliability",
      labels: [IMPROVEMENT],
      description: "Point every worktree at one cargo target dir to save build time.",
      updated_at: ago(30),
   }),
   issue(HAR, 487, "sqlite-busy", "SQLite busy errors in the index", BACKLOG, [4, "Low"], {
      labels: [BUG],
      description: "The search index sometimes fails with `database is locked` under load.",
      updated_at: ago(96),
   }),
   issue(
      HAR,
      490,
      "triage-crash-report",
      "Crash report: panel resize",
      TRIAGE,
      [0, "No priority"],
      {
         labels: [BUG],
         updated_at: ago(0.5),
      },
   ),
   issue(HAR, 455, "tidy-settings", "Tidy the settings pages", DONE, [3, "Medium"], {
      assignee: ME,
      labels: [IMPROVEMENT],
      description: "Group the settings into sections.",
      updated_at: ago(24 * 9),
   }),
   issue(OPS, 7, "rotate-signing-key", "Rotate the signing key", TODO, [2, "High"], {
      assignee: ME,
      project: "Security",
      labels: [INFRA],
      description: "Rotate the updater signing key before the end of the year.",
      updated_at: ago(12),
   }),
   issue(OPS, 12, "drop-old-mirror", "Drop the old package mirror", CANCELED, [0, "No priority"], {
      description: "Not needed any more.",
      updated_at: ago(24 * 20),
   }),
];

// Relations, from both sides as Linear gives them: HAR-42 has the sub-issues HAR-480 and HAR-482,
// and HAR-487 blocks HAR-480.
{
   const by = (key: string) => MOCK_LINEAR_ISSUES.find((i) => i.identifier === key)!;
   const ref = (key: string) => {
      const { identifier, url, title } = by(key);
      return { identifier, url, title };
   };
   by("HAR-42").children = [ref("HAR-480"), ref("HAR-482")];
   by("HAR-480").parent = ref("HAR-42");
   by("HAR-482").parent = ref("HAR-42");
   by("HAR-480").blocked_by = [ref("HAR-487")];
   by("HAR-487").blocks = [ref("HAR-480")];
}
