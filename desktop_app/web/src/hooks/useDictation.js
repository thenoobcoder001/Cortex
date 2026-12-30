import { useCallback, useEffect, useRef, useState } from "react";
import { Dictation, IDLE_DICTATION, spokenInsert } from "../app/dictation.js";
import { isTypingTarget } from "../app/shortcuts.js";
import { openMicrophone } from "../app/voiceDevices.js";

// Types into the message box the way a keyboard would, at the cursor, so
// Ctrl+Z works. False if the box isn't there or another field has the focus.
function typeIntoComposer(text) {
  const box = document.querySelector(".composer-panel textarea");
  if (!box || (document.activeElement !== box && isTypingTarget(document.activeElement))) return false;
  box.focus();
  const { value, selectionStart, selectionEnd } = box;
  return document.execCommand("insertText", false, spokenInsert(value.slice(0, selectionStart), value.slice(selectionEnd), text));
}

// `draftKey` says which chat's message box is on screen. What is said belongs
// to the box it was said in, so opening another chat ends the dictation.
export default function useDictation({ postJson, repoRoot, visible, draftKey, setDraft, send, microphone }) {
  const [state, setState] = useState(IDLE_DICTATION);
  const latest = useRef({});
  const levelRef = useRef(null);
  const dictationRef = useRef(null);
  const saidIn = useRef(""); // the box the dictation began in
  useEffect(() => {
    latest.current = { postJson, repoRoot, draftKey, setDraft, send, microphone };
  });

  useEffect(() => {
    const transcribe = (audio) => latest.current.postJson("/api/voice/transcribe", { audio, repoRoot: latest.current.repoRoot });
    const dictation = new Dictation({
      api: {
        prepare: () => latest.current.postJson("/api/voice/prepare", {}),
        transcribe,
        partial: transcribe,
      },
      openMic: (onFrame) => openMicrophone(onFrame, latest.current.microphone),
      onText: (text) => {
        const here = saidIn.current === latest.current.draftKey;
        if (!here || !typeIntoComposer(text)) latest.current.setDraft((draft) => draft + spokenInsert(draft, "", text), saidIn.current);
      },
      onChange: setState,
      onLevel: (level) => levelRef.current?.style.setProperty("--voice-level", Math.min(1, level * 12).toFixed(2)),
    });
    dictationRef.current = dictation;
    return () => dictation.cancel();
  }, []);

  useEffect(() => {
    if (!visible) void dictationRef.current?.stop();
  }, [visible]);

  useEffect(() => {
    if (draftKey !== saidIn.current) void dictationRef.current?.stop();
  }, [draftKey]);

  const start = useCallback(() => {
    // The last words of the one before may still be on their way to their box.
    if (dictationRef.current?.state.phase === "off") saidIn.current = latest.current.draftKey;
    return dictationRef.current?.start();
  }, []);
  const stop = useCallback(() => dictationRef.current?.stop(), []);
  // Send, unless words arrived after the button was pressed: show those first.
  // Nor when another chat was opened meanwhile: Send was not meant for its text.
  const finishAndSend = useCallback(async () => {
    const { draftKey: pressedIn } = latest.current;
    if (await dictationRef.current?.stop() || latest.current.draftKey !== pressedIn) return;
    await latest.current.send();
  }, []);
  return { state, active: state.phase !== "off", levelRef, start, stop, finishAndSend };
}
