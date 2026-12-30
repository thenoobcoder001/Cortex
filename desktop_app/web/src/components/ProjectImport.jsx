import { useState } from "react";
import { postJson } from "../app/api.js";

const samePath = (a, b) => a.toLowerCase() === b.toLowerCase();

// Settings > Workspace: add the folders T3 Code and Claude Code already use.
export default function ProjectImport({ backendUrl, savedProjects, onAddProjects }) {
  const [found, setFound] = useState(null);
  const [picked, setPicked] = useState([]);
  const [message, setMessage] = useState("");
  const [busy, setBusy] = useState(false);

  const isSaved = (folder) => savedProjects.some((project) => samePath(project.path, folder.path));
  const open = found?.folders.filter((folder) => !isSaved(folder)) || [];

  const look = async () => {
    setBusy(true);
    setMessage("");
    try {
      const result = await postJson(backendUrl, "/api/projects/importable", {});
      setFound(result);
      // T3 Code's list is made by hand; Claude Code remembers every folder it ran in.
      setPicked(result.folders.filter((folder) => folder.sources.includes("t3code") && !isSaved(folder)).map((folder) => folder.path));
    } catch (error) {
      setMessage(error.message);
    } finally {
      setBusy(false);
    }
  };
  const add = (paths) => {
    onAddProjects(paths);
    setMessage(`Added ${paths.length} ${paths.length === 1 ? "project" : "projects"}.`);
    setPicked([]);
  };
  const toggle = (path) => setPicked((current) => (current.includes(path) ? current.filter((item) => item !== path) : [...current, path]));
  const names = Object.fromEntries((found?.sources || []).map((source) => [source.id, source.name]));
  const problems = (found?.sources || []).filter((source) => source.error || !source.found);

  return (
    <section className="settings-section-card">
      <div className="settings-block-title">Import projects</div>
      <div className="setting-row">
        <span className="setting-row-text">
          <span className="setting-row-label">From T3 Code and Claude Code</span>
          <span className="setting-row-hint">Finds the folders you already use there. Only their locations are read; chats stay where they are.</span>
        </span>
        <button type="button" onClick={look} disabled={busy}>{busy ? "Looking..." : found ? "Look again" : "Find folders"}</button>
      </div>
      {problems.map((source) => (
        <div key={source.id} className="theme-hint">
          {source.error ? `${source.name}'s list could not be read: ${source.error}` : `${source.name} was not found on this PC.`}
        </div>
      ))}
      {found && open.length === 0 && <div className="theme-hint">Everything found is already in Cortex.</div>}
      {open.length > 0 && (
        <>
          <div className="import-list">
            {open.map((folder) => (
              <label key={folder.path} className="import-item">
                <input type="checkbox" checked={picked.includes(folder.path)} onChange={() => toggle(folder.path)} />
                <span className="setting-row-text">
                  <span className="setting-row-label">{folder.name}</span>
                  <span className="setting-row-hint">{folder.path}</span>
                </span>
                <span className="import-source">{folder.sources.map((id) => names[id]).join(", ")}</span>
              </label>
            ))}
          </div>
          <div className="import-actions">
            <button type="button" onClick={() => add(picked)} disabled={!picked.length}>Import selected ({picked.length})</button>
            <button type="button" onClick={() => add(open.map((folder) => folder.path))}>Import all ({open.length})</button>
          </div>
        </>
      )}
      {message && <div className="theme-hint" role="status">{message}</div>}
    </section>
  );
}
