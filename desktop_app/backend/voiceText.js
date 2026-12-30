"use strict";

// Text rules for voice calls: what an agent is told when the user is
// listening, which transcripts need a click before they are sent, and how a
// written reply becomes something worth hearing.

const { redactSecrets } = require("./auditRedact");
const { assessCommand } = require("./riskyCommands");

// Added to the message the agent gets (not to the one saved in the chat).
const VOICE_NOTE = [
  "[Cortex: the user spoke this message on a voice call, so a word may be misheard, and they are listening more than reading.",
  "Begin your final answer with what they should hear: <aloud>, then the spoken version, then </aloud> and a blank line. Cortex reads all of that out and does not show it.",
  "Write it the way a colleague would say it: the outcome first, then what matters about it and why, then anything you need from them. Usually three to six sentences, fewer when that says it all. When they ask for a length, keep to it; when they ask you to explain or for more detail without one, use about eight to twelve sentences.",
  "Only plain sentences in it: no markdown, code, file paths, lists or blank lines. After it, write the answer for the screen as usual, complete in itself, with everything important that you said aloud. Leave <aloud> out of remarks before a tool step.",
  "Cortex can do these for them: add the project NAME, open the project NAME, import projects from T3 Code, import projects from Claude Code, switch the model to NAME, set the effort to LEVEL, new chat, open the terminal, close the terminal, open settings, open the audit trail, hide the sidebar, end the call.",
  "When they ask for one of these in any words, Cortex missed it, so pass it on: run no tools for it, answer in a few words, and make the last line of your final answer exactly <cortex>ACTION</cortex>, with one action from that list. For example, for 'pull up WebApp, mate' or 'let's look at WebApp now', the whole answer is: Opening WebApp.\\n<cortex>open the project WebApp</cortex>\\nDo any other work they asked for first. You can't approve anything or change permissions.]",
].join(" ");

// Takes what the agent asks Cortex to do off its reply -> { text, action }.
const ACTION_LINE = /(^|\n)[ \t`]*<cortex>\s*([^<>\n]{1,120}?)\s*<\/cortex>[ \t`]*\s*$/;
function takeCortexAction(text) {
  const value = String(text || "");
  const match = ACTION_LINE.exec(value);
  return match ? { text: value.slice(0, match.index).trimEnd(), action: match[2] } : { text: value, action: "" };
}

