import { useEffect, useState } from "react";

const NONE = [];

// Chats in which `query` was said. Waits for a pause in typing.
export default function useMessageSearch(query, search) {
  const [result, setResult] = useState({ query: "", chats: NONE });
  const wanted = query.length >= 3 && Boolean(search);
  useEffect(() => {
    if (!wanted) return undefined;
    let alive = true;
    const timer = window.setTimeout(() => {
      search(query)
        .then((chats) => alive && setResult({ query, chats }))
        .catch(() => alive && setResult({ query, chats: NONE }));
    }, 150);
    return () => {
      alive = false;
      window.clearTimeout(timer);
    };
  }, [query, search, wanted]);
  // Older results stay up while the next ones load, so the list does not blink.
  return { chats: wanted ? result.chats : NONE, searching: wanted && result.query !== query };
}
