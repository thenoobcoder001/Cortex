const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");

const { folderRoots, listFolders } = require("../routes/config");

function makeTree() {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "cortex-folders-"));
  fs.mkdirSync(path.join(root, "beta-app", ".git"), { recursive: true });
  fs.mkdirSync(path.join(root, "Alpha"));
  fs.mkdirSync(path.join(root, ".hidden"));
  fs.mkdirSync(path.join(root, "node_modules"));
  fs.writeFileSync(path.join(root, "notes.txt"), "a file, not a folder");
  return root;
}

test("listFolders returns sub-folders only, sorted, and marks code projects", () => {
  const root = makeTree();
  const listing = listFolders(root);
  assert.equal(listing.path, path.resolve(root));
  assert.equal(listing.parent, path.dirname(path.resolve(root)));
  // No files, no hidden folders, no node_modules.
  assert.deepEqual(listing.folders.map((folder) => folder.name), ["Alpha", "beta-app"]);
  assert.deepEqual(listing.folders.map((folder) => folder.isProject), [false, true]);
  assert.equal(listing.folders[1].path, path.join(path.resolve(root), "beta-app"));
});

test("listFolders refuses a path that is not a folder", () => {
  const root = makeTree();
  assert.throws(() => listFolders(path.join(root, "notes.txt")), /Folder not found/);
  assert.throws(() => listFolders(path.join(root, "missing")), /Folder not found/);
  assert.throws(() => listFolders("relative/path"), /Folder not found/);
});

test("folderRoots starts at the home folder and the projects in use", () => {
  const root = makeTree();
  const roots = folderRoots([root, root, path.join(root, "missing")]);
  assert.equal(roots[0].path, os.homedir());
  assert.equal(roots[0].name, "Home");
  // A project is listed once, and only if its folder still exists.
  assert.equal(roots.filter((entry) => entry.path === root).length, 1);
  assert.ok(!roots.some((entry) => entry.path.endsWith("missing")));
});
