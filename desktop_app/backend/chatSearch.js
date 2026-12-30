"use strict";

const fs = require("node:fs");
const path = require("node:path");
const { setImmediate: nextTurn } = require("node:timers/promises");
const { ProjectChatStore } = require("./chatStore");
const { chatTitle } = require("./sessionShared");
const { SAFE_ID } = require("./turnChanges");

// Finds chats by what was said in them, across projects. Files are read in
// small groups and the loop is let go often, so running chats don't notice.
// The text is kept while someone is searching, so the next keystroke does not
// read the files again.

const MIN_QUERY = 3;
const MAX_CACHE_CHARS = 16 * 1024 * 1024;
const FORGET_MS = 2 * 60_000;
const READ_AT_ONCE = 8;
const LONGEST_TURN_MS = 8;
const SNIPPET_BEFORE = 24;
const SNIPPET_LENGTH = 110;

const cache = new Map(); // file -> { stamp, size, messages: [{ text, lower }] }
let cachedChars = 0;
let forgetTimer = null;

function forget(file) {
  cachedChars -= cache.get(file)?.size || 0;
  cache.delete(file);
}

function remember(file, entry) {
  forget(file);
  cache.set(file, entry);
  cachedChars += entry.size;
  for (const oldest of cache.keys()) {
    if (cachedChars <= MAX_CACHE_CHARS) break;
    forget(oldest);
  }
}

// The file as text, or null when it is known already or gone.
async function readChanged(file) {
  try {
    const { mtimeMs, size } = await fs.promises.stat(file);
    const stamp = `${mtimeMs}:${size}`;
    if (cache.get(file)?.stamp === stamp) return null;
    return { stamp, raw: await fs.promises.readFile(file, "utf8") };
  } catch {
    forget(file);
    return null;
  }
}

function messagesOf(raw) {
  let messages = [];
  try {
    messages = JSON.parse(raw).messages;
  } catch { /* being written right now, or damaged */ }
  return (Array.isArray(messages) ? messages : [])
    .filter((message) => message?.role === "user" || message?.role === "assistant")
    .map((message) => {
      const text = String(message.content || "").replace(/\s+/g, " ");
      return { text, lower: text.toLowerCase() };
    });
}

function snippet(text, at) {
  const start = Math.max(0, at - SNIPPET_BEFORE);
  const part = text.slice(start, start + SNIPPET_LENGTH).trim();
  return `${start > 0 ? "…" : ""}${part}${start + SNIPPET_LENGTH < text.length ? "…" : ""}`;
}

function listAll(repoRoots) {
  const chats = [];
  for (const repoRoot of new Set(repoRoots)) {
    try {
      const store = new ProjectChatStore(repoRoot);
      const dir = store.storeDir;
      for (const item of store.loadIndex()) {
        if (typeof item?.chat_id === "string" && SAFE_ID.test(item.chat_id)) chats.push({ repoRoot, item, file: path.join(dir, `${item.chat_id}.json`) });
      }
    } catch { /* another program holds the list */ }
  }
  return chats.sort((a, b) => String(b.item.updated_at || "").localeCompare(String(a.item.updated_at || "")));
}

// Every word has to be in the same message. Newest chats first. `isCurrent`
// says whether the answer is still wanted.
async function searchChats(query, repoRoots, { limit = 20, isCurrent = () => true } = {}) {
  const phrase = String(query || "").replace(/\s+/g, " ").trim().toLowerCase();
  if (phrase.length < MIN_QUERY) return [];
  clearTimeout(forgetTimer);
  forgetTimer = setTimeout(() => [...cache.keys()].forEach(forget), FORGET_MS);
  forgetTimer.unref?.();

  const words = phrase.split(" ");
  const chats = await listAll(repoRoots);
  const found = [];
  let turnStarted = performance.now();
  for (let from = 0; from < chats.length && found.length < limit; from += READ_AT_ONCE) {
    const group = chats.slice(from, from + READ_AT_ONCE);
    const changed = await Promise.all(group.map(({ file }) => readChanged(file)));
    for (const [at, { repoRoot, item, file }] of group.entries()) {
      if (performance.now() - turnStarted > LONGEST_TURN_MS) {
        await nextTurn();
        turnStarted = performance.now();
      }
      if (!isCurrent()) return [];
      let messages = cache.get(file)?.messages;
      if (changed[at]) {
        messages = messagesOf(changed[at].raw);
        remember(file, { stamp: changed[at].stamp, messages, size: messages.reduce((sum, { text }) => sum + text.length * 2, 0) });
      }
      const hit = messages?.find(({ lower }) => lower.includes(phrase))
        || messages?.find(({ lower }) => words.every((word) => lower.includes(word)));
      if (!hit) continue;
      const exact = hit.lower.indexOf(phrase);
      found.push({
        file,
        chat: {
          chatId: item.chat_id,
          repoRoot,
          title: chatTitle(item.title),
          snippet: snippet(hit.text, exact >= 0 ? exact : hit.lower.indexOf(words[0])),
        },
      });
    }
  }
  // One deleted while the others were read must not show any more.
  return found.slice(0, limit).filter(({ file }) => fs.existsSync(file)).map(({ chat }) => chat);
}

module.exports = { searchChats };
