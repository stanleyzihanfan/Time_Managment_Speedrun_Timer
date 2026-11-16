// Why a run was folded into history. Kept as plain strings so old data keeps working.
export const SAVE_REASONS = {
  resetRun: "reset run",
  resetTimes: "reset times",
  resetTask: "reset time",
  load: "library load",
  delete: "delete",
  import: "import",
  manual: "manual",
  start: "previous run",
};

export const reasonLabel = (r) => r || "manual";
