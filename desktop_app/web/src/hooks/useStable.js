import { useCallback, useLayoutEffect, useRef } from "react";

// A function that keeps one identity but always runs the latest version, so
// passing it down does not redraw a memoised component.
export default function useStable(fn) {
  const latest = useRef(fn);
  useLayoutEffect(() => {
    latest.current = fn;
  });
  return useCallback((...args) => latest.current(...args), []);
}
