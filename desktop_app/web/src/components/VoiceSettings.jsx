import { useCallback, useEffect, useRef, useState } from "react";
import { postJson } from "../app/api.js";
import { isMacPlatform, shortcutText } from "../app/shortcuts.js";
import { createSpeaker, listMicrophones, listVoices, NATURAL_VOICES } from "../app/voiceDevices.js";

const megabytes = (bytes) => `${Math.round(bytes / 1024 / 1024)} MB`;

// status: { state, name, sizeBytes, receivedBytes, shared, error }
function ModelRow({ status, label, purpose, act }) {
  const downloading = status.state === "downloading";
  let hint = `${purpose} a one-time download of ${megabytes(status.sizeBytes)} from huggingface.co. English only.`;
  if (status.state === "ready") hint = status.shared ? `${status.name} is ready. Using the copy T3 Code downloaded.` : `${status.name} is ready.`;
  else if (downloading) hint = `Downloading: ${megabytes(status.receivedBytes)} of ${megabytes(status.sizeBytes)}.`;

  return (
    <div className="setting-row">
      <span className="setting-row-text">
        <span className="setting-row-label">{label}</span>
        <span className="setting-row-hint" role="status">{status.error || hint}</span>
      </span>
      {downloading && <button type="button" className="secondary-button" onClick={() => act("cancel")}>Cancel</button>}
      {(status.state === "missing" || status.state === "error") && (
        <button type="button" className="primary-button" onClick={() => act("download")}>Download</button>
      )}
    </div>
  );
}

// The two models that run on this PC: one listens, one speaks. Once both are
// here there is nothing left to do, so they share a line.
export function ModelRows({ speech, voice, other, error, act }) {
  if (error || !speech || (speech.state === "ready" && voice.state === "ready")) {
    return (
      <div className="setting-row">
        <span className="setting-row-text">
          <span className="setting-row-label">Speech on this PC</span>
          <span className="setting-row-hint" role="status">
            {error || (speech ? `Listening (${speech.name}) and speaking (${voice.name}) are ready. English only; nothing you say is uploaded.` : "Checking...")}
          </span>
        </span>
      </div>
    );
  }
  return (
    <>
      <ModelRow status={speech} label="Speech model" purpose="Dictation and voice calls need" act={(what) => act("speech", what)} />
      <ModelRow status={voice} label="Natural voice" purpose={`Until you download it, Cortex uses ${other?.state === "ready" ? "the other natural voice" : "a Windows voice"}. It is`} act={(what) => act("voice", what)} />
    </>
  );
}

export function QualityRow({ quality, voices, onChange }) {
  const size = (key) => (voices?.[key]?.sizeBytes ? `, ${megabytes(voices[key].sizeBytes)}` : "");
  return (
    <label className="setting-row">
      <span className="setting-row-text">
        <span className="setting-row-label">Natural voice</span>
        <span className="setting-row-hint">
          {quality === "light" ? "Starts speaking a little sooner and uses less memory." : "The best sound. Starts a moment later than Light; pick Light if this PC is slow."}
        </span>
      </span>
      <select value={quality} onChange={(event) => onChange(event.target.value)}>
        <option value="full">Full{size("full")}</option>
        <option value="light">Light{size("light")}</option>
      </select>
    </label>
  );
}

function Models({ backendUrl, quality, onQuality }) {
  const [status, setStatus] = useState(null);
  const [error, setError] = useState("");
  const refresh = useCallback(async () => {
    try {
      const response = await fetch(`${backendUrl}/api/voice/status`);
      const data = await response.json();
      if (!response.ok) throw new Error(data.detail);
      setStatus(data);
      setError("");
    } catch (nextError) {
      setError(String(nextError?.message || nextError));
    }
  }, [backendUrl]);
  const downloading = [status, status?.voices?.full, status?.voices?.light].some((model) => model?.state === "downloading");
  useEffect(() => {
    void refresh();
    if (!downloading) return undefined;
    const timer = setInterval(refresh, 1000);
    return () => clearInterval(timer);
  }, [refresh, downloading]);

  const act = async (model, what) => {
    try {
      await postJson(backendUrl, `/api/voice/model/${what}`, { model, quality });
    } catch (nextError) {
      setError(String(nextError?.message || nextError));
      return;
    }
    await refresh();
  };
  const voices = status?.voices;
  return (
    <>
      <ModelRows speech={status} voice={voices?.[quality]} other={voices?.[quality === "light" ? "full" : "light"]} error={error} act={act} />
      <QualityRow quality={quality} voices={voices} onChange={onQuality} />
    </>
  );
}

