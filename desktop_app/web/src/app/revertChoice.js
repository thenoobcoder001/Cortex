// What the confirm step of a revert offers, and what it says about each file.

// Everything that changed in the project during a turn is listed with it, also
// what the person or another chat did meanwhile. `doubt` is the backend's word
// for a file that may not be the agent's; see doubt() in turnChanges.js.
const DOUBTS = {
  unnamed: "None of the agent's edits names this file. A command it ran may have changed it, or you did, or another chat.",
  later: "This file changed again after the agent's last edit to it: by a command it ran, by you, or by another chat.",
  unknown: "This turn is from an older Cortex, which did not note what the agent edited.",
};

export const doubtText = (file) => DOUBTS[file?.doubt] || "";

// The files that can still go back: the agent's (ticked at first), those that
// may be someone else's (not ticked), and those that can't.
export function revertChoices(files) {
  const left = (files || []).filter((file) => file.status !== "reverted");
  const can = left.filter((file) => file.revertable);
  return {
    sure: can.filter((file) => !file.doubt),
    doubtful: can.filter((file) => file.doubt),
    blocked: left.filter((file) => !file.revertable),
  };
}

export const countFiles = (count) => (count === 1 ? "1 file" : `${count} files`);
