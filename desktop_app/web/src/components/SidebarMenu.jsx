import { useEffect, useRef } from "react";

// The ⋯ menu of a chat (also on right-click) or a project. Arrow keys move, Esc
// closes and gives focus back to the button that opened it.
export default function SidebarMenu({ label, items, left, top, onClose }) {
  const menuRef = useRef(null);
  const closeRef = useRef(onClose);
  useEffect(() => {
    closeRef.current = onClose;
  });

  useEffect(() => {
    const opener = document.activeElement;
    menuRef.current?.querySelector("button")?.focus();
    const outside = (event) => {
      // A click on the button that opened it closes it there.
      if (event.target instanceof Node && (menuRef.current?.contains(event.target) || opener?.contains(event.target))) return;
      closeRef.current();
    };
    window.addEventListener("mousedown", outside, true);
    window.addEventListener("blur", outside);
    return () => {
      window.removeEventListener("mousedown", outside, true);
      window.removeEventListener("blur", outside);
      if (opener?.isConnected && (document.activeElement === document.body || !document.activeElement)) opener.focus();
    };
  }, []);

  const onKeyDown = (event) => {
    const buttons = [...menuRef.current.querySelectorAll("button")];
    const at = buttons.indexOf(document.activeElement);
    const next = { ArrowDown: at + 1, ArrowUp: at - 1, Home: 0, End: buttons.length - 1 }[event.key];
    if (next !== undefined) {
      event.preventDefault();
      buttons[(next + buttons.length) % buttons.length].focus();
    } else if (event.key === "Escape" || event.key === "Tab") {
      event.preventDefault();
      event.stopPropagation();
      onClose();
    }
  };

  return (
    <div
      ref={menuRef}
      className="project-menu fixed-menu side-menu"
      role="menu"
      aria-label={label}
      style={{ position: "fixed", left, top: Math.min(top, window.innerHeight - 40 * items.length - 24) }}
      onKeyDown={onKeyDown}
      onClick={(event) => event.stopPropagation()}
    >
      {items.map((item) => (
        <button
          key={item.label}
          type="button"
          role="menuitem"
          className={item.danger ? "danger-action" : ""}
          onClick={(event) => {
            event.stopPropagation();
            onClose();
            item.run();
          }}
        >
          {item.label}
        </button>
      ))}
    </div>
  );
}
