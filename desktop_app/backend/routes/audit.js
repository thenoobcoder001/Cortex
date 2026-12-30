"use strict";

async function handle(ctx) {
  const { method, pathname, url, body, reply, replyText, service, assertRepoRoot, isLocal } = ctx;

  if (method === "GET" && pathname === "/api/audit/export") {
    const repoRoot = url.searchParams.get("repoRoot") || null;
    assertRepoRoot(repoRoot, service);
    replyText(200, service.exportAuditEntries(repoRoot), {
      "Content-Type": "application/x-ndjson; charset=utf-8",
      "Content-Disposition": 'attachment; filename="cortex-audit.jsonl"',
    });
    return true;
  }

  if (method === "GET" && pathname === "/api/audit") {
    const repoRoot = url.searchParams.get("repoRoot") || null;
    assertRepoRoot(repoRoot, service);
    reply(200, service.listAuditEntries(repoRoot, {
      limit: url.searchParams.get("limit") || 200,
      action: url.searchParams.get("action") || "",
      provider: url.searchParams.get("provider") || "",
    }));
    return true;
  }

  // "I know about this" on the Audit page, for the missing entries it shows.
  //   POST /api/audit/acknowledge { repoRoot, gaps: [{ to, written }] }
  if (method === "POST" && pathname === "/api/audit/acknowledge") {
    if (!isLocal) {
      reply(403, { detail: "Only the desktop app can acknowledge missing entries." });
      return true;
    }
    assertRepoRoot(body.repoRoot, service);
    reply(200, { acknowledged: Boolean(service.acknowledgeAuditGaps(body.repoRoot, Array.isArray(body.gaps) ? body.gaps : [])) });
    return true;
  }

  return false;
}

module.exports = { handle };
