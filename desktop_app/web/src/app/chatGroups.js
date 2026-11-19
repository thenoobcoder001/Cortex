// Splits a project's chats into the main list and the "Settled" group.
// Order is kept as given (the backend lists newest first). `activeChatId`
// is the chat open right now in this project, if any: when it is settled the
// caller shows the Settled group expanded so the open chat stays visible.
export function splitSettledChats(chats, activeChatId = "") {
  const open = [];
  const settled = [];
  for (const chat of Array.isArray(chats) ? chats : []) {
    if (chat?.settled === true) {
      settled.push(chat);
    } else {
      open.push(chat);
    }
  }
  const activeIsSettled = Boolean(activeChatId) && settled.some((chat) => chat.chatId === activeChatId);
  return { open, settled, activeIsSettled };
}