// What Cortex says in a call: "<voiceReplies>:<progress updates>".
const SAID_ALOUD = [
  ["summary:on", "Progress and a short answer"],
  ["full:on", "Progress and the whole answer"],
  ["off:on", "Progress and when it's done"],
  ["summary:off", "A short answer"],
  ["full:off", "The whole answer"],
  ["off:off", "Only when it's done"],
];

export function MicrophoneRow({ microphones, chosen, onChange }) {
  const missing = chosen && !microphones.some(({ deviceId }) => deviceId === chosen);
  return (
    <label className="setting-row">
      <span className="setting-row-text">
        <span className="setting-row-label">Microphone</span>
        <span className="setting-row-hint">For calls and dictation. If it isn't plugged in, the Windows default is used.</span>
      </span>
      <select value={chosen} onChange={(event) => onChange(event.target.value)}>
        <option value="">Windows default</option>
        {microphones.map(({ deviceId, label }) => <option key={deviceId} value={deviceId}>{label}</option>)}
        {missing && <option value={chosen}>Not plugged in</option>}
      </select>
    </label>
  );
}

function Microphone({ chosen, onChange }) {
  const [microphones, setMicrophones] = useState([]);
  useEffect(() => {
    const update = () => listMicrophones().then(setMicrophones, () => {});
    void update();
    navigator.mediaDevices?.addEventListener("devicechange", update);
    return () => navigator.mediaDevices?.removeEventListener("devicechange", update);
  }, []);
  return <MicrophoneRow microphones={microphones} chosen={chosen} onChange={onChange} />;
}

