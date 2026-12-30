import { useLayoutEffect, useRef, useState } from "react";

// The same functions under names that never change, so a memoised component is
// not redrawn just because its parent made new closures.
export default function useStableActions(actions) {
  const latest = useRef(actions);
  useLayoutEffect(() => {
    latest.current = actions;
  });
  const [stable] = useState(() => Object.fromEntries(
    Object.keys(actions).map((name) => [name, (...args) => latest.current[name]?.(...args)]),
  ));
  return stable;
}
