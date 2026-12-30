// What the sidebar's update button shows and does for each updater status
// from electron/main.js. Plain JS, no React.

const plainError = (error) => {
  const text = String(error || "");
  if (/ENOTFOUND|ECONN|ETIMEDOUT|net::|ERR_INTERNET/i.test(text)) return "No connection to the update server.";
  if (/\b404\b|latest\.yml|No published versions|\b406\b/i.test(text)) return "No release has been published yet.";
  return `${text.split("\n")[0].slice(0, 140) || "Something went wrong."}`;
};

// status: { state, version, error, progress, currentVersion, packaged }
// -> { action: "check" | "download" | "install" | "", label, title, tone, note }
// `note` is what a check that was asked for has to say.
export function updateButton(status) {
  const { state = "idle", version, error, progress, currentVersion, packaged } = status || {};
  if (packaged === false) {
    return { action: "check", label: "", tone: "", title: "Check for updates", note: "This copy runs from the code, so updates don't apply. They work in the installed app." };
  }
  if (state === "checking") return { action: "", label: "", tone: "busy", title: "Checking for updates...", note: "" };
  if (state === "available") return { action: "download", label: "Update", tone: "ready", title: `Download Cortex ${version}. It installs when you restart.`, note: "" };
  if (state === "downloading") return { action: "", label: progress || "0%", tone: "busy", title: `Downloading the update: ${progress || "0%"}`, note: "" };
  if (state === "ready") return { action: "install", label: "Restart", tone: "ready", title: `Restart to install Cortex ${version}`, note: "" };
  if (state === "error" && version) {
    return { action: "download", label: "Retry", tone: "problem", title: `The download of ${version} failed. ${plainError(error)} Click to try again.`, note: plainError(error) };
  }
  if (state === "error") return { action: "check", label: "", tone: "", title: "Check for updates", note: plainError(error) };
  const now = currentVersion ? `Cortex ${currentVersion}` : "Cortex";
  return { action: "check", label: "", tone: "", title: `${now}. Check for updates`, note: state === "up-to-date" ? `${now} is the latest version.` : "" };
}

// The next status from an event. A percentage arrives in `version` while
// downloading, and an error arrives without one, so the version is kept.
export function nextUpdateStatus(before, event) {
  const status = { ...before, ...event };
  if (event.state === "downloading") return { ...status, version: before?.version || null, progress: event.version || "" };
  if (event.state === "error") return { ...status, version: before?.state === "downloading" ? before.version : null };
  return status;
}
