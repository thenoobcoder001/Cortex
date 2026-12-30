// People don't speak in commands: "Uh, actually, can you end the call? I have
// a standup." This takes such a sentence apart into what it asks for and the
// talk around it, so that short patterns can recognise the part that matters.
// Plain JS, no React.

// How the recogniser writes a few names it doesn't know.
const HEARD_AS = [[/\bcord(?:ex|ecs|icks)\b/g, "cortex"], [/\b(?:clawed|clod|claud)\b/g, "claude"], [/\banti[- ]gravity\b/g, "antigravity"], [/\bside bar\b/g, "sidebar"], [/\bstand[- ]up\b/g, "standup"], [/\bno,? weight\b/g, "no, wait,"]];

export function tidy(text) {
  let value = String(text || "").toLowerCase().replace(/[\u2018\u2019]/g, "'").replace(/\u2026|\.{2,}/g, ",");
  for (const [heard, meant] of HEARD_AS) value = value.replace(heard, meant);
  // "Would you mind closing the terminal" -> "close the terminal".
  value = value.replace(/\b(?:(?:do|would) you )?mind (?:just )?([a-z]+)ing\b/g, (_, verb) => (/^(?:clos|chang|mak|giv|remov|tak|paus|terminat|hid|mov)$/.test(verb) ? `${verb}e` : verb.replace(/([^aeiouls])\1$/, "$1")));
  // Words that only add colour.
  value = value.replace(/\b(?:actually|even|really|currently|exactly|basically|literally|honestly|kindly|definitely|quite)\b,? ?/g, "");
  return value.replace(/\s+/g, " ").trim();
}

export const AGENT = "(?:(?:the|this|that|my|our) )?(?:(?:coding |ai |running )?agent|claude|codex|antigravity|hermes|assistant|bot)";

const LEAD = new RegExp(`^(?:${[
  "u+h+", "u+g+h+", "u+m+", "eh", "aye", "bon", "ya+r", "do one thing", "excuse me", "go on", "e+r+m*", "a+h+", "o+h+", "hm+", "huh", "yo", "hey(?: there)?", "hi", "so", "okay", "ok", "alright", "all right", "right", "well", "actually", "basically", "wait", "sorry",
  "oops", "whoa", "hold on", "hang on", "yeah", "yep", "yes", "sure", "no", "nah", "na", "nope", "bro", "dude", "man", "mate", "now", "also", "and", "then", "but", "please", "just", "maybe", "like", "cool", "great", "good", "perfect", "nice",
  "thanks", "thank you", "cortex", "(?:can|could|would|will) (?:you|we|i)(?: please| just)?", "let's", "lets", "let us", "let me", "i (?:want|need|would like)(?: you)? to", "i'd like(?: you)? to", "i wanna",
  "you can", "you should", "we can", "we should", "go ahead and", "feel free to", "try to", "i said", "i mean", "i meant", "for the next one", "next turn", "you know what", "hold everything(?: and)?",
].join("|")})(?=[ ]|$) ?`);
const TAIL = new RegExp(`(?: (?:${[
  "please", "thanks", "thank you", "now", "right now", "for me", "for now", "for today", "already", "bro", "dude", "man", "mate", "or what", "real quick", "quickly", "once", "as well", "too", "then", "okay", "ok", "right", "instead", "immediately", "completely", "here", "only", "in here", "in there", "for a (?:sec|second|minute|moment|bit)",
  "(?:so|while|before|because|since|cause|cuz|until) (?:that )?(?:i|we|you|it|my|the context)\\b.*",
].join("|")})|(?<!\\b(?:to|in|into|on|of|from|inside)) cortex)$`);

export function core(clause) {
  let value = clause.trim();
  for (let before = null; before !== value;) {
    before = value;
    value = value.replace(LEAD, "").trim();
  }
  for (let before = null; before !== value;) {
    before = value;
    value = ` ${value}`.replace(TAIL, "").trim();
  }
  return value;
}

const CORRECTION = /^(?:no,? wait|no,? sorry|wait,? no|actually no|no,? actually|scratch that|i mean|sorry)\b/;