export default function VoiceSettings({ backendUrl, uiPrefs, updateUiPref }) {
  const [voices, setVoices] = useState(listVoices);
  const prefsRef = useRef(uiPrefs);
  const speakerRef = useRef(null);
  useEffect(() => {
    prefsRef.current = uiPrefs;
  }, [uiPrefs]);
  useEffect(() => {
    // Windows hands over its voices a moment after the first request.
    const update = () => setVoices(listVoices());
    window.speechSynthesis?.addEventListener("voiceschanged", update);
    speakerRef.current = createSpeaker(() => prefsRef.current, (request) => postJson(backendUrl, "/api/voice/say", request));
    return () => {
      window.speechSynthesis?.removeEventListener("voiceschanged", update);
      speakerRef.current.stop();
    };
  }, [backendUrl]);

  return (
    <section className="settings-section-card">
      <div className="settings-block-title">Voice</div>
      <Models backendUrl={backendUrl} quality={uiPrefs.voiceQuality} onQuality={(voiceQuality) => updateUiPref({ voiceQuality })} />
      <Microphone chosen={uiPrefs.microphone} onChange={(microphone) => updateUiPref({ microphone })} />

      <div className="settings-block-title">Voice calls</div>
      <div className="setting-row">
        <span className="setting-row-text">
          <span className="setting-row-label">Start a call</span>
          <span className="setting-row-hint">
            Press {shortcutText("voiceCall", isMacPlatform())} or the phone in the message box, and talk. To speak instead of type, press {shortcutText("dictate", isMacPlatform())} or the microphone: your words go in at the cursor and nothing is sent until you send it.
          </span>
        </span>
      </div>
      <label className="setting-row">
        <span className="setting-row-text">
          <span className="setting-row-label">When you stop talking</span>
          <span className="setting-row-hint">
            {uiPrefs.voiceAutoSend
              ? "Shows what it heard, then sends it after a short countdown. Anything that could delete or publish waits for a click."
              : "Shows what it heard and waits for you to press Send."}
          </span>
        </span>
        <select
          value={uiPrefs.voiceAutoSend ? "auto" : "ask"}
          onChange={(event) => updateUiPref({ voiceAutoSend: event.target.value === "auto" })}
        >
          <option value="auto">Send it</option>
          <option value="ask">Wait for me</option>
        </select>
      </label>
      <label className="setting-row">
        <span className="setting-row-text">
          <span className="setting-row-label">Permissions for spoken requests</span>
          <span className="setting-row-hint">
            {uiPrefs.voiceAccess === "supervised"
              ? "Commands and file changes wait for your click, whatever mode the chat is in. Messages you type keep the chat's own mode."
              : "Spoken requests use the chat's own mode. In Full access, most commands and changes run without asking."}
          </span>
        </span>
        <select value={uiPrefs.voiceAccess} onChange={(event) => updateUiPref({ voiceAccess: event.target.value })}>
          <option value="chat">Same as the chat</option>
          <option value="supervised">Supervised</option>
        </select>
      </label>

      <div className="settings-block-title">Speaking</div>
      <label className="setting-row">
        <span className="setting-row-text">
          <span className="setting-row-label">What Cortex says aloud</span>
          <span className="setting-row-hint">Progress is a few words now and then while the agent works. A short answer is written to be heard, apart from the one on screen; ask for more detail and it gets longer. Code, file paths and tables are never read out; the full reply is in the chat.</span>
        </span>
        <select
          value={`${uiPrefs.voiceReplies}:${uiPrefs.voiceUpdates ? "on" : "off"}`}
          onChange={(event) => {
            const [voiceReplies, updates] = event.target.value.split(":");
            updateUiPref({ voiceReplies, voiceUpdates: updates === "on" });
          }}
        >
          {SAID_ALOUD.map(([value, name]) => <option key={value} value={value}>{name}</option>)}
        </select>
      </label>
      <div className="setting-row">
        <span className="setting-row-text">
          <span className="setting-row-label">Voice and speed</span>
          <span className="setting-row-hint">Natural voices run on this PC and nothing is uploaded. Windows voices sound more robotic.</span>
        </span>
        <span className="setting-row-controls">
          <select aria-label="Voice" value={uiPrefs.voiceName || NATURAL_VOICES[0][0]} onChange={(event) => updateUiPref({ voiceName: event.target.value })}>
            <optgroup label="Natural">
              {NATURAL_VOICES.map(([id, name]) => <option key={id} value={id}>{name}</option>)}
            </optgroup>
            <optgroup label="Windows">
              {voices.map((voice) => <option key={voice.voiceURI} value={voice.name}>{voice.name}</option>)}
            </optgroup>
          </select>
          <select aria-label="Speed" value={String(uiPrefs.voiceRate)} onChange={(event) => updateUiPref({ voiceRate: Number(event.target.value) })}>
            <option value="0.9">Slower</option>
            <option value="1">Normal</option>
            <option value="1.2">Faster</option>
            <option value="1.5">Fastest</option>
          </select>
          <button
            type="button"
            className="secondary-button"
            onClick={() => void speakerRef.current?.speak("The tests pass now. The problem was a missing file, and I have added it back.")}
          >
            Play a sample
          </button>
        </span>
      </div>
      <details className="settings-advanced">
        <summary>Advanced</summary>
        <label className="setting-row">
          <span className="setting-row-text">
            <span className="setting-row-label">Interrupt by talking</span>
            <span className="setting-row-hint">
              {uiPrefs.voiceInterrupt
                ? "Start talking and Cortex stops to listen. If it keeps interrupting itself, use headphones or turn this off."
                : "Cortex finishes speaking unless you press Skip."}
            </span>
          </span>
          <select value={uiPrefs.voiceInterrupt ? "on" : "off"} onChange={(event) => updateUiPref({ voiceInterrupt: event.target.value === "on" })}>
            <option value="on">On</option>
            <option value="off">Off</option>
          </select>
        </label>
      </details>
    </section>
  );
}
