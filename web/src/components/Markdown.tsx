import { Fragment, memo, type ReactNode, useEffect, useState } from "react";

import { documentTitle, saveFile, savePdf, saveWord } from "../documents";
import { type Block, parseBlocks, parseSpans, segments } from "../markdown";
import { Icon } from "./icons";
import { CopyButton } from "./ui";

// Models often leave a command in the middle of a sentence. Two words or more, starting with a known tool.
const COMMAND = /^(sudo|npm|npx|pnpm|yarn|bun|node|deno|pip3?|pipx|uv|python3?|brew|apt|apt-get|dnf|pacman|git|gh|docker|kubectl|cargo|rustup|go|curl|wget|cd|mkdir|chmod|ssh|make|solana|anchor|claude|opencode|br)\s+\S/;

function InlineCommand({ command }: { command: string }) {
  const [copied, setCopied] = useState(false);
  useEffect(() => {
    if (!copied) return;
    const timer = setTimeout(() => setCopied(false), 1_500);
    return () => clearTimeout(timer);
  }, [copied]);
  return (
    <button type="button" className="md-command" aria-label={copied ? "Copied" : `Copy command ${command}`} onClick={() => void navigator.clipboard.writeText(command).then(() => setCopied(true))}>
      <code>{command}</code>
      <Icon name={copied ? "check" : "copy"} size={13} />
    </button>
  );
}

function inline(text: string): ReactNode[] {
  return parseSpans(text).map(({ text: words, bold, italic, code, href }, index) => {
    if (href)
      return (
        <a key={index} href={href} target="_blank" rel="noreferrer noopener">
          {words}
        </a>
      );
    if (code && COMMAND.test(words)) return <InlineCommand key={index} command={words} />;
    const Tag = bold ? "strong" : italic ? "em" : code ? "code" : Fragment;
    return <Tag key={index}>{words}</Tag>;
  });
}

