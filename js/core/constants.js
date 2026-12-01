// Storage keys
export const KEY = "timerOrganizer.v1";
export const LIB_KEY = "timerOrganizer.library.v1";
export const RUNS_KEY = "timerOrganizer.runs.v1";
export const CFG_KEY = "timerOrganizer.firebase";
export const PREF_KEY = "timerOrganizer.prefs";
export const PENDING_TOAST_KEY = "timerOrganizer.pendingToast";
export const ALIAS_KEY = "timerOrganizer.aliases.v1";

// Data format version. Bump when the saved shape changes (sanitize() must understand old data).
// 3: history splits carry their own id, so a single point is addressable.
export const SCHEMA = 3;

// Default cap on stored run-history entries. 0 and -1 both mean "keep forever".
export const DEFAULT_HISTORY_CAP = 300;

// Dev mode is per-device and only reachable with this query param (or a long-press on the version).
export const DEV_PARAM = "dev";

// Tag colors. To add one: add it here, then add --tag-<id> in css/theme.css
// and a ".c-<id>" rule in css/tags.css.
export const TAG_COLORS = [
  { id: "red", label: "Red" },
  { id: "orange", label: "Orange" },
  { id: "yellow", label: "Yellow" },
  { id: "green", label: "Green" },
  { id: "blue", label: "Blue" },
  { id: "purple", label: "Purple" },
  { id: "gray", label: "Gray" },
];
export const MAX_TAG_NAME = 30;

// Sort choices for the task list. To add one, add it here and in compare() in features/listbar.js.
export const SORTS = [
  { id: "created", label: "Time created" },
  { id: "name", label: "Name" },
  { id: "remaining", label: "Time remaining" },
  { id: "estimate", label: "Estimated time" },
  { id: "spent", label: "Time spent" },
];

// Export formats for analytics. To add one, add it here and a branch in features/exporter.js.
export const EXPORT_FORMATS = [
  { id: "csv", label: "CSV", ext: "csv", mime: "text/csv;charset=utf-8" },
  { id: "json", label: "JSON", ext: "json", mime: "application/json;charset=utf-8" },
  { id: "md", label: "Markdown", ext: "md", mime: "text/markdown;charset=utf-8" },
  { id: "html", label: "HTML report", ext: "html", mime: "text/html;charset=utf-8" },
];

// What an analytics export covers.
export const EXPORT_SCOPES = [
  { id: "summary", label: "One row per task" },
  { id: "runs", label: "One row per split (raw)" },
  { id: "both", label: "Task summary + raw splits" },
];
