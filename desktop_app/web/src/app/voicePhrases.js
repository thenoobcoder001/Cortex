// What short spoken phrases mean during a call, what Cortex says about its
// progress, and telling the user's words from Cortex's own voice. Plain JS.

import { AGENT, asks } from "./spokenClauses.js";

const plain = (text) => String(text || "").toLowerCase().replace(/[\u2018\u2019]/g, "'").replace(/[^a-z' ]+/g, " ").replace(/\s+/g, " ").trim();
const all = (...patterns) => new RegExp(`^(?:${patterns.join("|")})$`);
const either = (...tests) => (text) => tests.some((check) => check(text));
const says = (pattern) => (text) => asks(text, pattern);
const whole = (pattern) => (text) => pattern.test(plain(text));

export const isCancelPhrase = either(
  whole(/^(no )?(cancel( (that|it))?|scratch that|never ?mind|stop|wait|no wait)$/),
  says(all(
    "cancel (?:that|it)", "scratch (?:that|it)(?: last (?:bit|part))?", "never ?mind(?: that)?", "(?:forget|ignore|disregard|drop|skip) (?:it|that|this|that one|(?:that |the )?last (?:bit|part|one|thing|message)|what i (?:just )?said|everything i (?:just )?said|about (?:it|that))",
    "(?:don't|do not) send (?:it|that|this)", "(?:delete|throw away) (?:that|what i (?:just )?said)", "pretend i didn't say (?:anything|that|it)", "forget i said (?:anything|that|it)", "(?:dump|drop|delete|trash|discard) (?:that|this|the|my)(?: last)? message(?: and (?:don't|do not) send it)?",
  )),
);

// "and the call" and "in the call" are how "end the call" is often misheard. "Run the tests, then
// end the call" is for the agent, which can end the call when it is done.
const END_VERB = "(?:end|stop|finish|close|cut|disconnect|drop|leave|quit|terminate|kill|exit|(?:get|jump|hop) off|hang up|wrap up)(?: off| on| from)?";
const DONE = "(?:(?:i think |i guess )?(?:(?:that's|that is|that'll be|that will be) (?:all|it|everything|enough)|(?:we're|we are|i'm|i am) (?:all )?(?:done|finished|good))(?: (?:for|from) (?:now|today|me))?(?: here)?)";
const END_CALL = `(?:(?:(?:gotta|got to|have to|${DONE}) )?(?:(?:${END_VERB}|and) (?:(?:the|this|our|my) )?(?:(?:voice|phone) )?(?:call|phone|line)|(?:end|stop|close|quit|exit|turn off|leave|kill|disconnect) (?:(?:the|this) )?voice(?: (?:mode|chat))?|(?:end|stop|finish) (?:(?:the|this|our) )?conversation|hang up|disconnect|stop listening(?: and .*\\bcall)?)`
  + `|(?:good ?)?bye(?:[ -]?bye)?(?: ${AGENT})?|(?:talk to|see|speak to|catch) you(?: (?:later|soon|tomorrow|around))|(?:i'll )?(?:talk|speak) (?:later|soon|tomorrow))`;
export const isEndPhrase = either(whole(/^(and|in) (the |this )?(voice |phone )?call$/), says(new RegExp(`^(?:${AGENT} )?${END_CALL}(?: (?:bye|goodbye))?$`)));

const RUN = "(?:(?:the|this|that|your|whole|entire|current|running|agent|agent's) )*(?:run|task|job|turn|execution|work|thing|request|agent)";
export const isStopPhrase = says(all(
  `(?:stop|halt|abort|cancel|kill|terminate|pause|interrupt|quit|scrap|forget|drop|freeze|cut off)(?: (?:it|that|this|everything|all of it|whatever (?:it's|it is|you're|you are|he's) doing|what(?:ever)? you're (?:doing|working on|running)|${RUN}|${AGENT}))?(?: (?:working|running|there|right there))?(?: on (?:it|that|this))?`,
  "(?:don't|do not) let it (?:keep|continue|carry on)(?: running| going)?", "cut (?:it|that|this) off", "stop (?:working|running|doing (?:it|that|this)|right there)(?: on (?:it|that|this))?", `pull the plug(?: on (?:it|this|that|${AGENT}))?`, `tell ${AGENT} to stop`, `make (?:it|${AGENT}) stop`,
));

// Someone waiting for the agent asks in many ways.
const IT = `(?:it|this thing|that thing|you|he|she|that|this|everything|things|(?:the )?(?:task|work|run|job|build)|${AGENT})`;
export const isStatusPhrase = says(all(
  `(?:how's|how is|how are) ${IT} (?:going|doing|looking|coming(?: along)?|getting on)`, "how(?:'s| is) it going with .{1,40}",
  `what(?:'s| is| are|'re) ${IT} (?:doing|working on|up to|waiting(?: for| on)?|at)`, "what(?:'s| is) (?:happening|going on|up|(?:the |our )?(?:current |latest )?(?:status|progress|update|holdup|hold up|eta|state)|taking so long|it waiting for)",
  `(?:so )?why(?:'s| is| are|'re)? ?${IT}(?:'s| is| are)? (?:still )?(?:waiting|paused|stuck|stopped|blocked|taking so long|so slow|not (?:doing anything|moving))`, "(?:tell|show) me (?:where we(?:'re| are) (?:stuck|at)|what(?:'s| is) (?:happening|going on)|what .{1,20} is doing)",
  `why (?:did|does|has) ${IT} (?:just )?(?:stop|stopped|pause|paused|wait|hang|freeze|go quiet|go silent|take .{1,20})`,
  `(?:(?:give me|tell me|show me|i need|got|any|have you got|do you have|a|an|the|some|quick|current) )*(?:status|progress|updates?|news|eta)(?: (?:update|check|report))*(?: (?:on|from|for) (?:it|that|this|${AGENT}|.{1,30}))?`,
  `(?:is|are) ${IT} (?:still )?(?:(?:almost|nearly|all) )?(?:done|finished|ready|there|stuck|working|running|going|alive|thinking|waiting|close|complete|making (?:any )?progress)(?: (?:yet|on (?:it|that)))?(?:(?: or| still) .{1,30})?`,
  `(?:is|are) ${IT} still [a-z]+ing(?: .{1,40})?`, `(?:has|did|have) ${IT} (?:finish|finished|done|complete|completed|get|got|gotten)(?: (?:it|that|this|anything|anywhere|stuck|yet))*`,
  "(?:did|have) you (?:find|found|get|got|do|done|finish|finished|fix|fixed|see|seen)(?: (?:it|that|this|them|anything|something|the (?:file|folder|bug|problem|issue|answer)))?(?: yet)?",
  "(?:did|does) (?:it|that) work(?: yet)?", "what (?:did|have) you (?:find|found|done|got)(?: out)?(?: so far)?", "any luck(?: yet)?", "found (?:it|anything)(?: yet)?", "still (?:working|there|going|searching|looking)(?: on (?:it|that))?",
  "(?:how )?(?:much|many) (?:longer|more|steps)(?: .{1,30})?", `how (?:long|far)(?: along)?(?: (?:(?:is|are) ${IT}|will it take|to go|left|until .{1,20}))*`, "where are (?:you|we)(?: at)?(?: (?:with|on) .{1,30})?", `what (?:stage|step|part) (?:is|are) ${IT} (?:at|on|in)`, `did ${IT} finish(?: .{1,40})?`,
));

// An answer to an approval card, which only a click can give.
const ANSWER = "(?:allow|allowed|approve|approved|accept|accepted|confirm|deny|denied|decline|reject|refuse|permit|yes|no|ok|okay)";
const ANSWERED = "(?: (?:it|this|that|them|him|that one|this one|once|always|all|on|button|(?:(?:the|that|this|for|on) )*(?:card|request|command|approval(?: request)?|change|changes|edit|action|tool|file|permission|chat|one|time|session|prompt)|to (?:run|proceed|continue|do (?:it|that|this))))*";
const answersCard = says(all(
  `(?:(?:i|you|we) )?(?:(?:hit|click|press|tap|select|choose|push)(?: on)? )?(?:the )?${ANSWER}${ANSWERED}`, "(?:go ahead|do it|run it|proceed|continue|go for it|carry on)(?: (?:and )?(?:do|run|with) (?:it|that|this))?", "go",
  "(?:it )?looks (?:good|fine|ok|okay)(?: to me)?", "lgtm", "(?:that's|it's|this is) (?:fine|ok|okay|good|alright)(?: (?:with|by) me)?", "fine by me", "(?:you have |i give (?:you |it )?|give it |granted )?(?:my )?permission(?: granted)?", "say (?:yes|no) to (?:it|that|this)(?: one)?", "let it (?:through|run|go|do it|proceed|happen)", "(?:don't|do not) (?:allow|run|do|approve) (?:it|that|this)", "(?:don't|do not) let (?:it|that|this|them)(?: .{1,40})?",
));
const justYesOrNo = whole(/^((okay|ok|yes|yeah|yep|yup|sure|no|nope|nah|please|fine|alright|absolutely|of course|thanks)( |$))+$/);
export const isAnswerPhrase = either(answersCard, justYesOrNo);

const REPLY = "(?:(?:the|your|that|its|whole|full|entire|complete|last|latest|previous|final|agent's|claude's) )*(?:answer|reply|response|message|output|summary|bit|part|thing|sentence)";
const SAID = `what (?:you|it|he|${AGENT}) (?:just )?(?:said|wrote|told me)`;
const AGAIN = "(?:again|once more|one more time|back|a second time)";
export const isRepeatPhrase = says(all(
  `(?:say|repeat|replay|play|read|tell|give|run)(?: me)?(?: (?:that|it|this|${REPLY}|${SAID}))?(?: (?:to me|by me|for me|back))*(?: ${AGAIN})+`, `(?:repeat|replay|play back)(?: (?:that|it|this|yourself|${REPLY}|${SAID}))?`,
  "what (?:did you|was that|did it|did (?:claude|codex))(?: just)?(?: say)?", "come again", "say again", "pardon(?: me)?", "(?:i )?(?:didn't|did not|couldn't|could not) (?:quite )?(?:hear|catch|get) (?:that|you|it|properly|what you said)(?: .{1,20})?",
));
export const isReadAllPhrase = says(all(
  `(?:read|say|give|tell|speak|go through)(?: (?:me|out))* (?:all of what|all|everything|it all|(?:the )?(?:whole|full|entire|complete|rest|long)(?: (?:thing|version|of it))?|all of (?:it|that)|the (?:whole|full|entire|complete) ${REPLY}|(?:all|the rest) of ${REPLY})(?: (?:you|it|${AGENT}) (?:just )?(?:said|wrote))?(?: (?:out loud|aloud|out|to me|word for word|from (?:the )?(?:top|start|beginning)(?: to (?:the )?(?:bottom|end))?))*`,
  "(?:don't|do not) summari[sz]e(?: (?:it|that))?",
));

// "Explain it more in three or four lines": then the opening alone is too
// little to hear. Found anywhere in a request, unless a short answer is wanted.
const MORE = /^(?:(?:and|so|okay|ok|now|please|can you|could you|would you|will you|i want you to|just) )*(?:explain|describe)\b|\b(?:elaborate|expand on (?:it|that|this)|(?:walk|talk) me through|tell me (?:some |a (?:bit|little) )?more|(?:go|going) (?:deeper|into (?:more )?details?)|(?:in|with) (?:(?:more|full|great|greater|a lot of|some) )?(?:detail|details|depth)|explain (?:(?:it|that|this|me|to me|a bit|a little|some) )*(?:more|further|again|fully|properly|better)|(?:give me|i want|i need|say|tell me) (?:(?:a|the|some|much|bit) )*(?:more|longer|long|full|fuller|detailed) ?(?:detail|details|info|information|answer|explanation|version|about)?|(?:explain|describe|tell|say|answer|summari[sz]e)\b.{0,60}\b(?:lines|sentences|paragraphs))\b/;
const LESS = /\b(?:brief|briefly|shortly|quickly|(?:(?:in|just|only) )+(?:a|one) (?:\w+ )?(?:line|sentence|word)|(?:short|shorter|quick|quicker) (?:answer|version|summary|explanation|one))\b/;
export const asksForMore = (text) => MORE.test(plain(text)) && !LESS.test(plain(text));

const fileName = (label) => label.split(/[\\/\s]/).filter(Boolean).at(-1) || "a file";

// A step from the activity log as something to say. Commands are never read
// out word for word.
export function stepPhrase(step) {
  if (!step) return "";
  const label = String(step.label || "");
  if (step.kind === "read") return `Reading ${fileName(label)}`;
  if (step.kind === "edit") return `${/^Wrote/.test(label) ? "Writing" : "Editing"} ${fileName(label)}`;
  if (step.kind === "command") return /\btests?\b/i.test(label) ? "Running the tests" : "Running a command";
  return {
    search: "Searching the code",
    list: "Looking through the files",
    web: "Looking something up online",
    plan: "Planning the steps",
    agent: "Working with a sub-agent",
  }[step.kind] || "Using a tool";
}

export function approvalPhrase(approval = {}) {
  const who = approval.provider || "The agent";
  const what = approval.kind === "command" ? "run a command"
    : approval.kind === "file_change" ? `${/^write|create/i.test(approval.toolName || "") ? "write" : "change"} ${approval.path ? fileName(approval.path) : "a file"}`
      : "use a tool";
  // The reason comes from Cortex's own list of rules, never from the command.
  const why = /^Risky command: (.+)$/.exec(approval.risk || "")?.[1];
  const risk = why ? ` Careful, it ${why}.` : approval.risk ? " It looks risky." : "";
  return `${who} wants to ${what}.${risk} Please check it on screen.`;
}

// Sentences to speak one at a time, so the first can start before the rest is
// ready. Long ones are cut at a comma, or failing that a space; a long opening
// is cut at its first comma to start sooner.
const OPENING_LIMIT = 70;
export function speechPieces(text, limit = 220) {
  const pieces = [];
  for (const sentence of String(text || "").trim().split(/(?<=[.!?])\s+/)) {
    let rest = sentence;
    const comma = rest.search(/(?<=^.{20,}[,;:]) /);
    if (!pieces.length && rest.length > OPENING_LIMIT && comma > 0 && comma < limit) {
      pieces.push(rest.slice(0, comma));
      rest = rest.slice(comma + 1);
    }
    while (rest.length > limit) {
      const head = rest.slice(0, limit);
      const at = Math.max(head.lastIndexOf(", ") + 1, head.lastIndexOf("; ") + 1) || head.lastIndexOf(" ") || limit;
      pieces.push(rest.slice(0, at > 0 ? at : limit).trim());
      rest = rest.slice(at > 0 ? at : limit).trim();
    }
    if (rest) pieces.push(rest);
  }
  return pieces;
}

// Written one way and heard another ("18.2" / "eighteen point two").
const SPOKEN_SYMBOLS = new Set(("zero one two three four five six seven eight nine ten eleven twelve thirteen fourteen fifteen sixteen "
  + "seventeen eighteen nineteen twenty thirty forty fifty sixty seventy eighty ninety hundred thousand million "
  + "point dot slash dash percent text").split(" "));
const words = (text) => plain(text).replace(/'/g, "").split(" ").filter(Boolean);
const sameWord = (a, b) => a === b || (a.length >= 4 && b.length >= 4 && a.slice(0, 4) === b.slice(0, 4));

// The words that Cortex was not saying itself.
export function newWords(heard, spoken) {
  const own = words(spoken);
  return words(heard).filter((word) => !SPOKEN_SYMBOLS.has(word) && !own.some((other) => sameWord(word, other)));
}

// "Stop" said over Cortex is heard in the middle of its words.
export function stopOverEcho(heard, spoken) {
  const other = newWords(heard, spoken).join(" ");
  return /\bstop\b/.test(other) && isStopPhrase(other);
}

// Removes Cortex's own voice from what the microphone heard while it spoke.
export function withoutEcho(heard, spoken) {
  const text = String(heard || "").trim();
  const own = words(spoken);
  const all = words(text);
  if (!own.length || !all.length) return text;
  if (newWords(text, spoken).length < Math.max(1, all.length * 0.25)) return "";
  // Both voices: drop the opening run of words that Cortex was saying.
  const tokens = text.split(/\s+/);
  let skip = 0;
  for (let at = 0; at < own.length; at += 1) {
    let run = 0;
    while (run < tokens.length && at + run < own.length && sameWord(words(tokens[run])[0] || "", own[at + run])) run += 1;
    skip = Math.max(skip, run);
  }
  return skip >= 3 ? tokens.slice(skip).join(" ") : text;
}
