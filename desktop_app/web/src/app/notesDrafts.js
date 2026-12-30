// Project notes being typed in Settings. `ask(body)` talks to
// /api/projects/notes for one project and gives { notes }.

const unsaved = new Map(); // project -> text; kept when the page is left
let last = Promise.resolve();

export function typeNotes(repoRoot, text) {
  unsaved.set(repoRoot, text);
}

// Saves what was typed, one save after the other. Resolves with what to show.
export function saveNotes(repoRoot, ask) {
  last = last.then(async () => {
    const text = unsaved.get(repoRoot);
    if (text === undefined) return "";
    try {
      await ask({ text });
    } catch (error) {
      return `Not saved. ${error.message}`;
    }
    if (unsaved.get(repoRoot) === text) unsaved.delete(repoRoot);
    return "Saved.";
  });
  return last;
}

// The notes to show: text that could not be saved is still there, with why.
export async function openNotes(repoRoot, ask) {
  const status = await saveNotes(repoRoot, ask);
  if (unsaved.has(repoRoot)) return { notes: unsaved.get(repoRoot), status };
  return { notes: (await ask({})).notes, status: "" };
}
