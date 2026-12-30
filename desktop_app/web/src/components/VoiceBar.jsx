import { useEffect, useState } from "react";
import { PhoneOff } from "lucide-react";
import "../voice.css";

const LABELS = {
  starting: "Starting...",
  listening: "Listening",
  hearing: "Listening",
  transcribing: "Working out what you said...",
  review: "Ready to send",
  working: "Working on it",
  approval: "Waiting for your approval",
  speaking: "Speaking",
};

function useSecondsLeft(sendAt) {
  const [now, setNow] = useState(0);
  useEffect(() => {
    if (!sendAt) return undefined;
    const tick = () => setNow(Date.now());
    tick();
    const timer = setInterval(tick, 200);
    return () => clearInterval(timer);
  }, [sendAt]);
  return sendAt ? Math.max(1, Math.ceil((sendAt - now) / 1000)) : 0;
}

// Settings and Audit have no composer, so the call keeps a strip of its own
// there: nothing is heard on those pages, but the microphone is still open.
// Cortex can still be speaking, so what silences it is here too.
export function VoiceAwayBar({ voice, onBack, onStopAgent }) {
  const { phase, speaking, reading } = voice.state;
  if (phase === "off") return null;
  let label = "Voice call on hold";
  if (phase === "approval") label = "Voice call: waiting for your approval in the chat";
  else if (speaking) label = reading ? "Voice call: reading the answer, still working" : "Voice call: speaking";
  else if (phase === "working") label = "Voice call: the agent is working";
  return (
    <div className="voice-bar voice-bar--away">
      <span className="voice-orb" aria-hidden="true" />
      <div className="voice-text">
        <div className="voice-label" role="status">{label}</div>
        <div className="voice-detail">The microphone is still on, but Cortex doesn't listen on this page.</div>
      </div>
      <div className="voice-actions">
        {speaking && <button type="button" className="secondary-button" onClick={voice.skip} title="Stop the voice only">Skip</button>}
        {(phase === "working" || phase === "approval") && <button type="button" className="secondary-button" onClick={onStopAgent} title="Stop the agent and the voice">Stop</button>}
        <button type="button" className="secondary-button" onClick={onBack}>Back to chat</button>
        <button type="button" className="voice-end" onClick={voice.end} title="End voice call" aria-label="End voice call">
          <PhoneOff size={15} aria-hidden="true" />
        </button>
      </div>
    </div>
  );
}

// The strip above the composer while a voice call is on.
export default function VoiceBar({ voice, supervised, onEdit, onStopAgent, onOpenSettings }) {
  const { state, levelRef } = voice;
  const secondsLeft = useSecondsLeft(state.sendAt);
  const nextSecondsLeft = useSecondsLeft(state.nextAt);

  if (state.phase === "off") {
    if (!state.error) return null;
    return (
      <div className="voice-bar" role="alert">
        <div className="voice-text"><div className="voice-detail">{state.error}</div></div>
        <button type="button" className="secondary-button" onClick={onOpenSettings}>Voice settings</button>
      </div>
    );
  }

  let label = LABELS[state.phase];
  if (state.phase === "review") label = state.hold || `Sending in ${secondsLeft}...`;
  if (state.phase === "working" && state.steps) label = `${state.step} (step ${state.steps})`;
  if (state.phase === "working" && state.reading) label = "Reading the answer, still working";
  const atWork = state.phase === "working" || state.phase === "approval";
  const said = [atWork ? "" : state.transcript, state.live].filter(Boolean).join(" ");
  // The message to check stays in view while Cortex says why it waits.
  const speaking = state.phase === "review" || state.live ? "" : state.speaking;
  const detail = state.error || speaking || said || state.transcript
    || (state.phase === "listening" ? "Say what you want done, or \"add project\" and its name. Say \"end call\" to finish." : "");

  return (
    <div className="voice-bar" data-phase={state.phase}>
      <span className="voice-orb" ref={levelRef} aria-hidden="true" />
      <div className="voice-text">
        <div className="voice-label" role="status">
          {label}{" "}
          {supervised && <span className="voice-mode" title="Commands and file changes wait for your click during this call">Supervised</span>}
        </div>
        {detail && <div className="voice-detail">{detail}</div>}
        {state.next && (
          <div className="voice-next">
            <span>
              {state.nextAt ? `Sending in ${nextSecondsLeft}: ` : state.nextHold ? "" : state.nextSending ? "Sending: " : "Next: "}{state.next}
              {state.nextHold && <span className="voice-next-why"> {state.nextHold}</span>}
            </span>
            {state.nextHold && <button type="button" className="secondary-button" onClick={voice.sendNext}>Send</button>}
            <button type="button" className="ghost-button" onClick={voice.dropNext}>Remove</button>
          </div>
        )}
      </div>
      <div className="voice-actions">
        {state.speaking && <button type="button" className="secondary-button" onClick={voice.skip} title="Stop the voice only">Skip</button>}
        {state.phase === "review" && (
          <>
            <button type="button" className="ghost-button" onClick={voice.discard}>Cancel</button>
            <button type="button" className="secondary-button" onClick={() => onEdit(voice.discard())}>Edit</button>
            <button type="button" className="primary-button" onClick={voice.sendNow}>Send</button>
          </>
        )}
        {atWork && <button type="button" className="secondary-button" onClick={onStopAgent} title="Stop the agent and the voice">Stop</button>}
        <button type="button" className="voice-end" onClick={voice.end} title="End voice call" aria-label="End voice call">
          <PhoneOff size={15} aria-hidden="true" />
        </button>
      </div>
    </div>
  );
}
