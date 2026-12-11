export const PANELS = ["Changes", "Files", "Tasks"] as const;
export type Panel = (typeof PANELS)[number];

export type Row = { id: string; label: string };

export const ROWS: Record<Panel, Row[]> = {
  Changes: [
    { id: "ch1", label: "Update login form" },
    { id: "ch2", label: "Fix signup redirect" },
    { id: "ch3", label: "Add database index" },
  ],
  Files: [
    { id: "f1", label: "auth.ts" },
    { id: "f2", label: "schema.sql" },
    { id: "f3", label: "README.md" },
  ],
  Tasks: [
    { id: "t1", label: "Write API notes" },
    { id: "t2", label: "Review signup flow" },
    { id: "t3", label: "Migrate database" },
  ],
};

export const PARAGRAPHS: Record<Panel, string> = {
  Changes:
    "Three changes are ready for review. The login form now validates the email field before it sends the request. The signup redirect sends new users to the welcome page.",
  Files:
    "These files changed in this session. The auth module holds the login and signup handlers. The schema file defines the users table and the session table.",
  Tasks:
    "Open tasks for this project. The API notes still need examples. The database migration must run before the next release.",
};

export const MESSAGES: Row[] = [
  { id: "m1", label: "Can you make the login box bigger?" },
  { id: "m2", label: "Sure. I will change the size and keep the layout." },
  { id: "m3", label: "Also move the API notes next to the database." },
  { id: "m4", label: "Done. The note is now placed beside the database block." },
];
