"use strict";

const fs = require("node:fs");
const path = require("node:path");
const { projectFinder } = require("../projectFinder");
const { VOICE_SAMPLE_RATE } = require("../voiceEngine");
const { holdReason, spokenReply } = require("../voiceText");

const MAX_VOCABULARY = 80;

// Names the recogniser should expect: the project, its files and packages.
function projectVocabulary(repoRoot) {
  if (!repoRoot) return [];
  const words = [path.basename(repoRoot)];
  try {
    const manifest = JSON.parse(fs.readFileSync(path.join(repoRoot, "package.json"), "utf8"));
    words.push(...Object.keys({ ...manifest.dependencies, ...manifest.devDependencies }));
  } catch { /* no package.json */ }
  try {
    words.push(...fs.readdirSync(repoRoot).filter((name) => /^[A-Za-z]/.test(name)));
  } catch { /* folder is gone */ }
  return [...new Set(words.map((word) => word.replace(/^@[^/]+\//, "")))]
    .filter((word) => word.length >= 3 && word.length <= 40)
    .slice(0, MAX_VOCABULARY);
}

async function handle(ctx) {
  const { method, pathname, body, reply, isLocal, service, speech, voice, assertRepoRoot } = ctx;
  if (!pathname.startsWith("/api/voice")) return false;

  // The microphone and the speakers are this PC's.
  if (!isLocal || !speech) {
    reply(403, { detail: "Voice calls are only available on the desktop." });
    return true;
  }

  // "speech" listens. "voice" speaks, with its full or its light model.
  const status = () => ({ ...speech.status(), voices: voice?.status() || null });
  const model = body?.model === "voice" && voice ? voice.chosen(body.quality).model : speech.model;
  if (method === "GET" && pathname === "/api/voice/status") {
    reply(200, status());
    return true;
  }
  if (method === "POST" && pathname === "/api/voice/model/download") {
    void model.download();
    reply(200, status());
    return true;
  }
  if (method === "POST" && pathname === "/api/voice/model/cancel") {
    model.cancel();
    reply(200, status());
    return true;
  }
  if (method === "POST" && pathname === "/api/voice/prepare") {
    // Get the voice ready too, so the first answer isn't late. A call works
    // without it, with a Windows voice.
    if (body.speaker) voice?.engine(body.quality).prepare().catch(() => {});
    if (body.projects) void projectFinder.prepare(service.config?.recentRepoRoots || []);
    await speech.prepare();
    reply(200, status());
    return true;
  }
  if (method === "POST" && pathname === "/api/voice/transcribe") {
    const repoRoot = body.repoRoot || service.repoRoot || "";
    assertRepoRoot(body.repoRoot || null, service);
    // Held in memory only: neither the audio nor the text is written here.
    const text = await speech.transcribe(Buffer.from(String(body.audio || ""), "base64"), {
      vocabulary: projectVocabulary(repoRoot),
    });
    reply(200, { text, hold: holdReason(text) });
    return true;
  }
  if (method === "POST" && pathname === "/api/voice/say") {
    if (!voice) throw new Error("The natural voice is not available.");
    const audio = await voice.engine(body.quality).say(body.text, { voice: body.voice, speed: body.speed });
    reply(200, { audio: audio.toString("base64"), sampleRate: VOICE_SAMPLE_RATE });
    return true;
  }
  if (method === "POST" && pathname === "/api/voice/spoken") {
    reply(200, { text: spokenReply(body.text, { mode: body.mode === "full" ? "full" : "summary" }) });
    return true;
  }
  return false;
}

module.exports = { handle, projectVocabulary };
