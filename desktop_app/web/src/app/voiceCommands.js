// Things said on a call that Cortex does itself, such as adding a project
// (that one can be typed as well).
// An agent can't change the app it runs in, so these are never sent to one.
// Anything that doesn't clearly match is an ordinary message for the agent.

import { clauses, core, isAside, tidy } from "./spokenClauses.js";
import { EFFORT_ORDER } from "./modelMenu.js";
import { NOTE_COMMANDS, runNoteCommand } from "./voiceNotes.js";
import { projectLabel, normalizeProject } from "./utils.js";

const plain = (text) => String(text || "").toLowerCase().replace(/[\u2018\u2019]/g, "'").replace(/[^a-z0-9'.,& ]+/g, " ").replace(/\s+/g, " ").trim();
const compact = (text) => plain(text).replace(/[^a-z0-9]/g, "");

const LEAD = /^(so|okay|ok|hey|hi|yes|yeah|well|now|also|and|then|please|cortex|just|can you|could you|would you|will you|i want you to|i want to|i need you to|i'd like you to|i'd like to|let's|go ahead and|you can)[, ]+/;
const TAIL = /[, ]+(please|too|as well|now|for me|here|thanks|thank you|(just )?(like|the way|same as) .*|(to|in|into|on|inside) (the |my |your |our )?(cortex|projects?|project (section|list)|list( of projects)?|sidebar|(left |side )?panel|app)( app| section| list| sidebar)?)$/;
const KIND = "(?:projects?|folders?|repos?|repositor(?:y|ies))";
const FILLER = "(?:(?:a|an|the|my|some|these|this|new|few|more|another|following) )*";
const ADD_NAMED = new RegExp(`^(?:add|import|include) ${FILLER}${KIND}(?: (?:for|called|named|from))*(?: (.+))?$`);
const ADD_TO_LIST = new RegExp(`^(?:add|import|include|put) (.+?) (?:as ${FILLER}${KIND}|(?:to|in|into) (?:the |my |your |our )?(?:cortex|${KIND}|sidebar|(?:left |side )?panel|list of projects)(?: (?:section|list|sidebar))?)$`);
const ADD_AS_KIND = new RegExp(`^(?:add|import|include) (.+?) ${KIND}$`);

function trimEnds(text) {
  let value = text.replace(/[.,& ]+$/, "");
  while (LEAD.test(value)) value = value.replace(LEAD, "");
  return value;
}
function trimTail(text) {
  let value = ` ${text}`;
  while (TAIL.test(value)) value = value.replace(TAIL, "");
  return value.replace(/[., ]+$/, "").trim();
}
const splitNames = (text) => trimTail(text || "")
  .split(/\s*(?:,|&|\band\b|\bplus\b|\balso\b)\s*/)
  .map((name) => name.replace(new RegExp(`^(?:the|my|a|an) |^${KIND} (?:for|called|named) | ${KIND}$`, "g"), "").trim())
  .filter(Boolean);

const OPENERS = "(?:open|switch|go|change|move|jump|hop|(?:take|bring|flip|put|swap|switch|move) me|show me|pull up|bring up|get me|head)(?: (?:over|back|in|on))*(?: (?:to|into|onto|on))?";
const PANELS = [
  ["settings", "(?:settings|preferences|options)"], ["terminal", "(?:terminal|console|shell)"],
  ["audit", "audit(?: (?:trail|log|page|history))?"], ["sidebar", "(?:sidebar|side panel|left panel|project panel)"],
];
const PANEL = new RegExp(`^(open|show|pop open|pop up|pull up|bring up|go to|launch|expand|unhide|close|hide|shut|collapse|minimi[sz]e)(?: me| up)? (?:(?:the|my|your|cortex|cortex's) )*(${PANELS.map(([, words]) => words).join("|")})(?: (?:panel|window|view|screen))?(?: up| down)?$`);
// "New chat" is often heard as "new charter". Only on its own: "make a new
// chart" is work.
const NEW_CHAT_HEARD = /^(?:start (?:a )?)?new (?:chart|charter|chats|chad)$/;
// Effort levels as people say them -> how the model list writes them.
const LEVELS = [["Minimal", "minimal|minimum"], ["Extra High", "extra[- ]?high|very high|x[- ]?high"], ["Max", "max(?:imum)?|highest|full"], ["Low", "low|lowest"], ["Medium", "medium|normal|default"], ["High", "high"]];
const LEVEL = LEVELS.map(([, words]) => words).join("|");
const EFFORT = "(?:(?:reasoning|thinking) )?effort(?: level)?";
const THE = "(?:(?:the|your|its|my|a|this chat's|claude's|codex's) )*";
const SET_EFFORT = new RegExp(`^(?:(?:set|change|switch|turn|put|bump|raise|lower|move|make|crank) )?${THE}${EFFORT}(?: (?:up|down|back))?(?: (?:to|on|at))? (${LEVEL})$`);
const AT_EFFORT = new RegExp(`^(?:(?:use|set|try|give me|(?:go|run|work|think)(?: (?:at|on|with))?|make it|(?:set|switch|change|turn|put|move|bump|go|crank)(?: (?:it|this|that|me))?(?: over| back| up| down)? (?:to|on|at|with)) )?${THE}(${LEVEL}) ${EFFORT}$`);
const STEP_EFFORT = new RegExp(`^(?:(raise|increase|turn up|bump up|crank up|up|more)|(lower|reduce|decrease|turn down|bump down|drop|less)) ${THE}${EFFORT}$`);
const WITH_LEVEL = new RegExp(`^(.+?)(?:,? (?:on|with|at|in|and))? ${THE}(${LEVEL})(?: ${EFFORT})?$`);
const levelOf = (words) => LEVELS.find(([, said]) => new RegExp(`^(?:${said})$`).test(words))?.[0] || "";

const NEW_CHAT = /^(?:clear|wipe) the slate(?: clean)?$|^(?:(?:clear the slate|start over|start fresh|start again) and )?(?:(?:start|open|make|create|begin|spin up|fire up|give me|get me|i need) )?(?:(?:up|me|a|an|another|brand|completely) )*(?:new|fresh|clean) (?:chat|conversation|thread|session)$/;
const MODEL_WORD = "(?:(?:ai|coding|language) )*(?:model|agent|provider|llm|brain)";
const SET_MODEL = new RegExp(`^(?:switch|change|flip|set|move|swap)(?: over)?(?: (?:the|my|this|your|to a different))*(?: ${MODEL_WORD}s?)+(?: over| back)? to (.+)$`);
const PUT_ON_MODEL = new RegExp(`^(?:put|run|do) (?:it|this|that|me|us|this chat) (?:on|with|over to) (.+?)( ${MODEL_WORD})?$`);
const TO_MODEL = new RegExp(`^(?:(?:switch|change|flip|swap|move|pivot|go)(?: me)?(?: over| back)? to|put me(?: back)? on|use|try|give me)(?: the)? (.+?)(?: ${MODEL_WORD})?$`);
const FOR_THIS = /(?: for (?:this|that|it|now|(?:this|the next) (?:one|chat|task|ticket|job))| instead| from now on)+$/;
// Everything between the verb and the name in "register an existing repo".
const ADD_VERB = "(?:add|import|include|put|register|bring in|bring|load|pull in|link|attach|hook up|chuck)";
const LOOSE_FILLER = "(?:(?:a|an|the|my|our|some|these|this|new|few|more|another|other|following|existing|local|one|extra) )*";
const LOOSE_KIND = "(?:project |code |git )?(?:projects?|folders?|repos?|repositor(?:y|ies)|director(?:y|ies)|codebases?)";
const PLACE = "(?: (?:from|on|in|off) (?:my |the |this )?(?:disk|drive|pc|computer|laptop|machine|hard drive|local))";
const LIST = "(?: (?:to|in|into|on|inside) (?:(?:the|my|your|our) )*(?:cortex(?:'s)?(?: (?:project list|projects?|list|sidebar|app))?|project (?:list|section|panel)|projects(?: (?:list|section))?|(?:workspace )?list(?: of projects)?|workspaces?|sidebar|(?:left |side )panel))";
const ADD_UNNAMED = new RegExp(`^${ADD_VERB} ${LOOSE_FILLER}(${LOOSE_KIND})${PLACE}?(${LIST})?$`);
const ADD_LOOSE = new RegExp(`^${ADD_VERB} ${LOOSE_FILLER}(.+?)(?: ${LOOSE_KIND})?${PLACE}?${LIST}$`);
const ADD_FOLDER = new RegExp(`^${ADD_VERB} ${LOOSE_FILLER}(.+?) ${LOOSE_KIND}${PLACE}?$|^${ADD_VERB} (.+?)${PLACE}$`);
const ADDS = new RegExp(`^${ADD_VERB} `);
const AS_KIND = new RegExp(` as ${FILLER}${KIND}$`);
const THAT_ONE = new RegExp(`^(?:it's |that's )?(?:the |my |called |named )+(.+?)(?: (?:one|${LOOSE_KIND}))?$`);
const IMPORT_WORDS = new RegExp(`^(?:(?:sync|import|pull|bring|get|copy|grab|load|fetch|add|in|over|across|and|all|of|my|the|our|those|these|existing|every|everything|already|have|has|${KIND}|workspaces?|folders|list|from|t3 ?code|t3|t 3|claude|cloud|code|desktop|app|i|into|to|cortex) ?)+$`);
const A_MODEL = /\b(?:claude|opus|sonnet|haiku|fable|gpt|codex|gemini|antigravity|neon|helium|hermes|grok|llama|deepseek|qwen|mistral)\b|\d/;
const NOT_A_PROJECT = /\b(?:files?|pages?|functions?|class|tests?|screens?|branch|line|tab|browser|url|site|website)$|\.[a-z]{1,5}$/;
const IMPORT_VERB = /^(?:sync|import|pull|bring|get|copy|grab|load|fetch|add)\b/;

function importFrom(text, all = text) {
  if (!IMPORT_VERB.test(text) || !IMPORT_WORDS.test(text) || !new RegExp(`${KIND}|everything|workspaces?`).test(text)) return null;
  // "Claude" is often heard as "cloud".
  const sources = [/\bt ?3\b|\bt3 ?code/.test(all) && "t3code", /\b(?:claude|cloud) (?:code|desktop)\b/.test(all) || /\b(?:claude|cloud)\b/.test(text) ? "claude" : ""].filter(Boolean);
  return sources.length ? { type: "importProjects", sources } : null;
}

// One part of what was said, without the talk around it.
function parsePart(text, next, before, all = "") {
  if (NEW_CHAT.test(text) || (NEW_CHAT_HEARD.test(text) && text === all.replace(/[.!, ]+$/, ""))) return { type: "newChat" };
  const always = text.replace(FOR_THIS, "");
  let match = SET_EFFORT.exec(always) || AT_EFFORT.exec(always);
  if (match) return { type: "setEffort", level: levelOf(match[1]) };
  match = STEP_EFFORT.exec(always.replace(/^(turn|bump|crank) (.*effort) (up|down)$/, "$1 $3 $2"));
  if (match) return { type: "setEffort", step: match[1] ? 1 : -1 };
  match = PANEL.exec(text);
  if (match) return { type: PANELS.find(([, words]) => new RegExp(`^${words}$`).test(match[2]))[0], show: !/^(close|hide|shut|collapse|minimi)/.test(match[1]) };
  const imported = importFrom(text, all);
  if (imported) return imported;
  match = ADD_UNNAMED.exec(text);
  // "Add a new folder" could well be about the code; "project" or the list is not.
  if (match && (match[2] || /project/.test(match[1]))) {
    const named = next && THAT_ONE.exec(next.core);
    return { type: "addProjects", names: named ? [named[1]] : [] };
  }
  match = SET_MODEL.exec(text);
  if (match) {
    const name = match[1].replace(FOR_THIS, "");
    return /^(?:that|this|it|that one|this one)$/.test(name) ? before?.core && { type: "setModel", name: before.core, from: before } : { type: "setModel", name };
  }
  match = PUT_ON_MODEL.exec(text);
  if (match) return { type: match[2] ? "setModel" : "switchTo", name: match[1] };
  match = new RegExp(`^${OPENERS} (?:(?:the|my|a|another|different) )*project (?:to |called |named )?(.+)$`).exec(text) || new RegExp(`^${OPENERS} (?:(?:the|my) )*(.+) project$`).exec(text);
  if (match) return { type: "openProject", name: match[1] };
  const target = text.replace(FOR_THIS, "");
  match = TO_MODEL.exec(target);
  if (match) return { type: "switchTo", name: match[1] };
  match = new RegExp(`^${OPENERS} (?:(?:the|my) )*(.+?)(?: (?:repo|folder|repository|codebase))?$`).exec(target);
  if (match && !/^(?:through|over|ahead)\b/.test(match[1]) && !NOT_A_PROJECT.test(match[1])) return { type: "switchTo", name: match[1], projectOnly: true };
  return null;
}

// What the list is called goes last ("add X to the projects section"), so
// look for it before trimming the end.
function parseAdd(sentence) {
  const text = trimEnds(sentence);
  // "Add a new folder for the tests" is work on the code.
  if (/^(?:add|include) (?:a |another |some )?(?:new )?(?:folders?|director(?:y|ies)) for\b/.test(text)) return null;
  const match = ADD_NAMED.exec(text) || ADD_TO_LIST.exec(text.replace(/[, ]+(please|too|as well|now|for me|thanks)$/, "")) || ADD_AS_KIND.exec(trimTail(text));
  return match ? { type: "addProjects", names: splitNames(match[1]) } : null;
}

// -> { type, ... } or null. Talk around it is allowed ("I have a standup, so
// open WebApp"); anything else that is asked for makes it one for the agent.
export function parseAppCommand(text) {
  const parts = clauses(text);
  // "Hide the sidebar and open the terminal."
  if (parts.length === 1 && / and /.test(parts[0].core)) {
    const commands = parts[0].core.split(/ and (?:then )?/).map((part) => parsePart(core(part)));
    if (commands.every((command) => command && !["addProjects", "importProjects", "switchTo"].includes(command.type))) return { type: "several", commands };
  }
  const found = parts.map((part, index) => parsePart(part.core, parts[index + 1], parts[index - 1], tidy(text)));
  // Changing your mind ("open A, open B instead"): the last one counts.
  const first = found.findIndex(Boolean);
  const at = /^(?:openProject|switchTo|setModel)$/.test(found[first]?.type) ? found.findLastIndex((command) => command?.type === found[first].type) : first;
  // "Use Opus, high effort."
  const effort = found.findIndex((command) => command?.type === "setEffort");
  if (at >= 0 && at !== effort && effort >= 0 && found[effort].level && /^(?:switchTo|setModel)$/.test(found[at].type)
    && parts.every((part, index) => index === at || index === effort || isAside(part))) {
    return { ...found[at], from: undefined, name: `${found[at].name} ${found[effort].level.toLowerCase()}` };
  }
  if (at >= 0) {
    const { from, ...command } = found[at];
    const others = parts.filter((part, index) => index !== at && part !== from && found[index]?.type !== command.type && !isAside(part)
      && !(command.names?.length === 1 && index === at + 1) && !/^(?:while|fresh|new)\b/.test(part.raw.replace(/^(?:uh|um|so|and|alright|okay|ok) /, "")));
    // The same thing said twice is fine: "fresh thread, open a new conversation".
    if (!others.length) return command;
  }
  // Names can hold commas ("add A, B and C"), so this one takes the sentence whole.
  const sentences = plain(tidy(text)).split(/\.(?= |$)/).map((part) => part.trim()).filter(Boolean);
  if (!sentences.length || sentences.length > 3) return null;
  const asked = parts.length > 1 ? parts.filter((part) => ADDS.test(part.core) || !isAside(part)) : parts;
  const loose = asked.length === 1 && ADD_LOOSE.exec(asked[0].core);
  if (loose) return { type: "addProjects", names: splitNames(loose[1]), listed: true };
  const folder = asked.length === 1 && !AS_KIND.test(asked[0].core) && ADD_FOLDER.exec(asked[0].core);
  if (folder) return { type: "addProjects", names: splitNames(folder[1] || folder[2]) };
  const add = parseAdd(sentences.at(-1));
  if (add?.names.length && /^(?:add|import) (?:the |my )?projects? /.test(trimEnds(sentences.at(-1)))) add.listed = true;
  return add?.names.length || (add && /project|cortex/.test(sentences.at(-1))) ? add : null;
}

// The same for a typed message, where only the project list is worth taking
// from the agent. `asking` is Cortex's open question, if it asked one.
export function parseTypedCommand(text, asking = null) {
  const chosen = asking && pickOptions(text, asking.options);
  if (chosen) return { type: "pick", chosen, rest: asking.rest };
  const command = parseAppCommand(text);
  return command?.type === "importProjects" || (command?.type === "addProjects" && command.names.length) ? command : null;
}

const ORDER = ["first", "second", "third", "fourth", "fifth"];
// The answer to "which one?": the chosen options, [] for none, or null when it
// wasn't an answer.
export function pickOptions(text, options) {
  const said = trimTail(trimEnds(plain(text)));
  if (/^(none|neither|no|nothing|skip|cancel|forget it|never ?mind)( of them)?$/.test(said)) return [];
  if (/^(both|all|all of them|both of them|everything)$/.test(said)) return options;
  const at = ORDER.findIndex((word) => new RegExp(`^(the )?${word}( one)?$`).test(said));
  if (at >= 0) return options[at] ? [options[at]] : null;
  const exact = options.filter((option) => compact(option.name) === compact(said));
  if (exact.length) return exact;
  const words = said.replace(/^(the|add) /, "").replace(/ (one|project|folder)$/, "").split(" ").filter((word) => word !== "and");
  const close = options.filter((option) => words.every((word) => compact(option.name).includes(compact(word))));
  if (close.length === 1) return close;
  const named = options.filter((option) => compact(said).includes(compact(option.name)));
  return named.length ? named : null;
}

const spokenName = (option) => option.name.replace(/[-_.]+/g, " ");
const list = (items, word = "and") => (items.length < 2 ? items.join("") : `${items.slice(0, -1).join(", ")} ${word} ${items.at(-1)}`);
// Folders with the same name are told apart by where they are.
const describe = (options) => options.map((option) => (options.some((other) => other !== option && compact(other.name) === compact(option.name))
  ? `${spokenName(option)} in ${option.parent}` : spokenName(option)));

const [nameOf, effortOf] = [0, 1].map((at) => (model) => String(model?.label || "").split(" · ")[at] || "");
const spokenModel = (model) => (effortOf(model) ? `${nameOf(model)}, ${effortOf(model).toLowerCase()} effort` : nameOf(model));

// "Codex" alone is what they already use from it, or else its usual model.
// "Opus on high" asks for a level too.
function findModel(name, app) {
  const { models, model: current } = app;
  const [, base, said] = WITH_LEVEL.exec(plain(name)) || [];
  if (base) {
    const level = levelOf(said);
    const usual = findModel(base, app);
    const same = usual && models.find((model) => model.group === usual.group && nameOf(model) === nameOf(usual) && effortOf(model) === level);
    if (same) return same;
    if (usual) return { missing: `${nameOf(usual)} doesn't have ${level.toLowerCase()} effort.` };
  }
  const wanted = plain(name).split(" ").map(compact).filter(Boolean);
  const matches = models.filter((model) => wanted.every((word) => compact(`${model.group} ${model.label}`).includes(word)));
  return matches.find((model) => model.id === current) || matches.find((model) => model.standard)
    || matches.find((model) => / · Medium$/.test(model.label)) || matches[0];
}

// app: { projects: [{ path }], models, model (the current id), findProjects(names) -> [{ name, matches }],
//        notes(change) -> { notes, removed? } for the open project,
//        importable() -> [{ path, sources, isProject }],
//        addProjects(paths), openProject(path), newChat(), setModel(id),
//        openSettings(), openAudit(), setTerminal(show), setSidebar(show) }
// -> { say, asking? }, or null when it was not a command after all.
export async function runAppCommand(command, app) {
  if (NOTE_COMMANDS.has(command.type)) return runNoteCommand(command, app);
  const have = (path) => app.projects.some((project) => normalizeProject(project.path) === normalizeProject(path));
  const add = (chosen, start = "") => {
    const fresh = chosen.filter((option) => !have(option.path));
    const old = chosen.filter((option) => have(option.path));
    if (fresh.length) app.addProjects(fresh.map((option) => option.path));
    return [
      start,
      fresh.length ? `Added ${list(describe(fresh))} to your projects.` : "",
      old.length ? `${list(describe(old))} ${old.length > 1 ? "were" : "was"} already there.` : "",
    ].filter(Boolean).join(" ");
  };
  const ask = (name, options, rest) => ({
    say: `I found ${options.length} folders for ${name}: ${list(describe(options))}. Which one?`,
    asking: { name, options, rest },
  });

  if (command.type === "pick") {
    const { chosen, rest } = command;
    const start = chosen.length ? add(chosen) : "Okay, I left it out.";
    const [next, ...others] = rest;
    if (!next) return { say: start };
    const asked = ask(next.name, next.options, others);
    return { ...asked, say: `${start} ${asked.say}` };
  }
  if (command.type === "several") {
    const results = [];
    for (const part of command.commands) results.push(await runAppCommand(part, app));
    const done = results.filter(Boolean);
    return done.length ? { say: done.map((result) => result.say).join(" "), after: () => done.forEach((result) => result.after?.()) } : null;
  }
  if (command.type === "addProjects") {
    if (!command.names.length) return { say: "Sure. Say add project, then the folder's name. You can name several." };
    const found = await app.findProjects(command.names);
    // Unless it was plainly about the list, it may be a request for the agent.
    if (!command.listed && !found.some((item) => item.matches.length)) return null;
    const sure = found.filter((item) => item.matches.length === 1).map((item) => item.matches[0]);
    const unsure = found.filter((item) => item.matches.length > 1).map((item) => ({ name: item.name, options: item.matches }));
    const missing = found.filter((item) => !item.matches.length).map((item) => item.name);
    const start = [
      sure.length ? add(sure) : "",
      missing.length ? `I couldn't find a folder called ${list(missing, "or")}.` : "",
    ].filter(Boolean).join(" ");
    if (!unsure.length) return { say: start };
    const [first, ...rest] = unsure;
    const asked = ask(first.name, first.options, rest);
    return { ...asked, say: `${start} ${asked.say}`.trim() };
  }
  if (command.type === "importProjects") {
    const label = list(command.sources.map((id) => (id === "claude" ? "Claude Code" : "T3 Code")));
    const all = (await app.importable()).filter((folder) => folder.isProject && folder.sources.some((id) => command.sources.includes(id)));
    const fresh = all.filter((folder) => !have(folder.path));
    if (!fresh.length) return { say: all.length ? `Your projects from ${label} are already here.` : `I didn't find any projects in ${label}.` };
    app.addProjects(fresh.map((folder) => folder.path));
    return { say: `Added ${fresh.length} ${fresh.length === 1 ? "project" : "projects"} from ${label}.` };
  }
  if (command.type === "setModel") {
    const model = findModel(command.name, app);
    if (!model && !A_MODEL.test(plain(command.name))) return null;
    if (!model) return { say: `I couldn't find a model called ${command.name}. The model menu shows the ones you have.` };
    if (model.missing) return { say: model.missing };
    await app.setModel(model.id);
    return { say: `Switched to ${spokenModel(model)}.` };
  }
  if (command.type === "openProject" || command.type === "switchTo") {
    const known = app.projects.map((project) => ({ name: projectLabel(project.path), path: project.path }));
    const match = known.find((option) => compact(option.name) === compact(command.name))
      || known.find((option) => compact(command.name).length > 3 && compact(option.name).startsWith(compact(command.name)));
    if (match) {
      await app.openProject(match.path);
      return { say: `Opened ${spokenName(match)}.` };
    }
    if (command.type === "openProject") {
      const [{ matches }] = await app.findProjects([command.name]);
      if (matches.length !== 1) return null;
      await app.openProject(matches[0].path);
      return { say: `Added and opened ${spokenName(matches[0])}.` };
    }
    const model = !command.projectOnly && findModel(command.name, app);
    if (!model) {
      // Not in the list yet, but a folder has exactly this name.
      const [{ matches }] = await app.findProjects([command.name]);
      const exact = matches.filter((option) => compact(option.name) === compact(command.name));
      if (exact.length !== 1) return null;
      await app.openProject(exact[0].path);
      return { say: `Added and opened ${spokenName(exact[0])}.` };
    }
    if (model.missing) return { say: model.missing };
    await app.setModel(model.id);
    return { say: `Switched to ${spokenModel(model)}.` };
  }
  if (command.type === "setEffort") {
    const current = app.models.find((model) => model.id === app.model);
    if (!current) return { say: "Pick a model first, then its effort." };
    const options = app.models.filter((model) => model.group === current.group && nameOf(model) === nameOf(current) && effortOf(model))
      .sort((a, b) => EFFORT_ORDER.indexOf(effortOf(a)) - EFFORT_ORDER.indexOf(effortOf(b)));
    if (options.length < 2) return { say: `${nameOf(current)} has no effort levels.` };
    const chosen = command.step ? options[options.indexOf(current) + command.step] : options.find((model) => effortOf(model) === command.level);
    if (!chosen) {
      return { say: command.step ? `It's already on ${effortOf(current).toLowerCase()}, the ${command.step > 0 ? "highest" : "lowest"} there is.`
        : `${nameOf(current)} has ${list(options.map((model) => effortOf(model).toLowerCase()))} effort.` };
    }
    await app.setModel(chosen.id);
    return { say: `${effortOf(chosen)} effort from your next message.` };
  }
  if (command.type === "newChat") {
    await app.newChat();
    return { say: "New chat. Go ahead." };
  }
  if (command.type === "terminal" || command.type === "sidebar") {
    await (command.type === "terminal" ? app.setTerminal : app.setSidebar)(command.show);
    return { say: `${command.show ? "Opened" : "Closed"} the ${command.type}.` };
  }
  if (!command.show) return null;
  // The call can't listen on these pages, so say so first.
  if (command.type === "settings") return { say: "Opening settings. I'll listen again when you're back in the chat.", after: app.openSettings };
  if (command.type === "audit") return { say: "Opening the audit trail. I'll listen again when you're back in the chat.", after: app.openAudit };
  return null;
}
