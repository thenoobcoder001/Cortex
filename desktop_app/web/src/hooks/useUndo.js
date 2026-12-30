import { useCallback, useEffect, useRef, useState } from "react";

const SHOWN_MS = 10_000;
// Even while pointed at: the backend keeps a deleted chat for a minute.
const LONGEST_MS = 50_000;

// The one thing that can be taken back right now: { text, run }. It goes away
// after ten seconds, but not while the pointer or focus is on it.
export default function useUndo() {
  const [notice, setNotice] = useState(null);
  const [held, setHeld] = useState(false);
  const current = useRef(null);

  const show = useCallback((next) => {
    current.current = next;
    setHeld(false);
    setNotice(next);
  }, []);
  useEffect(() => {
    if (!notice || held) return undefined;
    const timer = window.setTimeout(() => show(null), SHOWN_MS);
    return () => window.clearTimeout(timer);
  }, [notice, held, show]);
  useEffect(() => {
    if (!notice) return undefined;
    const timer = window.setTimeout(() => show(null), LONGEST_MS);
    return () => window.clearTimeout(timer);
  }, [notice, show]);

  const offer = useCallback((text, run) => show({ text, run }), [show]);
  const undo = useCallback(async () => {
    const last = current.current;
    show(null);
    await last?.run();
  }, [show]);

  return { notice, offer, undo, hold: setHeld };
}
