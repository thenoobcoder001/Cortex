import { useRef } from "react";
import { ArrowUp, Mic, Phone, Square } from "lucide-react";
import { PERMISSION_MODE_OPTIONS, PROMPT_PRESETS } from "../app/constants.js";
import { providerCliCommand } from "../app/utils.js";
import { isMacPlatform, shortcutText } from "../app/shortcuts.js";
import ModelPicker from "./ModelPicker.jsx";

// The speech engines take about 1.6 GB, so they load when the pointer rests on
// the call button, not when it only passes over.
const POINTER_REST_MS = 300;

export default function ComposerPanel({
  activeModelParent,
  draft,
  hoveredModelGroup,
  modelGroups,
  modelGroupStates,
  modelMenuOpen,
  modelMenuPos,
  modelPickerRef,
  onChangeDraft,
  onChooseModel,
  onHoverGroup,
  onPromptPresetChange,
  onSend,
  onStop,
  onToggleDictation = null,
  dictating = false,
  onStartVoiceCall = null,
  onReadyVoiceCall,
  voiceCallActive = false,
  running = false,
  enterToSend = true,
  onToggleModelMenu,
  onPermissionModeChange,
  selectedModelId,
  terminalPanelOpen,
  terminalViewMode,
  permissionMode,
  permissionModeInfo,
  modelNote = "",
  promptPreset,
}) {
  // The box starts one line tall and grows with the draft (CSS caps the height).
  const textareaRef = useRef(null);
  const restTimer = useRef(null);
  const notes = [permissionModeInfo?.turnNote, permissionModeInfo?.note, modelNote].filter(Boolean).join(" ");

  return (
    <div
      className="composer-panel"
      onMouseDown={(event) => event.stopPropagation()}
      onClick={(event) => event.stopPropagation()}
    >
      <div className="composer-box" onClick={() => textareaRef.current?.focus()}>
      <textarea
        ref={textareaRef}
        rows={1}
        value={draft}
        onMouseDown={(event) => event.stopPropagation()}
        onClick={(event) => event.stopPropagation()}
        onChange={(event) => onChangeDraft(event.target.value)}
        onKeyDown={(event) => {
          if (event.key !== "Enter") return;
          // "Send message" mode: Enter sends, Shift+Enter inserts a newline.
          // "Insert newline" mode: Enter is a newline, Ctrl/Cmd+Enter sends.
          const shouldSend = enterToSend ? !event.shiftKey : event.metaKey || event.ctrlKey;
          if (shouldSend) {
            event.preventDefault();
            void onSend();
          }
        }}
        placeholder={
          terminalViewMode === "live" && terminalPanelOpen
            ? `Talking to ${providerCliCommand(selectedModelId || "")} — type anything...`
            : "Ask for changes, inspect the repo, or debug a file..."
        }
      />
      <div className="composer-footer">
        <div className="composer-controls" onClick={(event) => event.stopPropagation()}>
          <select
            value={promptPreset || "code"}
            onChange={(event) => void onPromptPresetChange(event.target.value)}
            title="Prompt mode"
          >
            {PROMPT_PRESETS.map((preset) => (
              <option key={preset.value} value={preset.value}>
                {preset.label}
              </option>
            ))}
          </select>
          <select
            className={permissionModeInfo?.note ? "permission-mode-select has-fallback" : "permission-mode-select"}
            value={permissionMode || "full-access"}
            onChange={(event) => void onPermissionModeChange(event.target.value)}
            title={[
              PERMISSION_MODE_OPTIONS.find((option) => option.value === (permissionMode || "full-access"))?.hint,
              permissionModeInfo?.turnNote,
              permissionModeInfo?.note,
            ].filter(Boolean).join("\n")}
            aria-label="Chat permissions"
          >
            {PERMISSION_MODE_OPTIONS.map((option) => (
              <option key={option.value} value={option.value}>
                {option.label}
              </option>
            ))}
          </select>
          <ModelPicker
            activeModelParent={activeModelParent}
            hoveredModelGroup={hoveredModelGroup}
            modelGroupStates={modelGroupStates}
            modelGroups={modelGroups}
            modelMenuOpen={modelMenuOpen}
            modelMenuPos={modelMenuPos}
            modelPickerRef={modelPickerRef}
            onChooseModel={onChooseModel}
            onHoverGroup={onHoverGroup}
            onToggle={onToggleModelMenu}
            selectedModelId={selectedModelId}
          />
        </div>
        <div className="composer-actions">
        {onToggleDictation && !voiceCallActive && (
          <button
            type="button"
            className={`ghost-button composer-mic${dictating ? " is-on" : ""}`}
            onClick={onToggleDictation}
            aria-pressed={dictating}
            title={`${dictating ? "Stop dictating" : "Dictate"} (${shortcutText("dictate", isMacPlatform())})`}
            aria-label="Dictate"
          >
            <Mic size={16} className="ui-icon" aria-hidden="true" />
          </button>
        )}
        {onStartVoiceCall && !voiceCallActive && (
          <button
            type="button"
            className="ghost-button composer-call"
            onClick={onStartVoiceCall}
            onPointerEnter={() => { restTimer.current = setTimeout(onReadyVoiceCall, POINTER_REST_MS); }}
            onPointerLeave={() => clearTimeout(restTimer.current)}
            title={`Start a voice call (${shortcutText("voiceCall", isMacPlatform())})`}
            aria-label="Start a voice call"
          >
            <Phone size={16} className="ui-icon" aria-hidden="true" />
          </button>
        )}
        {running && onStop && !draft.trim() && !dictating ? (
          <button type="button" className="primary-button composer-send" onClick={onStop} title="Stop the running response">
            <Square size={14} className="ui-icon" fill="currentColor" />
            Stop
          </button>
        ) : (
          <button
            type="button"
            className="primary-button composer-send"
            onClick={onSend}
            disabled={!draft.trim() && !dictating && !(terminalViewMode === "live" && terminalPanelOpen)}
            title={`${running ? "Send to the agent while it works" : "Send"} (${enterToSend ? "Enter" : "Ctrl+Enter"})`}
          >
            <ArrowUp size={16} className="ui-icon" />
            {terminalViewMode === "live" && terminalPanelOpen ? "Run" : "Send"}
          </button>
        )}
        </div>
      </div>
      </div>
      {notes ? (
        <div className="permission-mode-note" role="status">{notes}</div>
      ) : (permissionMode || "full-access") === "full-access" && permissionModeInfo?.asksForRiskyCommands ? (
        <div className="permission-mode-note" role="note">
          Works in any folder and online. Deleting folders, force pushes, publishing and uploads still ask first.
        </div>
      ) : null}
    </div>
  );
}
