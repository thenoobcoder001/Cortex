// Shows a file of the project without the project's own folder in front. Any
// other path stays whole, so an edit outside the project is seen as one.
export function pathInProject(path, repoRoot) {
  const full = String(path || "").replaceAll("\\", "/");
  const root = `${String(repoRoot || "").replaceAll("\\", "/").replace(/\/+$/, "")}/`;
  const windows = /^[a-z]:\//i.test(root);
  const inside = root.length > 1 && (windows ? full.toLowerCase().startsWith(root.toLowerCase()) : full.startsWith(root));
  const rest = full.slice(root.length);
  return inside && rest && !rest.split("/").includes("..") ? rest : String(path || "");
}

// The same in the head of a diff; the changed lines are left as they are.
export function diffInProject(diff, repoRoot) {
  const [head, ...changes] = String(diff || "").split(/^(?=@@)/m);
  return [head.replace(/^(--- a\/|\+\+\+ b\/)(.+)$/gm, (_line, mark, path) => mark + pathInProject(path, repoRoot)), ...changes].join("");
}
