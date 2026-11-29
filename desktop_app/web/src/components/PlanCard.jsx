import { useState } from "react";
import { ChevronRight, ListChecks } from "lucide-react";

// The chat's plan file. It stays a one-line bar above the conversation until
// opened, so a saved plan never pushes the chat off the screen.
export default function PlanCard({
  activePlan,
  copyText,
  handleOpenLocalFile,
  handleContinueWithPlan,
}) {
  const [open, setOpen] = useState(false);
  const fileName = String(activePlan.path || "").split(/[\\/]/).pop();
  return (
    <section className={open ? "plan-card open" : "plan-card"}>
      <div className="plan-card-header">
        <button
          type="button"
          className="plan-card-toggle"
          aria-expanded={open}
          onClick={() => setOpen((value) => !value)}
          title={open ? "Hide the plan" : "Show the plan"}
        >
          <ChevronRight size={14} className={open ? "plan-card-chevron open" : "plan-card-chevron"} aria-hidden="true" />
          <ListChecks size={14} aria-hidden="true" />
          <span className="plan-card-label">Plan</span>
          <span className="plan-card-title">{activePlan.title || "Implementation Plan"}</span>
        </button>
        <div className="plan-card-actions">
          {open && (
            <>
              <button type="button" className="ghost-button" onClick={() => void copyText(activePlan.content || "", "Plan copied")}>
                Copy
              </button>
              <button type="button" className="ghost-button" onClick={() => void handleOpenLocalFile(activePlan.path)} title={activePlan.path}>
                Open file
              </button>
            </>
          )}
          <button type="button" className="secondary-button" onClick={() => void handleContinueWithPlan()}>
            Continue with plan
          </button>
        </div>
      </div>
      {open && (
        <>
          <div className="plan-card-path" title={activePlan.path}>{fileName}</div>
          <pre className="plan-card-preview">{String(activePlan.content || "")}</pre>
        </>
      )}
    </section>
  );
}
