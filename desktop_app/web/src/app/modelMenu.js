// Shapes a provider's model list for the model picker. Plain JS (no JSX) so
// the backend test runner can import it.

export const EFFORT_ORDER = ["Minimal", "Low", "Medium", "High", "Extra High", "Max", "Ultra"];

// Models arrive one per effort level: "GPT-6-Luna · Low", "GPT-6-Luna · Medium".
// The picker shows one row per model with its effort levels beside it, lowest
// first (agents list them in different orders):
//   [{ key, name, options: [{ id, effort }] }]
// A model with no effort levels is a row with a single option and effort "".
export function modelRows(models) {
  const rows = [];
  const byKey = new Map();
  for (const model of models || []) {
    const [namePart, ...effortParts] = String(model.label || "").split("·");
    const name = namePart.trim() || String(model.id || "").replace(/^[a-z]+:/, "");
    const key = model.subGroup || model.id;
    let row = byKey.get(key);
    if (!row) {
      row = { key, name, options: [] };
      byKey.set(key, row);
      rows.push(row);
    }
    row.options.push({ id: model.id, effort: effortParts.join("·").trim() });
  }
  for (const row of rows) {
    row.options.sort((a, b) => EFFORT_ORDER.indexOf(a.effort) - EFFORT_ORDER.indexOf(b.effort));
  }
  return rows;
}

// What the picker button says after the provider name: "GPT-6-Luna · Medium".
// The provider's own name is dropped from the front ("Claude Sonnet" under
// Claude reads "Sonnet"). Returns "" when the id is not in the list.
export function selectedModelDetail(models, selectedId, providerName = "") {
  for (const row of modelRows(models)) {
    const option = row.options.find((item) => item.id === selectedId);
    if (!option) continue;
    const prefix = `${providerName} `.toLowerCase();
    const name = providerName && row.name.toLowerCase().startsWith(prefix) ? row.name.slice(prefix.length) : row.name;
    return [name, option.effort].filter(Boolean).join(" · ");
  }
  return "";
}
