// "Remember that the API runs on port 4300": facts saved with the project, for
// every agent and chat there (backend/projectContext.js).
// Only what the user says gets here. An agent's hand-back does not, or it could
// leave instructions for every later chat.

import { clauses, isAside } from "./spokenClauses.js";

const START = "(?:(?:okay|ok|hey|hi|so|and|also|oh|right|alright|yeah|yes|now|please|just|cortex|can you|could you|would you|will you|i want you to|i need you to)[, ]+)*";
const HERE = "(?: (?:for|in|about|on|to) (?:this|the|my) project)?";
const NOTE = new RegExp(`^${START}(?:(?:always |please )?(?:remember|keep in mind|don't forget)|(?:make|take|save|add|leave) (?:a |another )?(?:project )?note|note(?: down)?|(?:add|save|put)(?: this| that)? (?:to|in) (?:the |my |our )?project(?:'s)? notes?)${HERE}(?: that,? |[:,] )(.+)$`, "i");
// "Remember that bug from yesterday" asks the agent about something.
const NOT_A_FACT = /^(?:(?:bug|time|thing|one|file|issue|error|function|page|screen|conversation|chat|crash|test|ticket|change|commit|idea|problem|feature|discussion|day|part|bit|weird|old|last|other)\b(?! (?:is|are|was|must|should|has|have|runs?|needs?|uses?|lives?)\b)|from\b|we (?:talked|discussed|spoke|had)\b)/i;
const READ = /^(?:(?:read|show|tell|give|list)(?: me| out| back)* (?:the |my |our |this )?(?:project(?:'s)? )?notes|what (?:do you|does cortex|have you) remember(?:ed)?(?: about (?:this|the|my) project)?|what(?:'s| is| are)(?: in)? (?:the |my |our )?(?:project(?:'s)? )notes)$/;
const FORGET = /^(?:forget|remove|delete|undo|scratch|drop|take back) (?:that|the last|my last|the latest|that last) (?:project )?note$/;

export function parseNoteCommand(text) {
  const said = String(text || "").replace(/[\u2018\u2019]/g, "'").replace(/\s+/g, " ").trim();
  const parts = clauses(said).filter((part) => part.core);
  if (parts.length === 1 && READ.test(parts[0].core)) return { type: "readNotes" };
  if (parts.length === 1 && FORGET.test(parts[0].core)) return { type: "forgetNote" };
  const match = NOTE.exec(said);
  if (!match || /\?|[.!] /.test(said)) return null;
  const note = match[1].replace(new RegExp(`(?:,? (?:please|thanks|thank you|okay|ok)|${HERE.slice(0, -1)})[.! ]*$`, "i"), "").replace(/[.! ]+$/, "").trim();
  if (note.split(" ").length < 3 || NOT_A_FACT.test(note)) return null;
  // "..., and add a logout button" is work, so the agent gets all of it.
  const [, ...rest] = note.split(/[,;] (?:and |then |so |but )*|\band then /i);
  if (rest.some((part) => !isAside(clauses(part)[0] || {}))) return null;
  return { type: "remember", note: note[0].toUpperCase() + note.slice(1) };
}

export const NOTE_COMMANDS = new Set(["remember", "readNotes", "forgetNote"]);

// app.notes(change) saves or reads -> { notes, removed? }
export async function runNoteCommand(command, app) {
  const save = async (change) => {
    try {
      return await app.notes(change);
    } catch (error) {
      return { problem: String(error?.message || error) };
    }
  };
  if (command.type === "remember") {
    const { problem } = await save({ add: command.note });
    return { say: problem || `Noted for this project: ${command.note}.` };
  }
  if (command.type === "forgetNote") {
    const { problem, removed } = await save({ removeLast: true });
    return { say: problem || (removed ? `Removed the note: ${removed}.` : "There are no notes for this project.") };
  }
  const { problem, notes } = await save({});
  const lines = String(notes || "").split("\n").map((line) => line.replace(/^\s*[-*] /, "").replace(/[. ]+$/, "").trim()).filter(Boolean);
  if (problem || !lines.length) return { say: problem || "There are no notes for this project yet. Say \"remember that\", and then the fact." };
  const more = lines.length > 5 ? ` And ${lines.length - 5} more, in settings, under Memory.` : "";
  return { say: `${lines.slice(0, 5).join(". ")}.${more}` };
}