// -> [{ raw, core }]. What was taken back ("open A, no wait, open B") is gone.
export function clauses(text) {
  const parts = tidy(text).split(/[.,;:!?]+(?=\s|$)|\s[-\u2013\u2014]\s|\sso (?=(?:let's|lets|please|just|can you|could you|we can|you can|go ahead)\b)/).map((part) => part.trim()).filter(Boolean);
  // "wait" and "no" on their own before the correction belong to it.
  const at = parts.findLastIndex((part, index) => index > 0 && (CORRECTION.test(part) || (/^(?:no|sorry)$/.test(part))));
  const kept = at > 0 && at < parts.length - (core(parts[at]) ? 0 : 1) ? parts.slice(at) : parts;
  return kept.map((raw) => ({ raw, core: core(raw) }));
}

// Talk that explains and asks for nothing: "I have a standup", "it's looping".
const LONGEST_ASIDE = 12;
// People give long reasons first: "I hit my limit five minutes ago, switch to Codex."
const LONGEST_REASON = 25;
const PERSONAL = /^(?:(?:oh|uh|um|so|wait|sorry|because|since|hold on|hang on|shoot|a second) )*(?:i|i'm|i've|i'll|my|we|we're|it|it's|this|that|that's|let's leave)\b/;
const NAME = new RegExp(`^${AGENT}$`);
const ASIDE = /^(?:i|i'm|i'll|i've|i'd|we|we're|we'll|we've|my|it|it's|its|that's|that|this is|he's|she's|they're|not|thanks|cheers|great|time|got to|gotta|have to|nothing|everything|all good|fresh|never ?mind|my bad|start over|this|(?:leave|skip) (?:it|this|that)|don't do anything|the (?:whole|entire|full) thing)\b/;
const REASON = /^(?:(?:uh|um|so|because|cause|cuz|and|but) )*i (?:want|need|have|wanna|just want|just need)(?: to)? (?:check|look|see|go|leave|think|take|test|compare|show|find|grab|hear|know|try)\b/;
const OPINION = new RegExp(`^${AGENT} (?:is|was|seems|looks|does|did|keeps|can't|can)\\b`);
const HARMLESS = /^(?:don't (?:let it|skip|need|give me|just give me|bother|worry|want)|see (?:if|how) it|pretend|what|hello|wrong)\b(?! (?:does|do|is|are|about|if|should|happens))/;
// What a request to the agent starts with, and conditions: "when the tests
// pass, end the call" has to wait for the tests, so it is the agent's.
const REQUEST = new RegExp(`^(?:${[
  "add|adjust|allow|analy[sz]e|apply|ask|audit|benchmark|build|bump|call|change|check|clean|close|comment|commit|compare|continue|convert|copy|create|debug|delete|deploy|describe|disable|do|document|don't|download|drop|edit|enable|ensure|explain|export|extract|figure",
  "find|finish|fix|format|generate|get|give|go|grab|handle|help|hide|hook|implement|import|improve|include|increase|inline|insert|inspect|install|investigate|keep|kill|leave|lint|list|load|log|look|lower|make|mark|merge|migrate|mock|move|never|open|optimi[sz]e|patch|pin|point",
  "pop|print|profile|pull|push|put|raise|read|rebase|rebuild|reduce|redo|refactor|reload|remove|rename|render|replace|rerun|reset|restart|restore|return|revert|review|rewrite|roll|run|save|scan|search|see|send|set|ship|show|simplify|skip|sort|split|squash|start|stash|stop|summari[sz]e",
  "switch|sync|take|tell|test|throw|track|trace|try|turn|undo|uninstall|update|upgrade|use|validate|verify|walk|wire|work|wrap|write",
  "if|when|once|after|until|unless|as soon as|before|first|next|finally|what|what's|where|how|why|which|who|is|are|does|did|has|should|must|there's|there are",
].join("|")})\\b`);
export function isAside({ raw = "", core: value }) {
  if (!value || NAME.test(value)) return true;
  const length = value.split(" ").length;
  if (length > LONGEST_ASIDE && (length > LONGEST_REASON || !PERSONAL.test(raw) || REQUEST.test(value))) return false;
  return ASIDE.test(value) || REASON.test(raw) || OPINION.test(value) || HARMLESS.test(value) || !REQUEST.test(value);
}

// True when one part is what `pattern` describes and the rest is talk.
export function asks(text, pattern) {
  const parts = clauses(text);
  const found = parts.filter((part) => pattern.test(part.core));
  return found.length > 0 && parts.every((part) => found.includes(part) || isAside(part));
}
