// The markdown models write in chat, as plain data: shown on the page, saved as Word, and printed from one parse.
export type Block =
  | { kind: "heading"; level: number; text: string }
  | { kind: "text"; text: string }
  | { kind: "list"; ordered: boolean; start: number; items: string[] }
  | { kind: "table"; head: string[]; rows: string[][] }
  | { kind: "rule" };

export type Span = { text: string; bold?: boolean; italic?: boolean; code?: boolean; href?: string };

const BULLET = /^\s*[-*+]\s+/;
const NUMBER = /^\s*(\d+)[.)]\s+/;
const HEADING = /^(#{1,6})\s+/;
const RULE = /^\s*([-*_])(\s*\1){2,}\s*$/;
const TABLE_RULE = /^\s*\|?\s*:?-{2,}:?\s*(\|\s*:?-{2,}:?\s*)*\|?\s*$/;
const cells = (row: string) => row.trim().replace(/^\||\|$/g, "").split("|").map((cell) => cell.trim());

export function parseBlocks(text: string): Block[] {
  const lines = text.split("\n");
  const out: Block[] = [];
  const isTable = (at: number) => lines[at]!.includes("|") && TABLE_RULE.test(lines[at + 1] ?? "");
  const special = (at: number) => [BULLET, NUMBER, HEADING, RULE].some((mark) => mark.test(lines[at]!)) || isTable(at);
  let at = 0;
  const take = (mark: RegExp) => {
    const items: string[] = [];
    while (at < lines.length && mark.test(lines[at]!) && !RULE.test(lines[at]!)) items.push(lines[at++]!.replace(mark, ""));
    return items;
  };
  while (at < lines.length) {
    const line = lines[at]!;
    if (!line.trim()) at++;
    else if (RULE.test(line)) {
      out.push({ kind: "rule" });
      at++;
    } else if (HEADING.test(line)) {
      out.push({ kind: "heading", level: HEADING.exec(line)![1]!.length, text: line.replace(HEADING, "").trim() });
      at++;
    } else if (isTable(at)) {
      const head = cells(line);
      at += 2;
      const rows: string[][] = [];
      while (at < lines.length && lines[at]!.includes("|")) rows.push(cells(lines[at++]!));
      out.push({ kind: "table", head, rows });
    } else if (BULLET.test(line)) out.push({ kind: "list", ordered: false, start: 1, items: take(BULLET) });
    else if (NUMBER.test(line)) out.push({ kind: "list", ordered: true, start: Number(NUMBER.exec(line)![1]), items: take(NUMBER) });
    else {
      const first = at++;
      while (at < lines.length && lines[at]!.trim() && !special(at)) at++;
      out.push({ kind: "text", text: lines.slice(first, at).join("\n") });
    }
  }
  return out;
}

export function parseSpans(text: string): Span[] {
  return text
    .split(/(`[^`\n]+`|\*\*[^*\n]+\*\*|\*[^*\s][^*\n]*\*|\[[^\]\n]+\]\(https?:\/\/[^\s)]+\))/g)
    .filter(Boolean)
    .map((part) => {
      if (/^`.+`$/.test(part)) return { text: part.slice(1, -1), code: true };
      if (/^\*\*.+\*\*$/.test(part)) return { text: part.slice(2, -2), bold: true };
      if (/^\*[^*].*\*$/.test(part)) return { text: part.slice(1, -1), italic: true };
      const link = /^\[([^\]]+)\]\((https?:\/\/[^\s)]+)\)$/.exec(part);
      return link ? { text: link[1]!, href: link[2]! } : { text: part };
    });
}

export type Segment = { fenced: false; text: string } | { fenced: true; language: string; code: string; closed: boolean };

/** Splits a reply at its ``` fences. A fence still being written counts as open. */
export function segments(text: string): Segment[] {
  const parts = text.split(/^```/m);
  return parts.map((part, index) => {
    if (index % 2 === 0) return { fenced: false, text: part.replace(/^[^\S\n]*\n/, "") };
    const end = part.indexOf("\n");
    return {
      fenced: true,
      language: (end < 0 ? part : part.slice(0, end)).trim().toLowerCase(),
      code: end < 0 ? "" : part.slice(end + 1).replace(/\n$/, ""),
      closed: index < parts.length - 1,
    };
  });
}

/** The reply with the code of its `at`-th segment replaced. */
export function replaceCode(text: string, at: number, code: string): string {
  const parts = text.split(/^```/m);
  const part = parts[at];
  if (part === undefined || at % 2 === 0) return text;
  parts[at] = `${part.slice(0, part.indexOf("\n") + 1)}${code}\n`;
  return parts.join("```");
}
