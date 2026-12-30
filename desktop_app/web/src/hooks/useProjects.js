import { useCallback, useEffect, useMemo, useState } from "react";
import { postJson } from "../app/api.js";
import { loadSavedProjects,
 normalizeProject, saveSavedProjects, upsertProject } from "../app/utils.js";

async function requestChats(targetUrl, repoRoot) {
  const response = await fetch(`${targetUrl}/api/chats?repoRoot=${encodeURIComponent(repoRoot)}`);
  const data = await response.json();
  if (!response.ok) {
    throw new Error(data.detail || `Chat list request failed (${response.status})`);
  }
  return Array.isArray(data.chats) ? data.chats : [];
}

// Saved projects in the sidebar, which ones are expanded, and the chat list
// cached for each project that is not the active one.
export default function useProjects({ backendUrl, snapshot }) {
  const [savedProjects, setSavedProjects] = useState(() => loadSavedProjects());
  const [projectChats, setProjectChats] = useState({});
  const [expandedRepos, setExpandedRepos] = useState(() => new Set());

  const activeRepoRoot = normalizeProject(snapshot?.config?.repoRoot || "");

  useEffect(() => {
    if (!activeRepoRoot || !snapshot?.chats) {
      return;
    }
    setProjectChats((current) => ({
      ...current,
      [activeRepoRoot]: snapshot.chats,
    }));
  }, [activeRepoRoot, snapshot?.chats]);

  useEffect(() => {
    if (snapshot?.config?.repoRoot) {
      setExpandedRepos((prev) => new Set([...prev, snapshot.config.repoRoot]));
    }
  }, [snapshot?.config?.repoRoot]);

  const toggleRepo = (repoPath) => {
    setExpandedRepos((prev) => {
      const next = new Set(prev);
      if (next.has(repoPath)) {
        next.delete(repoPath);
      } else {
        next.add(repoPath);
      }
      return next;
    });
  };

  const expandRepos = (repoPaths) => setExpandedRepos((prev) => new Set([...prev, ...repoPaths]));

  const syncSavedProjects = (repoRoot) => {
    setSavedProjects((current) => {
      const nextProjects = upsertProject(current, repoRoot);
      saveSavedProjects(nextProjects);
      return nextProjects;
    });
  };

  const fetchProjectChats = async (repoRoot, urlOverride) => {
    const normalizedRepoRoot = normalizeProject(repoRoot);
    const targetUrl = urlOverride || backendUrl;
    if (!normalizedRepoRoot || !targetUrl) {
      return [];
    }
    const chats = await requestChats(targetUrl, normalizedRepoRoot);
    setProjectChats((current) => ({
      ...current,
      [normalizedRepoRoot]: chats,
    }));
    return chats;
  };

  useEffect(() => {
    if (!backendUrl) {
      return;
    }
    const expandedProjectPaths = savedProjects
      .map((project) => normalizeProject(project.path))
      .filter((path) => expandedRepos.has(path));
    expandedProjectPaths.forEach((repoRoot) => {
      if (repoRoot !== activeRepoRoot && !projectChats[repoRoot]) {
        void fetchProjectChats(repoRoot).catch(() => {});
      }
    });
  // fetchProjectChats is recreated each render; the listed state is what should trigger a fetch.
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [activeRepoRoot, backendUrl, expandedRepos, projectChats, savedProjects]);

  // Chats in these projects are the person's own; the backend asks for them
  // once after an update (backend/knownChats.js) and ignores later calls.
  const [projectsAtStart] = useState(() => savedProjects.map((project) => project.path));
  useEffect(() => {
    if (backendUrl) void postJson(backendUrl, "/api/projects/known", { paths: projectsAtStart }).catch(() => {});
  }, [backendUrl, projectsAtStart]);

  // Saved projects whose folder is gone (moved, renamed, deleted). They stay
  // in the list, marked, until the person removes them. Rechecked when the
  // list changes and when the window regains focus.
  const [missingProjects, setMissingProjects] = useState(() => new Set());
  const projectPathsKey = savedProjects.map((project) => project.path).join("\n");
  useEffect(() => {
    if (!backendUrl || !projectPathsKey) {
      setMissingProjects(new Set());
      return undefined;
    }
    let cancelled = false;
    const check = async () => {
      try {
        const response = await fetch(`${backendUrl}/api/projects/exists`, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ paths: projectPathsKey.split("\n") }),
        });
        if (!response.ok) return;
        const data = await response.json();
        if (cancelled) return;
        const missing = Object.entries(data.exists || {}).filter(([, exists]) => !exists).map(([path]) => path);
        setMissingProjects(new Set(missing));
      } catch {
        // Backend unreachable: say nothing rather than mark everything missing.
      }
    };
    void check();
    window.addEventListener("focus", check);
    return () => {
      cancelled = true;
      window.removeEventListener("focus", check);
    };
  }, [backendUrl, projectPathsKey]);

  // Pinned chats show whether their project is unfolded or not, so every list is
  // needed. After the window has opened, one at a time, and drawn once.
  useEffect(() => {
    if (!backendUrl || !projectPathsKey) return undefined;
    let cancelled = false;
    const timer = window.setTimeout(async () => {
      const lists = {};
      for (const repoRoot of projectPathsKey.split("\n").map(normalizeProject)) {
        if (cancelled) return;
        lists[repoRoot] = await requestChats(backendUrl, repoRoot).catch(() => null);
      }
      if (!cancelled) setProjectChats((current) => ({ ...lists, ...current }));
    }, 500);
    return () => {
      cancelled = true;
      window.clearTimeout(timer);
    };
  }, [backendUrl, projectPathsKey]);

  // Every known chat list by project, the open project's straight from the snapshot.
  const activeChats = snapshot?.chats;
  const chatsByRepo = useMemo(
    () => (activeRepoRoot && activeChats ? { ...projectChats, [activeRepoRoot]: activeChats } : projectChats),
    [activeChats, activeRepoRoot, projectChats],
  );
  const chatsForProject = useCallback((repoRoot) => chatsByRepo[normalizeProject(repoRoot)] || [], [chatsByRepo]);

  return {
    activeRepoRoot,
    chatsByRepo,
    chatsForProject,
    expandRepos,
    expandedRepos,
    fetchProjectChats,
    missingProjects,
    savedProjects,
    setProjectChats,
    setSavedProjects,
    syncSavedProjects,
    toggleRepo,
  };
}
