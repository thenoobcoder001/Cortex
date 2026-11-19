import { Check, ChevronUp } from "lucide-react";
import { createPortal } from "react-dom";
import { PROVIDER_INSTALL_HINTS, PROVIDER_LABELS } from "../app/constants.js";
import { modelRows, selectedModelDetail } from "../app/modelMenu.js";

const MENU_WIDTH = 520;

// "Codex" -> "codex", for looking up install hints.
const PROVIDER_ID_BY_LABEL = Object.fromEntries(Object.entries(PROVIDER_LABELS).map(([id, label]) => [label, id]));

function providerStatus(state) {
  if (state?.connected) return "";
  return state?.available ? "Not signed in" : "Not installed";
}

// The composer's model button and its menu: providers on the left, the
// chosen provider's models on the right with their effort levels beside
// them. Everything is in one panel, so nothing closes when the pointer
// moves between columns.
export default function ModelPicker({
  activeModelParent,
  hoveredModelGroup,
  modelGroupStates,
  modelGroups,
  modelMenuOpen,
  modelMenuPos,
  modelPickerRef,
  onChooseModel,
  onHoverGroup,
  onToggle,
  selectedModelId,
}) {
  const activeGroup =
    modelGroups.find(([group]) => group === hoveredModelGroup) ||
    modelGroups.find(([group]) => modelGroupStates.get(group)?.connected) ||
    modelGroups[0] ||
    ["", []];
  const [activeGroupName, activeGroupModels] = activeGroup;
  const activeState = modelGroupStates.get(activeGroupName);
  const rows = modelRows(activeGroupModels);

  const selectedGroupModels = modelGroups.find(([group]) => group === activeModelParent)?.[1] || [];
  const selectedDetail = selectedModelDetail(selectedGroupModels, selectedModelId, activeModelParent);

  const left = Math.max(16, Math.min(modelMenuPos.left, window.innerWidth - MENU_WIDTH - 16));

  return (
    <div className="model-picker">
      <button
        ref={modelPickerRef}
        type="button"
        className="model-picker-trigger"
        title={selectedModelId}
        aria-haspopup="dialog"
        aria-expanded={modelMenuOpen}
        onClick={onToggle}
      >
        <span className="model-picker-label">
          <span>{activeModelParent}</span>
          {selectedDetail && <span className="model-picker-detail">{selectedDetail}</span>}
        </span>
        <ChevronUp size={14} className={modelMenuOpen ? "model-picker-caret open" : "model-picker-caret"} aria-hidden="true" />
      </button>
      {modelMenuOpen &&
        createPortal(
          <div
            className="model-menu"
            role="dialog"
            aria-label="Choose a model"
            onClick={(event) => event.stopPropagation()}
            style={{ bottom: modelMenuPos.bottom, left }}
          >
            <div className="model-menu-providers">
              {modelGroups.map(([group]) => {
                const status = providerStatus(modelGroupStates.get(group));
                return (
                  <button
                    key={group}
                    type="button"
                    className={`model-menu-provider${group === activeGroupName ? " active" : ""}${status ? " unavailable" : ""}`}
                    onMouseEnter={() => onHoverGroup(group)}
                    onFocus={() => onHoverGroup(group)}
                    onClick={() => onHoverGroup(group)}
                  >
                    <span>{group}</span>
                    {status
                      ? <span className="model-menu-provider-status">{status}</span>
                      : group === activeModelParent && <Check size={13} aria-label="In use" />}
                  </button>
                );
              })}
            </div>

            <div className="model-menu-models">
              {activeState?.connected ? (
                rows.map((row) => {
                  const single = row.options.length === 1 && !row.options[0].effort;
                  if (single) {
                    const option = row.options[0];
                    const selected = option.id === selectedModelId;
                    return (
                      <button
                        key={row.key}
                        type="button"
                        className={selected ? "model-menu-row model-menu-row--button selected" : "model-menu-row model-menu-row--button"}
                        onClick={() => onChooseModel(option.id)}
                      >
                        <span className="model-menu-row-name">{row.name}</span>
                        {selected && <Check size={13} aria-label="Selected" />}
                      </button>
                    );
                  }
                  return (
                    <div key={row.key} className="model-menu-row">
                      <span className="model-menu-row-name">{row.name}</span>
                      <span className="model-menu-efforts" role="group" aria-label={`${row.name} effort`}>
                        {row.options.map((option) => (
                          <button
                            key={option.id}
                            type="button"
                            className={option.id === selectedModelId ? "model-menu-effort selected" : "model-menu-effort"}
                            aria-pressed={option.id === selectedModelId}
                            title={`${row.name} · ${option.effort}`}
                            onClick={() => onChooseModel(option.id)}
                          >
                            {option.effort}
                          </button>
                        ))}
                      </span>
                    </div>
                  );
                })
              ) : (
                <div className="model-menu-unavailable">
                  <strong>{activeGroupName} is {activeState?.available ? "not signed in" : "not installed"}.</strong>
                  <p>
                    {activeState?.available
                      ? `Open a terminal and run the ${activeGroupName} CLI once to sign in. It will show up here as soon as it is ready.`
                      : PROVIDER_INSTALL_HINTS[PROVIDER_ID_BY_LABEL[activeGroupName]] ||
                        `Install the ${activeGroupName} CLI, then restart Cortex.`}
                  </p>
                </div>
              )}
            </div>
          </div>,
          document.body,
        )}
    </div>
  );
}
