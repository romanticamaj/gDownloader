// A layout the planner refuses. `reason` is a stable code the interface translates.
export function unsupported(reason, detail) {
  const error = new Error(`Unsupported layout: ${reason}${detail ? ` (${detail})` : ''}`);
  error.reason = reason;
  return error;
}
