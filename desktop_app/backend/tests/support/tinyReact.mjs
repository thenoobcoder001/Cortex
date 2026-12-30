// Just enough of React to run one hook without a page: state, refs, effects.
// (useMemo and useCallback remember nothing.)

// Shared, because Vite and Node each load their own copy of this file.
const now = (globalThis.tinyReact ??= { cells: [], at: 0, effects: [] });
const { cells } = now;

export function useState(initial) {
  const index = now.at++;
  if (!(index in cells)) cells[index] = typeof initial === "function" ? initial() : initial;
  return [cells[index], (next) => { cells[index] = typeof next === "function" ? next(cells[index]) : next; }];
}

export function useRef(initial) {
  const index = now.at++;
  cells[index] ??= { current: initial };
  return cells[index];
}

export function useEffect(run, inputs) {
  const index = now.at++;
  const before = cells[index];
  cells[index] = inputs;
  if (!before || inputs.some((value, which) => !Object.is(value, before[which]))) now.effects.push(run);
}

export const useMemo = (make) => make();
export const useCallback = (run) => run;

// Renders the hook, runs its effects and returns what it gives after them.
export function render(hook) {
  now.at = 0;
  now.effects = [];
  hook();
  now.effects.forEach((run) => run());
  now.at = 0;
  return hook();
}
