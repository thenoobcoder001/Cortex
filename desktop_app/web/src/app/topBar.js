// The one bar above the chat: more than one would push the chat down. What
// needs the person comes first, then what could be lost, then what is only
// said once; the next one shows when the first is gone.
export function topBar({ pairing, error, unsaved, auditProblem, phoneProjects, interrupted }) {
  if (pairing) return "pairing";
  if (unsaved) return "unsaved";
  if (error) return "error";
  if (auditProblem) return "audit";
  if (phoneProjects) return "phone";
  return interrupted ? "interrupted" : "";
}
