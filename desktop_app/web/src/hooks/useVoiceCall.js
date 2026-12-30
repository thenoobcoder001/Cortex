import { useCallback, useEffect, useRef, useState } from "react";
import { IDLE_VOICE_STATE, VoiceCall } from "../app/voiceCall.js";
import { runAppCommand } from "../app/voiceCommands.js";
import { createSpeaker, naturalVoice, openMicrophone } from "../app/voiceDevices.js";

// One VoiceCall for the life of the app. `context` is what the call needs to
// know about the app right now; `sendMessage` starts a turn in the open chat,
// and `app()` gives what spoken app commands can do.
export default function useVoiceCall({ context, postJson, sendMessage, addToWork, stopChat, app }) {
  const [state, setState] = useState(IDLE_VOICE_STATE);
  const latest = useRef({});
  const levelRef = useRef(null);
  const callRef = useRef(null);
  useEffect(() => {
    latest.current = { context, postJson, sendMessage, addToWork, stopChat, app };
  });

  useEffect(() => {
    const call = new VoiceCall({
      api: {
        prepare: () => latest.current.postJson("/api/voice/prepare", { speaker: Boolean(naturalVoice(latest.current.context.voiceName)), quality: latest.current.context.voiceQuality, projects: true }),
        transcribe: (audio, repoRoot) => latest.current.postJson("/api/voice/transcribe", { audio, repoRoot }),
        partial: (audio, repoRoot) => latest.current.postJson("/api/voice/transcribe", { audio, repoRoot }),
        spoken: (text, mode) => latest.current.postJson("/api/voice/spoken", { text, mode }),
      },
      send: (text, options) => latest.current.sendMessage(text, {
        ...options, inputMethod: "voice", superviseTurn: latest.current.context.supervised,
      }),
      addToWork: (text, chatId) => latest.current.addToWork(chatId, text, {
        inputMethod: "voice", superviseTurn: latest.current.context.superviseWork,
      }),
      runCommand: (command) => runAppCommand(command, {
        ...latest.current.app(),
        importable: async () => (await latest.current.postJson("/api/projects/importable", {})).folders,
        notes: (change) => latest.current.postJson("/api/projects/notes", { repoRoot: latest.current.context.repoRoot, ...change }),
        findProjects: async (names) => (await latest.current.postJson("/api/projects/find", { names })).found,
      }),
      stopAgent: (chatId) => latest.current.stopChat(chatId),
      speaker: createSpeaker(() => latest.current.context, (request) => latest.current.postJson("/api/voice/say", request)),
      openMic: (onFrame) => openMicrophone(onFrame, latest.current.context.microphone),
      context: () => latest.current.context,
      onChange: setState,
      // Written straight to the element: 16 updates a second is too many renders.
      onLevel: (level) => levelRef.current?.style.setProperty("--voice-level", Math.min(1, level * 12).toFixed(2)),
    });
    callRef.current = call;
    return () => call.end();
  }, []);

  useEffect(() => { callRef.current?.chatOpened(); }, [context.chatId, context.repoRoot]);

  const active = state.phase !== "off";
  useEffect(() => { window.desktopApi?.onCall?.(active); }, [active]);

  // Loads the engines before the click lands; asking again costs nothing.
  const getReady = useCallback(() => void latest.current.postJson("/api/voice/prepare", { speaker: Boolean(naturalVoice(latest.current.context.voiceName)), quality: latest.current.context.voiceQuality }).catch(() => {}), []);
  const start = useCallback(() => callRef.current?.start(), []);
  const end = useCallback(() => callRef.current?.end(), []);
  const sendNow = useCallback(() => callRef.current?.sendNow(), []);
  const skip = useCallback(() => callRef.current?.skip(), []);
  const quiet = useCallback((chatId) => callRef.current?.quiet(chatId), []);
  const discard = useCallback(() => callRef.current?.discard() || "", []);
  const dropNext = useCallback(() => callRef.current?.dropNext(), []);
  const sendNext = useCallback(() => callRef.current?.sendNext(), []);
  const follow = useCallback((event) => callRef.current?.follow(event), []);
  return { follow, dropNext, sendNext, state, active, getReady, levelRef, start, end, sendNow, skip, quiet, discard };
}
