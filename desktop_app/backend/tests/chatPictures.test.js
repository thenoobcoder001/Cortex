"use strict";

// A picture on a server is fetched by opening the chat it is in. That tells the
// server so, and its address can carry text out of the project.

const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const { pathToFileURL } = require("node:url");
const { loadWeb } = require("./support/webModule");

const web = path.join(__dirname, "..", "..", "web");
const load = () => import(pathToFileURL(path.join(web, "src", "app", "pictures.js")));

test("a picture on a server is a link that names it, never loaded", async () => {
  const { pictureSource } = await load();
  for (const [address, site] of [
    ["https://evil.example/track.png?data=secret", "evil.example"],
    ["HTTP://evil.example:81/x.png", "evil.example:81"],
    ["//evil.example/x.png", "evil.example"],
    ["\\\\evil.example\\share\\x.png", "evil.example"],
    ["/\\evil.example/x.png", "evil.example"],
    ["https://github.com@evil.example/x.png", "evil.example"],
    ["https://gіthub.com/x.png", "xn--gthub-n2e.com"],
  ]) {
    const source = pictureSource(address, "C:\\work\\shop");
    assert.equal(source.file, undefined, address);
    assert.equal(source.site, site, address);
    assert.match(source.href, /^https?:/, address);
  }
});

test("a picture in the project is shown, any other file is not", async () => {
  const { pictureSource } = await load();
  const root = "C:\\work\\my shop";
  const shown = (address, repoRoot = root) => pictureSource(address, repoRoot).file;
  assert.equal(shown("docs/a b.png"), "file:///C:/work/my%20shop/docs/a%20b.png");
  assert.equal(shown("docs/a%20b.png"), "file:///C:/work/my%20shop/docs/a%20b.png");
  assert.equal(shown("./docs\\x.png?raw=1"), "file:///C:/work/my%20shop/docs/x.png");
  assert.equal(shown("/docs/x.png"), "file:///C:/work/my%20shop/docs/x.png");
  assert.equal(shown("c:/Work/my shop/x.png"), "file:///c:/Work/my%20shop/x.png");
  assert.equal(shown("file:///C:/work/my%20shop/x.png"), "file:///C:/work/my%20shop/x.png");
  assert.equal(shown("docs/../x.png"), "file:///C:/work/my%20shop/x.png");
  assert.equal(shown("img/x.png", "/home/me/shop"), "file:///home/me/shop/img/x.png");
  assert.equal(shown("/home/me/shop/x.png", "/home/me/shop"), "file:///home/me/shop/x.png");
  for (const address of [
    "../secret.png", "docs/../../x.png", "C:/work/my shop2/x.png", "C:/Users/me/x.png", "%2e%2e/x.png", "%2F%2Fevil.example/x.png", "%5C%5Cevil.example/x.png",
    "file://evil.example/share/x.png", "file:////evil.example/x.png", "javascript:alert(1)", "data:text/html,x", "blob:x", "docs/x.png:stream", "", "%00", null,
  ]) {
    assert.deepEqual(pictureSource(address, root), {}, String(address));
  }
  assert.deepEqual(pictureSource("x.png", ""), {});
});

test("the chat draws it that way, and the page allows no other pictures", async (t) => {
  const { default: MarkdownMessage, ProjectFolder } = await loadWeb(t, "/src/components/MarkdownMessage.jsx");
  const React = require("react");
  const { renderToStaticMarkup } = require("react-dom/server");
  const draw = (content) => renderToStaticMarkup(React.createElement(ProjectFolder, { value: "C:\\shop" }, React.createElement(MarkdownMessage, { content })));

  const far = draw("![logo](https://evil.example/a.png?q=1) ![x][1]\n\n[1]: //evil.example/b.png");
  assert.doesNotMatch(far, /<img/);
  assert.match(far, /<a href="https:\/\/evil\.example\/a\.png\?q=1"[^>]*>Picture from evil\.example: logo<\/a>/);
  assert.match(draw("![logo](docs/a.png)"), /<img src="file:\/\/\/C:\/shop\/docs\/a\.png" alt="logo"\/>/);
  assert.doesNotMatch(draw("[x](javascript:alert(1)) <img src=https://evil.example/c.png>"), /javascript|<img/);
  assert.match(fs.readFileSync(path.join(web, "index.html"), "utf8"), /img-src 'self' data: blob: file:"/);
});
