// Small time helpers. Plain JS (no JSX) so the backend test runner can import it.

// The backend stores chat times as UTC without a zone ("2026-11-19T04:05:52").
// Anything that already names a zone is left alone.
export function parseBackendTime(value) {
  const text = String(value || "").trim();
  if (!text) return null;
  const hasZone = /(?:Z|[+-]\d{2}:?\d{2})$/i.test(text);
  const date = new Date(hasZone ? text : `${text}Z`);
  return Number.isNaN(date.getTime()) ? null : date;
}

// How long ago, short enough for a sidebar row: "now", "5m", "3h", "6d",
// "3w", then a date ("13 Nov", with the year once it is a different year).
export function relativeTime(value, now = new Date()) {
  const date = parseBackendTime(value);
  if (!date) return "";
  const minutes = Math.floor((now.getTime() - date.getTime()) / 60000);
  if (minutes < 1) return "now";
  if (minutes < 60) return `${minutes}m`;
  const hours = Math.floor(minutes / 60);
  if (hours < 24) return `${hours}h`;
  const days = Math.floor(hours / 24);
  if (days < 7) return `${days}d`;
  if (days < 35) return `${Math.floor(days / 7)}w`;
  const sameYear = date.getFullYear() === now.getFullYear();
  return date.toLocaleDateString(undefined, sameYear
    ? { day: "numeric", month: "short" }
    : { day: "numeric", month: "short", year: "numeric" });
}
