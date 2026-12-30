import { createContext, memo, useContext, useEffect, useRef, useState } from "react";
import ReactMarkdown, { defaultUrlTransform } from "react-markdown";
import remarkGfm from "remark-gfm";
import { Check, Copy } from "lucide-react";
import { pictureSource } from "../app/pictures.js";

const COPIED_MS = 1600;

// Wraps a fenced code block with a copy button. Copies the rendered text, so
// what lands on the clipboard matches what the user sees.
function CodeBlock({ children, node: _node, ...props }) {
  const preRef = useRef(null);
  const timerRef = useRef(null);
  const [state, setState] = useState("idle"); // "idle" | "copied" | "failed"

  useEffect(() => () => clearTimeout(timerRef.current), []);

  const handleCopy = async () => {
    const text = preRef.current?.querySelector("code")?.textContent ?? preRef.current?.textContent ?? "";
    try {
      await navigator.clipboard.writeText(text.replace(/\n$/, ""));
      setState("copied");
    } catch {
      setState("failed");
    }
    clearTimeout(timerRef.current);
    timerRef.current = setTimeout(() => setState("idle"), COPIED_MS);
  };

  const label = state === "copied" ? "Copied" : state === "failed" ? "Copy failed" : "Copy";
  return (
    <div className="code-block">
      <button
        type="button"
        className={`code-block-copy${state === "copied" ? " is-copied" : ""}`}
        onClick={() => void handleCopy()}
        aria-label={state === "idle" ? "Copy code" : label}
        title="Copy code"
      >
        {state === "copied" ? <Check size={13} aria-hidden="true" /> : <Copy size={13} aria-hidden="true" />}
        <span>{label}</span>
      </button>
      <pre ref={preRef} {...props}>{children}</pre>
    </div>
  );
}

// The folder of the project on screen, for pictures named by their path in it.
export const ProjectFolder = createContext("");

function Picture({ src, alt }) {
  const { file, href, site } = pictureSource(src, useContext(ProjectFolder));
  if (file) return <img src={file} alt={alt || ""} />;
  if (!href) return <span>{alt || "Picture"}</span>;
  return <a href={href} title={href} target="_blank" rel="noreferrer">Picture from {site}{alt ? `: ${alt}` : ""}</a>;
}

// Picture decides about picture addresses itself.
const urlTransform = (url, key) => (key === "src" ? url : defaultUrlTransform(url));

// One identity for the life of the app: a new object here would rebuild every
// code block (and lose its "Copied" state) on each redraw.
const PLUGINS = [remarkGfm];
const COMPONENTS = {
  a: ({ href, children, node: _node, ...props }) => (
    <a href={href} target="_blank" rel="noreferrer" {...props}>
      {children}
    </a>
  ),
  img: Picture,
  pre: CodeBlock,
};

// Parsing Markdown is the slow part of drawing a chat, so it only happens when
// the text changes.
export default memo(function MarkdownMessage({ content }) {
  return (
    <ReactMarkdown remarkPlugins={PLUGINS} components={COMPONENTS} urlTransform={urlTransform}>
      {String(content || "")}
    </ReactMarkdown>
  );
});
