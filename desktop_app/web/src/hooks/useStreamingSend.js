import { useEffect, useMemo, useRef, useState } from "react";
import { QUICK_COMMANDS } from "../app/constants.js";
import { readNdjsonStream, withPartialReply } from "../app/utils.js";
import { applyActivityEvent } from "../app/activity.js";
import { draftKey, givenBack } from "../app/drafts.js";
import useDrafts from "./useDrafts.js";

// The chat composer's send flow: the draft, the optimistic "pending turn" per
// chat while /api/chat/send-stream streams NDJSON events back, quick terminal
// commands, live-terminal sends, and interrupting a running chat.
export default function useStreamingSend({
  backendUrl,
  snapshot,
  setSnapshot,
  setRepoDraft,
  setError,
  postJson,
  syncSavedProjects,
  fetchProjectChats,
  terminal,
  onStreamEvent = null,
  runTypedCommand = null,
}) {
  const { liveTermWriteRef, runInTerminal, terminalPanelOpen, terminalViewMode } = terminal;
  const activeChatIdRef = useRef("");
  const snapshotRef = useRef(null);
  const backendUrlRef = useRef("");
  const { activeKey, clearDrafts, draft, drafts, moveDraft, setDraft } = useDrafts({
    repoRoot: snapshot?.config?.repoRoot || "",
    chatId: snapshot?.config?.activeChatId || "",
  });
  const [pendingTurns, setPendingTurns] = useState({});
  const [sendingChatIds, setSendingChatIds] = useState([]);

  useEffect(() => {
    activeChatIdRef.current = snapshot?.config?.activeChatId || "";
    snapshotRef.current = snapshot;
  }, [snapshot]);

  useEffect(() => {
    backendUrlRef.current = backendUrl;
  }, [backendUrl]);

  const activePendingTurn = useMemo(() => {
    const activeChatId = snapshot?.config?.activeChatId || "";
    return pendingTurns[activeChatId] || null;
  }, [pendingTurns, snapshot?.config?.activeChatId]);

  const preservePartialAssistantMessage = (chatId, assistantText) => {
    const partial = String(assistantText || "");
    if (!partial.trim()) {
      return;
    }
    setSnapshot((current) => {
      if (!current || current.config?.activeChatId !== chatId) {
        return current;
      }
      const existingMessages = Array.isArray(current.messages) ? current.messages : [];
      const messages = withPartialReply(existingMessages, partial);
      return messages === existingMessages ? current : { ...current, messages };
    });
  };

  const handleInterruptChat = () => stopChat(snapshot?.config?.activeChatId || "");

  const stopChat = async (activeChatId) => {
    if (!activeChatId) {
      return;
    }
    setError("");
    // Optimistically clear all loading indicators immediately
    setPendingTurns((current) => {
      if (!current[activeChatId]) return current;
      return { ...current, [activeChatId]: { ...current[activeChatId], running: false, stoppedAt: Date.now() } };
    });
    setSendingChatIds((current) => current.filter((id) => id !== activeChatId));
    setSnapshot((current) => {
      if (!current) return current;
      return { ...current, runningChatIds: (current.runningChatIds || []).filter((id) => id !== activeChatId) };
    });
    try {
      await postJson("/api/chats/interrupt", { chatId: activeChatId });
    } catch (nextError) {
      setError(String(nextError));
    }
  };

  const sendToAI = async (message) => {
    const snap = snapshotRef.current;
    const url = backendUrlRef.current;
    if (!snap || !url) return;
    const chatId = snap.config?.activeChatId || "";
    if (!chatId) return;

    const requestPayload = {
      message,
      chatId,
      repoRoot: snap.config?.repoRoot || "",
      model: snap.config?.model || "",
      promptPreset: snap.config?.promptPreset || "",
      permissionMode: snap.config?.permissionMode || "",
    };

    setSendingChatIds((current) => (current.includes(chatId) ? current : [...current, chatId]));
    setPendingTurns((current) => ({
      ...current,
      [chatId]: { chatId, userMessage: null, assistantText: "", running: true, startedAt: Date.now(), activity: [] },
    }));

    try {
      const response = await fetch(`${url}/api/chat/send-stream`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(requestPayload),
      });
      if (!response.ok) {
        const data = await response.json().catch(() => null);
        throw new Error(data?.detail || `Request failed (${response.status})`);
      }
      await readNdjsonStream(response, (event) => {
        onStreamEvent?.(event);
        const eventChatId = event.chatId || chatId;
        if (event.type === "message_added") {
          if (event.snapshot && activeChatIdRef.current === eventChatId) setSnapshot(event.snapshot);
        } else if (event.type === "cli_output" || event.type === "assistant") {
          setPendingTurns((current) => ({
            ...current,
            [eventChatId]: {
              ...current[eventChatId],
              chatId: eventChatId,
              userMessage: null,
              assistantText: event.type === "assistant"
                ? (event.text || "")
                : `${current[eventChatId]?.assistantText || ""}${event.text || ""}`,
              running: true,
            },
          }));
        } else if (event.type === "tool_call" || event.type === "tool_result") {
          setPendingTurns((current) => {
            const previous = current[eventChatId] || {};
            const activity = applyActivityEvent(previous.activity, event);
            if (activity === previous.activity) return current;
            return { ...current, [eventChatId]: { ...previous, chatId: eventChatId, userMessage: null, running: true, activity } };
          });
        } else if (event.type === "completed") {
          if (event.snapshot) {
            setSnapshot(event.snapshot);
            setRepoDraft(event.snapshot.config.repoRoot);
            syncSavedProjects(event.snapshot.config.repoRoot);
          }
          setPendingTurns((current) => { const next = { ...current }; delete next[eventChatId]; return next; });
          setSendingChatIds((current) => current.filter((id) => id !== eventChatId));
        } else if (event.type === "error") {
          setPendingTurns((current) => { const next = { ...current }; delete next[eventChatId]; return next; });
          setSendingChatIds((current) => current.filter((id) => id !== eventChatId));
          setError(event.message || "Stream failed.");
        }
      });
    } catch (err) {
      setPendingTurns((current) => { const next = { ...current }; delete next[chatId]; return next; });
      setSendingChatIds((current) => current.filter((id) => id !== chatId));
      setError(String(err));
    }
  };

  const pollTerminalThenNotifyAI = async (userCommand, chatId) => {
    const maxWaitMs = 120000;
    const pollMs = 3000;
    const stableMs = 6000;
    const start = Date.now();
    let lastHistory = "";
    let lastChangedAt = Date.now();

    while (Date.now() - start < maxWaitMs) {
      await new Promise((r) => window.setTimeout(r, pollMs));
      try {
        const snap = await fetch(`${backendUrlRef.current}/api/terminal?chatId=${encodeURIComponent(chatId)}`).then((r) => r.json());
        const history = snap?.history || "";
        if (history !== lastHistory) {
          lastHistory = history;
          lastChangedAt = Date.now();
        } else if (lastHistory.length > 0 && Date.now() - lastChangedAt >= stableMs) {
          break;
        }
      } catch {
        break;
      }
    }

    if (!lastHistory.trim()) return;

    // Strip ANSI escape codes before sending to AI
    const clean = lastHistory.replace(/[\u001b\u009b][[()#;?]*(?:[0-9]{1,4}(?:;[0-9]{0,4})*)?[0-9A-ORZcf-nqry=><]/g, "").trim();
    const contextMessage = `Terminal output for \`${userCommand}\`:\n\`\`\`\n${clean}\n\`\`\`\n\nBriefly summarise what happened and flag any issues.`;
    await sendToAI(contextMessage);
  };

  // Sends one message to the open chat and follows its stream. `onEvent` sees
  // this turn's events only, plus an "error" if the request itself fails.
  const sendMessage = async (outgoingMessage, { fromComposer = false, inputMethod = "", superviseTurn = false, onEvent = null } = {}) => {
    const currentConfig = snapshot?.config || {};
    const currentChatId = snapshot?.config?.activeChatId || "";
    const requestPayload = {
      message: outgoingMessage,
      chatId: currentChatId || null,
      repoRoot: currentConfig.repoRoot || "",
      model: currentConfig.model || "",
      promptPreset: currentConfig.promptPreset || "",
      permissionMode: currentConfig.permissionMode || "",
      ...(inputMethod ? { inputMethod } : {}),
      // This message only; the chat's own mode stays as it is.
      ...(superviseTurn ? { superviseTurn } : {}),
    };
    if (currentChatId && sendingChatIds.includes(currentChatId)) {
      if (!fromComposer) {
        onEvent?.({ type: "error", chatId: currentChatId, message: "This chat is still working." });
        return;
      }
      // Typed while the agent works: it goes straight to it.
      setError("");
      setDraft("", activeKey);
      const added = await addToWork(currentChatId, outgoingMessage).catch(() => false);
      if (!added) {
        setDraft(givenBack(outgoingMessage), activeKey);
        setError("The agent can't take a message right now. Send it when it finishes, or press Stop first.");
      }
      return;
    }

    const requestKey = currentChatId || `draft:${Date.now()}`;
    let resolvedChatId = requestKey;
    const previousPendingTurn = currentChatId ? pendingTurns[currentChatId] : null;
    if (currentChatId && previousPendingTurn?.assistantText && !previousPendingTurn?.running) {
      preservePartialAssistantMessage(currentChatId, previousPendingTurn.assistantText);
      setPendingTurns((current) => {
        const next = { ...current };
        delete next[currentChatId];
        return next;
      });
    }
    // A spoken message leaves whatever is typed in the composer alone.
    if (fromComposer) setDraft("", activeKey);
    // Until the chat has the message it is nowhere else: back in the box with
    // it if the turn ends first.
    let taken = false;
    let ended = false;
    const giveBack = () => {
      if (fromComposer && !taken && !ended) setDraft(givenBack(outgoingMessage), activeKey);
      ended = true;
    };
    setError("");
    setPendingTurns((current) => ({
      ...current,
      [requestKey]: { chatId: requestKey, userMessage: outgoingMessage, assistantText: "", running: true, startedAt: Date.now(), activity: [] },
    }));
    setSendingChatIds((current) => (current.includes(requestKey) ? current : [...current, requestKey]));

    try {
      const response = await fetch(`${backendUrl}/api/chat/send-stream`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(requestPayload),
      });
      if (!response.ok) {
        const data = await response.json().catch(() => null);
        throw new Error(data?.detail || `Request failed (${response.status})`);
      }

      await readNdjsonStream(response, (event) => {
        onStreamEvent?.(event);
        onEvent?.(event);
        const eventChatId = event.chatId || requestKey;

        switch (event.type) {
          case "user_message": {
            resolvedChatId = eventChatId;
            taken = true;
            if (!currentChatId) moveDraft(activeKey, draftKey(currentConfig.repoRoot, eventChatId));
            if (
              event.snapshot &&
              (activeChatIdRef.current === "" || activeChatIdRef.current === event.chatId)
            ) {
              setSnapshot(event.snapshot);
              setRepoDraft(event.snapshot.config.repoRoot);
              syncSavedProjects(event.snapshot.config.repoRoot);
            }
            setSendingChatIds((current) => {
              const next = current.filter((chatId) => chatId !== requestKey);
              return next.includes(eventChatId) ? next : [...next, eventChatId];
            });
            setPendingTurns((current) => {
              const previous = current[eventChatId] || current[requestKey] || {};
              const next = { ...current };
              delete next[requestKey];
              next[eventChatId] = {
                ...previous,
                chatId: eventChatId,
                userMessage: event.message,
                assistantText: previous.assistantText || "",
                running: true,
              };
              return next;
            });
            break;
          }
          case "message_added":
            if (event.snapshot && activeChatIdRef.current === event.chatId) setSnapshot(event.snapshot);
            setPendingTurns((current) => (current[eventChatId]
              ? { ...current, [eventChatId]: { ...current[eventChatId], userMessage: event.message } }
              : current));
            break;
          case "cli_output":
            setPendingTurns((current) => {
              const previous = current[eventChatId] || current[requestKey] || {};
              return {
                ...current,
                [eventChatId]: {
                  ...previous,
                  chatId: eventChatId,
                  userMessage: previous.userMessage || outgoingMessage,
                  assistantText: `${previous.assistantText || ""}${event.text || ""}`,
                  running: true,
                },
              };
            });
            break;
          case "assistant":
            setPendingTurns((current) => {
              const previous = current[eventChatId] || current[requestKey] || {};
              return {
                ...current,
                [eventChatId]: {
                  ...previous,
                  chatId: eventChatId,
                  userMessage: previous.userMessage || outgoingMessage,
                  assistantText: event.text || "",
                  running: true,
                },
              };
            });
            break;
          case "tool_call":
          case "tool_result":
            // The live activity line and step list (commands, reads, edits).
            setPendingTurns((current) => {
              const previous = current[eventChatId] || current[requestKey] || {};
              const activity = applyActivityEvent(previous.activity, event);
              if (activity === previous.activity) return current;
              return {
                ...current,
                [eventChatId]: {
                  ...previous,
                  chatId: eventChatId,
                  userMessage: previous.userMessage || outgoingMessage,
                  assistantText: previous.assistantText || "",
                  running: true,
                  activity,
                },
              };
            });
            break;
          case "completed":
            ended = true;
            if (event.snapshot) {
              setSnapshot(event.snapshot);
              setRepoDraft(event.snapshot.config.repoRoot);
              syncSavedProjects(event.snapshot.config.repoRoot);
              void fetchProjectChats(event.snapshot.config.repoRoot).catch(() => {});
            }
            setPendingTurns((current) => {
              const next = { ...current };
              delete next[eventChatId];
              return next;
            });
            setSendingChatIds((current) => current.filter((chatId) => chatId !== eventChatId && chatId !== requestKey));
            break;
          case "interrupted":
            giveBack();
            if (event.snapshot) {
              setSnapshot(event.snapshot);
              setRepoDraft(event.snapshot.config.repoRoot);
              syncSavedProjects(event.snapshot.config.repoRoot);
              void fetchProjectChats(event.snapshot.config.repoRoot).catch(() => {});
            }
            setPendingTurns((current) => {
              const partialText = event.partialText || current[eventChatId]?.assistantText || "";
              preservePartialAssistantMessage(eventChatId, partialText);
              const next = { ...current };
              delete next[eventChatId];
              delete next[requestKey];
              return next;
            });
            setSendingChatIds((current) => current.filter((chatId) => chatId !== eventChatId && chatId !== requestKey));
            break;
          case "error":
            giveBack();
            if (event.snapshot) setSnapshot(event.snapshot);
            setPendingTurns((current) => {
              const partialText = current[eventChatId]?.assistantText || current[requestKey]?.assistantText || "";
              if (!event.snapshot) preservePartialAssistantMessage(eventChatId, partialText);
              const next = { ...current };
              delete next[eventChatId];
              delete next[requestKey];
              return next;
            });
            setSendingChatIds((current) => current.filter((chatId) => chatId !== eventChatId && chatId !== requestKey));
            if (activeChatIdRef.current === eventChatId || activeChatIdRef.current === "") {
              setError(event.message || "Stream failed.");
            }
            break;
          default:
            break;
        }
      });
      if (!taken && !ended) throw new Error("Cortex's background part stopped answering before it had your message.");
    } catch (nextError) {
      giveBack();
      setPendingTurns((current) => {
        const partialText = current[resolvedChatId]?.assistantText || current[requestKey]?.assistantText || "";
        preservePartialAssistantMessage(resolvedChatId, partialText);
        const next = { ...current };
        delete next[requestKey];
        delete next[resolvedChatId];
        return next;
      });
      setSendingChatIds((current) => current.filter((chatId) => chatId !== requestKey && chatId !== resolvedChatId));
      setError(String(nextError));
      onEvent?.({ type: "error", message: String(nextError) });
    }
  };

  // Gives a message to the agent already working in that chat. False when it
  // can't take one. The chat shows it when the turn's stream reports it.
  const addToWork = async (chatId, message, { inputMethod = "", superviseTurn = false } = {}) => (
    await postJson("/api/chat/add", { chatId, message, ...(inputMethod ? { inputMethod } : {}), ...(superviseTurn ? { superviseTurn } : {}) })
  ).added === true;

  const handleSend = async () => {
    if (!draft.trim()) return;

    const outgoingMessage = draft.trim();

    // Live terminal mode — stream AI response directly into xterm
    if (terminalViewMode === "live" && terminalPanelOpen && liveTermWriteRef.current) {
      let taken = false;
      setDraft("", activeKey);
      setError("");
      const write = liveTermWriteRef.current;
      const currentConfig = snapshot?.config || {};
      const currentChatId = snapshot?.config?.activeChatId || "";

      // Echo the user input into xterm
      write(`\r\n\x1b[32m>\x1b[0m ${outgoingMessage}\r\n\r\n`);

      const requestPayload = {
        message: outgoingMessage,
        chatId: currentChatId || null,
        repoRoot: currentConfig.repoRoot || "",
        model: currentConfig.model || "",
        promptPreset: currentConfig.promptPreset || "",
        permissionMode: currentConfig.permissionMode || "",
      };

      try {
        const response = await fetch(`${backendUrl}/api/chat/send-stream`, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify(requestPayload),
        });
        if (!response.ok) {
          const data = await response.json().catch(() => null);
          throw new Error(data?.detail || `Request failed (${response.status})`);
        }
        let hadCliOutput = false;
        await readNdjsonStream(response, (event) => {
          onStreamEvent?.(event);
          if (event.type === "user_message" || event.type === "completed") taken = true;
          if (event.type === "cli_output") {
            const chunk = event.text || "";
            if (chunk) {
              hadCliOutput = true;
              write(chunk);
            }
          } else if (event.type === "assistant") {
            // CLI providers (claude/codex/agy) already streamed the full text
            // via cli_output chunks — writing it again here would double the response.
            if (!hadCliOutput) {
              write(event.text || "");
            }
          } else if (event.type === "completed") {
            write("\r\n");
            if (event.snapshot) {
              setSnapshot(event.snapshot);
              setRepoDraft(event.snapshot.config.repoRoot);
              syncSavedProjects(event.snapshot.config.repoRoot);
            }
          } else if (event.type === "error") {
            write(`\r\n\x1b[31mError: ${event.message || "Stream failed."}\x1b[0m\r\n`);
          }
        });
      } catch (nextError) {
        write(`\r\n\x1b[31mError: ${String(nextError)}\x1b[0m\r\n`);
      }
      if (!taken) setDraft(givenBack(outgoingMessage), activeKey);
      return;
    }

    // Quick terminal commands — run in terminal, show in chat, poll output → AI
    for (const qc of QUICK_COMMANDS) {
      if (qc.patterns.some((p) => p.test(outgoingMessage))) {
        setDraft("");
        setError("");

        // List AVDs directly in chat — no terminal needed
        if (qc.type === "list-avds") {
          try {
            const data = await fetch(`${backendUrl}/api/android/avds`).then((r) => r.json());
            const avds = data.avds || [];
            const listText = avds.length
              ? `Available emulators:\n${avds.map((a) => `  • ${a}`).join("\n")}\n\nType \`open emulator <name>\` to launch one.`
              : "No emulators found. Make sure Android SDK is installed and at least one AVD is created.";
            setSnapshot((current) => {
              if (!current) return current;
              return {
                ...current,
                messages: [
                  ...(current.messages || []),
                  { role: "user", content: outgoingMessage },
                  { role: "assistant", content: listText },
                ],
              };
            });
          } catch (nextError) {
            setError(String(nextError));
          }
          return;
        }

        // Launch Emulator via API
        if (qc.type === "launch-emulator") {
          const args = qc.buildCommand(outgoingMessage);
          if (!args.avd) {
            // If no AVD name provided, first list them
            void fetch(`${backendUrl}/api/android/avds`).then(r => r.json()).then(data => {
              const avds = data.avds || [];
              const listText = avds.length
                ? `Please specify which emulator to launch:\n${avds.map((a) => `  • ${a}`).join("\n")}\n\nExample: \`open emulator ${avds[0]}\``
                : "No emulators found to launch.";
              setSnapshot((current) => {
                if (!current) return current;
                return {
                  ...current,
                  messages: [
                    ...(current.messages || []),
                    { role: "user", content: outgoingMessage },
                    { role: "assistant", content: listText },
                  ],
                };
              });
            });
          } else {
            // Try to launch the specific AVD
            try {
              const res = await fetch(`${backendUrl}/api/android/launch`, {
                method: "POST",
                headers: { "Content-Type": "application/json" },
                body: JSON.stringify({ avd: args.avd })
              });
              const data = await res.json();
              if (res.ok) {
                setSnapshot((current) => {
                  if (!current) return current;
                  return {
                    ...current,
                    messages: [
                      ...(current.messages || []),
                      { role: "user", content: outgoingMessage },
                      { role: "assistant", content: data.message || `Launching ${args.avd}...` },
                    ],
                  };
                });
              } else {
                setError(`Error launching emulator: ${data.detail}`);
              }
            } catch (launchErr) {
              setError(`Error launching emulator: ${String(launchErr)}`);
            }
          }
          return;
        }

        const cmd = qc.buildCommand(outgoingMessage);
        const chatId = snapshot?.config?.activeChatId || "";
        setSnapshot((current) => {
          if (!current) return current;
          return {
            ...current,
            messages: [
              ...(current.messages || []),
              { role: "user", content: outgoingMessage },
              { role: "assistant", content: `Running in terminal:\n\`${cmd}\`\n\nWaiting for output...` },
            ],
          };
        });
        void runInTerminal(cmd)
          .then(() => pollTerminalThenNotifyAI(outgoingMessage, chatId))
          .catch((nextError) => setError(String(nextError)));
        return;
      }
    }

    // "Add project X" is for Cortex: an agent can't change the app it runs in.
    const reply = await runTypedCommand?.(outgoingMessage);
    if (reply) {
      // It may have opened another project, whose own text stays.
      setDraft("", activeKey);
      setError("");
      setSnapshot((current) => current && {
        ...current,
        messages: [...(current.messages || []), { role: "user", content: outgoingMessage }, { role: "assistant", content: reply }],
      });
      return;
    }

    await sendMessage(outgoingMessage, { fromComposer: true });
  };

  return {
    addToWork,
    activeDraftKey: activeKey,
    activePendingTurn,
    clearDrafts,
    draft,
    drafts,
    handleInterruptChat,
    handleSend,
    pendingTurns,
    sendMessage,
    sendingChatIds,
    setDraft,
    setPendingTurns,
    setSendingChatIds,
    stopChat,
  };
}