// True when `line` (the last line so far) may still turn out to be the marker.
const OPEN_TAG = "<cortex>";
const CLOSE_TAG = "</cortex>";
function maybeAction(line) {
  const value = line.replace(/^[ \t`]*/, "");
  if (value.length < OPEN_TAG.length) return OPEN_TAG.startsWith(value);
  if (!value.startsWith(OPEN_TAG)) return false;
  const body = value.slice(OPEN_TAG.length);
  const end = body.indexOf("<");
  const action = end < 0 ? body : body.slice(0, end);
  if (action.trim().length > 120 || />|\S\s*\n\s*\S/.test(action)) return false;
  if (end < 0) return true;
  const tail = body.slice(end);
  if (tail.length < CLOSE_TAG.length) return CLOSE_TAG.startsWith(tail);
  return tail.startsWith(CLOSE_TAG) && /^[\s`]*$/.test(tail.slice(CLOSE_TAG.length));
}

// A reply arrives in pieces, and the marker is for Cortex, not for reading: a
// line that may be one waits until it is clear that it isn't.
class ActionHold {
  constructor() {
    this.held = "";
    this.lineStart = true;
  }

  // -> what can be shown now
  push(chunk) {
    const text = this.held + String(chunk || "");
    let from = this.lineStart ? 0 : text.indexOf("\n") + 1;
    let cut = text.length;
    while (this.lineStart || from > 0) {
      if (from < text.length && maybeAction(text.slice(from))) {
        cut = from;
        break;
      }
      const next = text.indexOf("\n", from);
      if (next < 0) break;
      from = next + 1;
    }
    this.held = text.slice(cut);
    const shown = text.slice(0, cut);
    if (shown) this.lineStart = shown.endsWith("\n");
    return shown;
  }

  // What is still held when the reply ends.
  rest() {
    const { held } = this;
    this.held = "";
    return held;
  }
}

// What the agent wrote to be heard, taken off its answer -> { text, aloud }.
// Without its end (Stop came first) it runs to the end of the text.
const ALOUD_OPEN = "<aloud>";
const ALOUD_CLOSE = "</aloud>";
const ALOUD_BLOCK = /(^|\n)[ \t`]*<aloud>([\s\S]*?)(?:<\/aloud>[ \t`]*(?:\s*(?=\n[ \t`]*<aloud>)|\s*)|$)/g;
function takeAloud(value) {
  const said = [];
  const text = String(value || "")
    // Several answers in one: their openings stand side by side.
    .replace(/<\/aloud>[ \t`]*(?=<aloud>)/g, "</aloud>\n")
    .replace(ALOUD_BLOCK, (match, before, words) => {
      said.push(words.trim());
      return before;
    });
  const aloud = said.filter(Boolean).join(" ");
  // Said and nothing else: then that is the answer to show as well.
  return { text: said.length ? text.trim() || aloud : text, aloud };
}

// Keeps those words off the screen while the answer arrives in pieces. If the
// end doesn't come, they are shown after all.
const ALOUD_MAX_CHARS = 6000;
class AloudHold {
  constructor() {
    Object.assign(this, { held: "", inside: false, lineStart: true, skipSpace: false });
  }

  // `active`: this turn is on a call. -> what can be shown now
  push(chunk, active = true) {
    let text = this.held + String(chunk || "");
    this.held = "";
    let shown = "";
    while (text) {
      if (this.inside) {
        const end = text.indexOf(ALOUD_CLOSE);
        if (end < 0 && text.length <= ALOUD_MAX_CHARS) {
          this.held = text;
          break;
        }
        this.inside = false;
        if (end < 0) {
          shown += text;
          break;
        }
        text = text.slice(end + ALOUD_CLOSE.length);
        Object.assign(this, { skipSpace: true, lineStart: true });
        continue;
      }
      if (this.skipSpace) {
        text = text.trimStart();
        if (!text) break;
        this.skipSpace = false;
      }
      const next = text.indexOf("\n");
      const line = next < 0 ? text : text.slice(0, next + 1);
      const words = line.replace(/^[ \t`]*/, "");
      if (active && this.lineStart && words.startsWith(ALOUD_OPEN)) {
        this.inside = true;
        text = text.slice(line.length - words.length + ALOUD_OPEN.length);
        continue;
      }
      if (active && this.lineStart && next < 0 && ALOUD_OPEN.startsWith(words)) {
        this.held = text;
        break;
      }
      shown += line;
      this.lineStart = next >= 0;
      text = text.slice(line.length);
    }
    return shown;
  }

  // The reply is over. Words without an end are part of the answer.
  rest() {
    const { held } = this;
    Object.assign(this, { held: "", inside: false });
    return held;
  }
}

const SUMMARY_MAX_WORDS = 130;
const FULL_MAX_WORDS = 400;

const RISKY_SPEECH = /\b(delete|erase|wipe|destroy|uninstall|reset|push|publish|deploy|release|merge|rm)\b/i;

// The same words describing what the software does, not what to do now:
// "a delete button", "where you can add one and delete it".
const FEATURE_SPEECH = [
  /\b(?:delete|erase|reset|publish|deploy|release|merge|push|uninstall)\s+(?:buttons?|icons?|links?|options?|keys?|menus?|confirmations?|dialogs?|pop-?ups?|notifications?|notes|conflicts?|endpoints?|routes?|handlers?)\b/gi,
  /\b(?:password|form|css)\s+reset\b/gi,
  // What it lets people do, then "..., and delete it" later in that sentence.
  /\b(?:(?:where|lets|letting|let)\s+(?:you|me|us|them|people|users?|anyone|someone|teammates?|customers?)|(?:so|so that|that)\s+(?:they|people|users?|anyone|someone|teammates?|customers?))\s+(?:can\s+|could\s+)?(?:(?!\b(?:then|now|please|also)\b)[^.!?;])*?\b(?:delete|erase|reset)\s+(?:it|them|one|ones|those|these|items?|entries)\b/gi,
  /\b(?:a way|an option|the option|the ability|be able)\s+to\s+(?:delete|erase|reset)\b/gi,
  // "The priority should go back and reset": a thing, not "you" or "we".
  /\b(?!(?:you|we|i|and|also|then|now|claude|codex|agent)\b)[a-z]+\s+should\s+(?:always\s+|also\s+)?reset\b/gi,
];

// Why this transcript should wait for a click, or "" to let it send itself.
function holdReason(text) {
  const value = String(text || "").trim();
  if (!value) return "Nothing was heard.";
  if (redactSecrets(value) !== value) return "This looks like it contains a secret. Type it instead.";
  const orders = FEATURE_SPEECH.reduce((rest, feature) => rest.replace(feature, " "), value);
  if (RISKY_SPEECH.test(orders) || assessCommand(value)) {
    return "This could delete or publish something, so check it first.";
  }
  return "";
}

function speakableLine(line) {
  return line
    .replace(/^\s*(?:#{1,6}\s+|>\s?|[-*+]\s+(?:\[[ xX]\]\s+)?|\d+[.)]\s+)/, "")
    .replace(/!\[[^\]]*\]\([^)]*\)/g, "")
    .replace(/\[([^\]]+)\]\([^)]*\)/g, "$1")
    .replace(/https?:\/\/\S+/g, "a link")
    .replace(/`([^`]*)`/g, "$1")
    // Paths: say the last part only.
    .replace(/(?:[A-Za-z]:)?(?:[\w.@~-]*[\\/]){1,}([\w.@-]+)(?::\d+)?/g, (match, last) => (/[\\/].*[\\/]|\.\w+/.test(match) ? last : match))
    .replace(/(\*\*|__|~~)(.*?)\1/g, "$2")
    .replace(/(^|\W)[*_](\S(?:.*?\S)?)[*_](?=\W|$)/g, "$1$2")
    // Quotes and brackets around a value; a version's ^ or ~.
    .replace(/["\u201c\u201d{}[\]<>|]|[\^~](?=\d)/g, "")
    .replace(/\s+/g, " ")
    .trim();
}

function paragraphs(markdown) {
  const withoutCode = String(markdown || "")
    .replace(/```[\s\S]*?(?:```|$)/g, "\n\n")
    .replace(/<[^>\n]+>/g, "");
  return withoutCode.split(/\n\s*\n/).map((block) => block.split("\n")
    .filter((line) => !/^\s*\|/.test(line) && !/^\s*(?:[-*_]\s*){3,}$/.test(line))
    .map(speakableLine)
    .filter(Boolean)
    .map((line) => (/[.!?:;,]$/.test(line) ? line : `${line}.`))
    .join(" ")).filter(Boolean);
}

function limitWords(text, max) {
  const sentences = text.match(/[^.!?]+(?:[.!?]+(?=\s|$)|[.!?]+(?=\S)[^.!?\s]*)*\s*/g) || [text];
  let out = "";
  let count = 0;
  for (const sentence of sentences) {
    const words = sentence.trim().split(/\s+/).length;
    if (out && count + words > max) break;
    out += sentence;
    count += words;
  }
  const words = out.trim().split(/\s+/);
  return words.length > max ? `${words.slice(0, max).join(" ")}...` : out.trim();
}

// A lone heading or a "Here is the summary:" lead-in says nothing by itself.
const isLeadIn = (block) => block.split(/\s+/).length < 5 || block.endsWith(":");

// The spoken summary of an answer that is still being written, as soon as the
// rest can't change it any more; "" until then. It waits for some words after
// it, because a remark before a tool step is not the answer, nor is one that
// says what the agent will do next: that waits for the end.
const WORDS_AFTER_OPENING = 12;
const STILL_TO_DO = /\b(?:I['\u2019]ll|I will|I['\u2019]m going to|I am going to|I need to|let me(?! know)|let['\u2019]s|(?:now|next|first),? I(?!['\u2019]d))\b/i;
function finishedOpening(markdown) {
  const value = String(markdown || "");
  for (const { index } of value.matchAll(/\n[ \t]*\n/g)) {
    const blocks = paragraphs(value.slice(0, index));
    if (!blocks.length || (blocks.length < 2 && isLeadIn(blocks[0]))) continue;
    if (value.slice(index).trim().split(/\s+/).length <= WORDS_AFTER_OPENING || STILL_TO_DO.test(value)) return "";
    return spokenReply(value.slice(0, index));
  }
  return "";
}

// mode "summary": the opening of the answer. mode "full": all of its prose.
function spokenReply(markdown, { mode = "summary" } = {}) {
  const blocks = paragraphs(redactSecrets(String(markdown || "")));
  if (!blocks.length) return "Done. The reply is on screen.";
  if (mode === "full") return limitWords(blocks.join(" "), FULL_MAX_WORDS);
  let text = blocks[0];
  if (blocks[1] && isLeadIn(text)) text = `${text} ${blocks[1]}`;
  return limitWords(text, SUMMARY_MAX_WORDS);
}

module.exports = { ActionHold, AloudHold, finishedOpening, takeAloud, takeCortexAction, VOICE_NOTE, holdReason, spokenReply };
