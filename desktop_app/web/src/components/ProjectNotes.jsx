import { useEffect, useMemo, useState } from "react";
import { postJson } from "../app/api.js";
import { openNotes, saveNotes, typeNotes } from "../app/notesDrafts.js";
import { projectLabel } from "../app/utils.js";

// Settings > Memory: what every agent is told in the open project. Saved when
// the person leaves the box or the page, so there is no button to forget.
export default function ProjectNotes({ backendUrl, repoRoot }) {
  const [draft, setDraft] = useState("");
  const [loaded, setLoaded] = useState(false);
  const [status, setStatus] = useState("");
  const ask = useMemo(() => (body) => postJson(backendUrl, "/api/projects/notes", { repoRoot, ...body }), [backendUrl, repoRoot]);

  useEffect(() => {
    if (!backendUrl || !repoRoot) return undefined;
    let alive = true;
    setLoaded(false);
    openNotes(repoRoot, ask)
      .then((opened) => {
        if (!alive) return;
        setDraft(opened.notes);
        setStatus(opened.status);
        setLoaded(true);
      })
      .catch((error) => alive && setStatus(error.message));
    return () => {
      alive = false;
      void saveNotes(repoRoot, ask);
    };
  }, [backendUrl, repoRoot, ask]);

  if (!repoRoot) return null;

  return (
    <section className="settings-section-card">
      <div className="settings-block-title">Notes for {projectLabel(repoRoot)}</div>
      <label className="field">
        <span>Project notes</span>
        <textarea
          className="settings-textarea"
          value={draft}
          disabled={!loaded}
          onChange={(event) => {
            setDraft(event.target.value);
            typeNotes(repoRoot, event.target.value);
            setStatus("");
          }}
          onBlur={() => void saveNotes(repoRoot, ask).then((next) => next && setStatus(next))}
          placeholder="- The API runs on port 4300"
        />
        <small className="theme-hint">
          Every agent gets these in every chat in this project. They stay on this PC, outside the project folder. On a
          call, say &quot;remember that&quot; and the fact.
        </small>
      </label>
      <div className="theme-hint" role="status">{status || "Saved by itself when you click elsewhere."}</div>
    </section>
  );
}
