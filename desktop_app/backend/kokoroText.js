"use strict";

// Text to the phonemes Kokoro was trained on. The clean-up rules follow
// kokoro.js (Apache-2.0, github.com/hexgrad/kokoro).

const PUNCTUATION = /(\s*[;:,.!?—…"“”()]+\s*)+/g;

// Kokoro's symbols; the position is the token id.
const TOKENS = {
  $: 0, ";": 1, ":": 2, ",": 3, ".": 4, "!": 5, "?": 6, "—": 9, "…": 10, '"': 11, "(": 12, ")": 13, "“": 14, "”": 15, " ": 16,
  "\u0303": 17, ʣ: 18, ʥ: 19, ʦ: 20, ʨ: 21, ᵝ: 22, ꭧ: 23, A: 24, I: 25, O: 31, Q: 33, S: 35, T: 36, W: 39, Y: 41, ᵊ: 42,
  a: 43, b: 44, c: 45, d: 46, e: 47, f: 48, h: 50, i: 51, j: 52, k: 53, l: 54, m: 55, n: 56, o: 57, p: 58, q: 59, r: 60,
  s: 61, t: 62, u: 63, v: 64, w: 65, x: 66, y: 67, z: 68, ɑ: 69, ɐ: 70, ɒ: 71, æ: 72, β: 75, ɔ: 76, ɕ: 77, ç: 78, ɖ: 80,
  ð: 81, ʤ: 82, ə: 83, ɚ: 85, ɛ: 86, ɜ: 87, ɟ: 90, ɡ: 92, ɥ: 99, ɨ: 101, ɪ: 102, ʝ: 103, ɯ: 110, ɰ: 111, ŋ: 112, ɳ: 113,
  ɲ: 114, ɴ: 115, ø: 116, ɸ: 118, θ: 119, œ: 120, ɹ: 123, ɾ: 125, ɻ: 126, ʁ: 128, ɽ: 129, ʂ: 130, ʃ: 131, ʈ: 132, ʧ: 133,
  ʊ: 135, ʋ: 136, ʌ: 138, ɣ: 139, ɤ: 140, χ: 142, ʎ: 143, ʒ: 147, ʔ: 148, "ˈ": 156, "ˌ": 157, "ː": 158, "ʰ": 162, "ʲ": 164,
  "↓": 169, "→": 171, "↗": 172, "↘": 173, ᵻ: 177,
};
const MAX_TOKENS = 510;

// Things in answers about code that a general reader gets wrong.
function readable(text) {
  return String(text || "")
    .replace(/[‘’]/g, "'")
    .replace(/[^\S ]/g, " ")
    .replace(/(\d),(?=\d{3}\b)/g, "$1")
    // Versions: 18.2.0 -> 18 point 2 point 0
    .replace(/\d+(\.\d+)+/g, (number) => number.split(".").join(" point "))
    // File names: auth.js -> auth dot J S
    .replace(/([\w-])\.(js|jsx|ts|tsx|css|md|py|html|yml|sql)\b/gi, (_all, before, type) => `${before} dot ${type.toUpperCase().split("").join(" ")}`)
    .replace(/([\w-])\.json\b/gi, "$1 dot jason")
    .replace(/(\w)\.(?=[a-z])/g, "$1 dot ")
    .replace(/\bjson\b/gi, "jason")
    // camelCase and snake_case read as words
    .replace(/([a-z])([A-Z])/g, "$1 $2")
    .replace(/_+/g, " ")
    .replace(/(\d)-(?=\d)/g, "$1 to ")
    .replace(/ {2,}/g, " ")
    .trim();
}

async function toPhonemes(text, phonemize, language) {
  const parts = [];
  const words = async (piece) => {
    if (piece.trim()) parts.push((await phonemize(piece, language)).join(" "));
  };
  const clean = readable(text);
  let at = 0;
  for (const match of clean.matchAll(PUNCTUATION)) {
    await words(clean.slice(at, match.index));
    parts.push(match[0]);
    at = match.index + match[0].length;
  }
  await words(clean.slice(at));
  return parts.join("")
    .replace(/ʲ/g, "j").replace(/r/g, "ɹ").replace(/x/g, "k").replace(/ɬ/g, "l")
    .replace(/ z(?=[;:,.!?—…"“” ]|$)/g, "z")
    .trim();
}

function toTokens(phonemes) {
  const ids = [...phonemes].map((symbol) => TOKENS[symbol]).filter((id) => id !== undefined);
  return ids.slice(0, MAX_TOKENS);
}

module.exports = { MAX_TOKENS, readable, toPhonemes, toTokens };
