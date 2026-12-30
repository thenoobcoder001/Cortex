import "../voice.css";

// The strip above the message box while dictating.
export default function DictationBar({ dictation, onOpenSettings }) {
  const { state, levelRef } = dictation;
  if (state.phase === "off") {
    if (!state.error) return null;
    return (
      <div className="voice-bar" role="alert">
        <div className="voice-text"><div className="voice-detail">{state.error}</div></div>
        <button type="button" className="secondary-button" onClick={onOpenSettings}>Voice settings</button>
      </div>
    );
  }
  const label = { starting: "Starting...", on: "Dictating", finishing: "Writing the last words..." }[state.phase];
  return (
    <div className="voice-bar" data-phase={state.phase === "on" ? "listening" : "transcribing"}>
      <span className="voice-orb" ref={levelRef} aria-hidden="true" />
      <div className="voice-text">
        <div className="voice-label" role="status">{label}</div>
        <div className="voice-detail">
          {state.error || state.live || "Your words go into the message box when you pause. Nothing is sent until you send it."}
        </div>
      </div>
      <div className="voice-actions">
        <button type="button" className="secondary-button" onClick={dictation.stop} disabled={state.phase === "finishing"}>Done</button>
      </div>
    </div>
  );
}