function BlockView({ block }: { block: Block }) {
  if (block.kind === "heading") {
    const Tag = `h${Math.min(block.level + 2, 5)}` as "h3";
    return <Tag>{inline(block.text)}</Tag>;
  }
  if (block.kind === "text") return <p>{inline(block.text)}</p>;
  if (block.kind === "rule") return <hr />;
  if (block.kind === "list") {
    const items = block.items.map((item, index) => <li key={index}>{inline(item)}</li>);
    return block.ordered ? <ol start={block.start}>{items}</ol> : <ul>{items}</ul>;
  }
  return (
    <div className="md-table">
      <table>
        <thead>
          <tr>{block.head.map((cell, index) => <th key={index}>{inline(cell)}</th>)}</tr>
        </thead>
        <tbody>
          {block.rows.map((row, index) => (
            <tr key={index}>{row.map((cell, column) => <td key={column}>{inline(cell)}</td>)}</tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

const Blocks = ({ text }: { text: string }) => parseBlocks(text).map((block, index) => <BlockView key={index} block={block} />);

const EXTENSIONS: Record<string, string> = {
  python: "py", javascript: "js", typescript: "ts", rust: "rs", bash: "sh", shell: "sh", json: "json", css: "css", xml: "html", html: "html", sql: "sql", java: "java", go: "go",
  c: "c", cpp: "cpp", csharp: "cs", php: "php", ruby: "rb", swift: "swift", kotlin: "kt", yaml: "yml", markdown: "md", tsx: "tsx", jsx: "jsx", toml: "toml", ini: "ini",
};
const NAMES: Record<string, string> = { js: "JavaScript", javascript: "JavaScript", ts: "TypeScript", typescript: "TypeScript", tsx: "TSX", jsx: "JSX", py: "Python", rs: "Rust", sh: "Shell", bash: "Bash", shell: "Shell", json: "JSON", css: "CSS", html: "HTML", xml: "HTML", sql: "SQL", cpp: "C++", csharp: "C#", php: "PHP", yaml: "YAML", yml: "YAML" };
const nameOf = (language: string) => NAMES[language] ?? (language ? language[0]!.toUpperCase() + language.slice(1) : "Code");

type Colored = { language: string; nodes: ReactNode };
type Tree = { type: string; value?: string; children?: Tree[]; properties?: { className?: string[] } };
const paint = (nodes: Tree[]): ReactNode =>
  nodes.map((node, index) => (node.type === "text" ? node.value : <span key={index} className={node.properties?.className?.join(" ")}>{paint(node.children ?? [])}</span>));

let engine: Promise<{ color: (code: string, language: string) => Colored }> | null = null;
// Loaded the first time a reply holds code. Yields nodes, never HTML.
const highlighter = () =>
  (engine ??= import("lowlight").then(({ common, createLowlight }) => {
    const lowlight = createLowlight(common);
    return {
      color(code, language) {
        const tree = language && lowlight.registered(language) ? lowlight.highlight(language, code) : lowlight.highlightAuto(code);
        return { language: language || tree.data?.language || "", nodes: paint(tree.children as Tree[]) };
      },
    };
  }));

const SHELLS = new Set(["bash", "sh", "shell", "zsh", "console", "terminal", "powershell", "cmd", "bat"]);

/** A command to run: the name of the place it goes, the line itself, and Copy. */
function RunBox({ code, language, closed }: { code: string; language: string; closed: boolean }) {
  // Prompt signs are for reading only; pasted, they would break the command.
  const command = code.replace(/^\s*[$>]\s+/gm, "");
  const windows = ["powershell", "cmd", "bat"].includes(language);
  return (
    <figure className="md-code md-run">
      <figcaption>
        <Icon name="terminal" size={17} />
        <span>{windows ? "Run in PowerShell" : "Run in your terminal"}</span>
        {closed ? <CopyButton text={command} className="small save" /> : null}
      </figcaption>
      <pre>
        <code>{command}</code>
      </pre>
    </figure>
  );
}

type Editing = { onSave?: (code: string) => void };

function CodeBox({ code, language, closed, onSave }: { code: string; language: string; closed: boolean } & Editing) {
  const [colored, setColored] = useState<(Colored & { code: string }) | null>(null);
  const [draft, setDraft] = useState<string | null>(null);
  useEffect(() => {
    let stale = false;
    // While a reply streams in, color it a few times a second at most.
    const timer = setTimeout(() => void highlighter().then(({ color }) => !stale && setColored({ ...color(code, language), code })), closed ? 0 : 150);
    return () => {
      stale = true;
      clearTimeout(timer);
    };
  }, [code, language, closed]);
  const known = language || colored?.language || "";
  return (
    <figure className="md-code">
      <figcaption>
        <span>{nameOf(known)}</span>
        {closed ? (
          draft === null ? (
            <>
              {onSave ? (
                <button type="button" className="small" onClick={() => setDraft(code)}>
                  <Icon name="edit" size={15} /> Edit
                </button>
              ) : null}
              <button type="button" className="small" aria-label="Download this code" onClick={() => saveFile(`code.${EXTENSIONS[known] ?? "txt"}`, code, "text/plain")}>
                <Icon name="download" size={15} />
              </button>
              <CopyButton text={code} className="small" />
            </>
          ) : (
            <>
              <button type="button" className="small" onClick={() => setDraft(null)}>
                Cancel
              </button>
              <button
                type="button"
                className="small save"
                onClick={() => {
                  onSave?.(draft);
                  setDraft(null);
                }}
              >
                Save
              </button>
            </>
          )
        ) : null}
      </figcaption>
      {draft === null ? (
        <pre>
          <code>{colored && code.startsWith(colored.code) ? [<Fragment key="done">{colored.nodes}</Fragment>, code.slice(colored.code.length)] : code}</code>
        </pre>
      ) : (
        <textarea
          autoFocus
          spellCheck={false}
          aria-label="Edit this code"
          rows={Math.min(24, draft.split("\n").length + 1)}
          value={draft}
          onChange={(event) => setDraft(event.target.value)}
          onKeyDown={(event) => {
            if (event.key === "Escape") setDraft(null);
            if (event.key !== "Tab" || event.shiftKey) return;
            event.preventDefault();
            const { selectionStart: start, selectionEnd: end } = event.currentTarget;
            event.currentTarget.setRangeText("  ", start, end, "end");
            setDraft(event.currentTarget.value);
          }}
        />
      )}
    </figure>
  );
}

/** Prompts, emails, captions: words meant to be pasted somewhere, so they wrap and copy in one tap. */
function CopyBox({ text, label, closed }: { text: string; label: string; closed: boolean }) {
  return (
    <figure className="md-copy">
      <figcaption>
        <span>{label}</span>
        {closed ? <CopyButton text={text} className="small" /> : null}
      </figcaption>
      <p>{text}</p>
    </figure>
  );
}

function DocumentCard({ text, closed }: { text: string; closed: boolean }) {
  const title = documentTitle(text);
  return (
    <figure className="md-doc">
      <figcaption>
        <Icon name="file" size={20} />
        <span>{title}</span>
        {closed ? (
          <>
            <button type="button" className="small primary" onClick={() => saveWord(title, text)}>
              <Icon name="download" size={15} /> Word
            </button>
            <button type="button" className="small" onClick={() => savePdf(title, text)}>
              <Icon name="download" size={15} /> PDF
            </button>
            <CopyButton text={text} className="small" />
          </>
        ) : (
          <small>Writing…</small>
        )}
      </figcaption>
      <div className="md md-page">
        <Blocks text={text} />
      </div>
    </figure>
  );
}

const COPY_LABELS: Record<string, string> = { text: "Text", txt: "Text", plaintext: "Text", prompt: "Prompt", email: "Email", copy: "Text", template: "Template" };

export const Markdown = memo(function Markdown({ text, onCode }: { text: string; onCode?: (at: number, code: string) => void }) {
  return (
    <div className="md">
      {segments(text).map((segment, index) => {
        if (!segment.fenced) return <Blocks key={index} text={segment.text} />;
        const { language, code, closed } = segment;
        if (language === "document" || language === "doc") return <DocumentCard key={index} text={code} closed={closed} />;
        if (COPY_LABELS[language]) return <CopyBox key={index} text={code} label={COPY_LABELS[language]!} closed={closed} />;
        // A script with a first line naming its interpreter is a file, not something to paste.
        if (SHELLS.has(language) && !code.startsWith("#!")) return <RunBox key={index} code={code} language={language} closed={closed} />;
        return <CodeBox key={index} code={code} language={language} closed={closed} onSave={onCode ? (next) => onCode(index, next) : undefined} />;
      })}
    </div>
  );
});
