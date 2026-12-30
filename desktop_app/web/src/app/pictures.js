// What a picture in a chat may load. A picture on a server is fetched by the
// mere look at the chat, which tells the server about it and can carry text
// away in its address, so only pictures in the project are shown.

// { file } to show, { href, site } to offer as a link, or {} for neither.
export function pictureSource(address, repoRoot) {
  let text = String(address || "").trim();
  if (/^https?:/i.test(text) || /^[\\/]{2}/.test(text)) {
    try {
      const url = new URL(text.replace(/^[\\/]{2}/, "https://"));
      return url.host ? { href: url.href, site: url.host } : {};
    } catch {
      return {};
    }
  }
  text = text.replace(/^file:\/{3}(?!\/)/i, "").replace(/[?#].*$/s, "");
  try {
    text = decodeURIComponent(text);
  } catch { /* a "%" in the name itself */ }
  const [name, root] = [text, String(repoRoot || "")].map((path) => path.replaceAll("\\", "/"));
  // eslint-disable-next-line no-control-regex
  if (!name || !root || name.startsWith("//") || /[\0-\x1f]/.test(name)) return {};
  const rootParts = root.replace(/\/+$/, "").split("/");
  const absolute = /^[a-z]:\//i.test(name) || (name.startsWith("/") && root.startsWith("/"));
  if (!absolute && name.includes(":")) return {};
  const parts = absolute ? [] : [...rootParts];
  for (const part of name.split("/")) {
    if (part === "..") parts.pop();
    else if (part !== "." && (part || (absolute && !parts.length))) parts.push(part);
    if (!absolute && parts.length < rootParts.length) return {};
  }
  const inside = parts.length > rootParts.length && rootParts.every((part, at) => part.toLowerCase() === parts[at].toLowerCase());
  if (!inside) return {};
  const path = parts.map((part, at) => (at === 0 && /^[a-z]:$/i.test(part) ? part : encodeURIComponent(part))).join("/");
  return { file: path.startsWith("/") ? `file:${path.startsWith("//") ? "" : "//"}${path}` : `file:///${path}` };
}
