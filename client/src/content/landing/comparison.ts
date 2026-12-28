export const COMPARISON: {
  feature: string;
  ours: boolean;
  theirs: boolean;
}[] = [
  { feature: "Real-time conflict-free sync", ours: true, theirs: true },
  { feature: "Live cursors & presence", ours: true, theirs: true },
  { feature: "Version history & restore", ours: true, theirs: true },
  { feature: "Live comments & permissions", ours: true, theirs: true },
  { feature: "Export to .docx & .pdf", ours: true, theirs: true },
  { feature: "Open-source & self-hostable", ours: true, theirs: false },
  { feature: "Bring your own AI key", ours: true, theirs: false },
  { feature: "No paid tiers, ads, or tracking", ours: true, theirs: false },
];
