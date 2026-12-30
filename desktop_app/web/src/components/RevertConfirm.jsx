import { useState } from "react";
import { Loader2, Undo2 } from "lucide-react";
import { countFiles, doubtText, revertChoices } from "../app/revertChoice.js";

const EFFECT = { added: "is deleted", modified: "goes back", deleted: "comes back" };

// "Revert this turn", second step: which files go back. What may not be the
// agent's work is listed apart and only goes back when it is ticked.
export default function RevertConfirm({ files, busy, onRevert, onCancel }) {
  const { sure, doubtful, blocked } = revertChoices(files);
  const [chosen, setChosen] = useState(() => new Set(sure.map((file) => file.path)));
  const tick = (paths, on) => setChosen((current) => {
    const next = new Set(current);
    paths.forEach((path) => (on ? next.add(path) : next.delete(path)));
    return next;
  });

  const row = (file) => (
    <li key={file.path}>
      <label className="revert-choice" title={doubtText(file) || undefined}>
        <input type="checkbox" checked={chosen.has(file.path)} disabled={busy} onChange={(event) => tick([file.path], event.target.checked)} />
        <span className="tdiff-file-path">{file.path}</span>
        <span className="revert-choice-effect">{EFFECT[file.action]}</span>
      </label>
    </li>
  );
  const doubtfulPaths = doubtful.map((file) => file.path);
  const allDoubtful = doubtfulPaths.length > 0 && doubtfulPaths.every((path) => chosen.has(path));

  return (
    <div className="revert-confirm" role="alertdialog" aria-label="Revert this turn" aria-describedby="revert-confirm-note">
      <strong>Which files go back to how they were before this turn?</strong>
      {sure.length > 0 && <ul>{sure.map(row)}</ul>}
      {doubtful.length > 0 && (
        <div className="revert-doubtful">
          <div className="revert-doubtful-head">
            <span>May not be the agent&apos;s ({doubtful.length})</span>
            {doubtful.length > 1 && (
              <button type="button" className="tdiff-btn" disabled={busy} onClick={() => tick(doubtfulPaths, !allDoubtful)}>
                {allDoubtful ? "Untick all" : "Tick all"}
              </button>
            )}
          </div>
          <p>
            These changed while the agent worked, but its edits don&apos;t account for them: a command it ran may have
            changed them, or you did, or another chat. They stay as they are unless you tick them.
          </p>
          <ul>{doubtful.map(row)}</ul>
        </div>
      )}
      {blocked.length > 0 && <p>{countFiles(blocked.length)} can&apos;t go back; below it says why.</p>}
      <p id="revert-confirm-note">
        If you changed a ticked file yourself during this turn, that goes back too. Cortex keeps the current versions
        first, so you can undo this, also after a restart.
      </p>
      <div className="tdiff-panel-actions">
        <button type="button" className="tdiff-btn" disabled={busy} onClick={onCancel}>Cancel</button>
        <button type="button" className="tdiff-btn danger" disabled={busy || !chosen.size} onClick={() => onRevert([...chosen])}>
          {busy ? <Loader2 size={13} className="spin" aria-hidden="true" /> : <Undo2 size={13} aria-hidden="true" />}
          {chosen.size ? `Revert ${countFiles(chosen.size)}` : "Nothing ticked"}
        </button>
      </div>
    </div>
  );
}
