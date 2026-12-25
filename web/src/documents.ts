import { strToU8, zipSync } from "fflate";

import { type Block, parseBlocks, parseSpans, segments } from "./markdown";

const escape = (text: string) =>
  text.replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f]/g, "").replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");

export function documentTitle(text: string): string {
  const heading = parseBlocks(text).find((block) => block.kind === "heading");
  const first = heading?.kind === "heading" ? heading.text : (text.trim().split("\n")[0] ?? "");
  return first.replace(/[*_`#]/g, "").trim().slice(0, 80) || "Document";
}

export function fileName(title: string, extension: string): string {
  return `${title.replace(/[^\p{L}\p{N}]+/gu, "-").replace(/^-|-$/g, "").toLowerCase() || "document"}.${extension}`;
}

export function saveFile(name: string, content: BlobPart, type: string): void {
  const url = URL.createObjectURL(new Blob([content], { type }));
  const link = document.createElement("a");
  link.href = url;
  link.download = name;
  link.click();
  setTimeout(() => URL.revokeObjectURL(url), 10_000);
}

// Word

const runs = (text: string, base = "") =>
  parseSpans(text)
    .map(({ text: words, bold, italic, code }) => {
      const style = `${base}${bold ? "<w:b/>" : ""}${italic ? "<w:i/>" : ""}${code ? '<w:rFonts w:ascii="Consolas" w:hAnsi="Consolas"/>' : ""}`;
      return words
        .split("\n")
        .map((line, index) => `<w:r>${style ? `<w:rPr>${style}</w:rPr>` : ""}${index ? "<w:br/>" : ""}<w:t xml:space="preserve">${escape(line)}</w:t></w:r>`)
        .join("");
    })
    .join("");

const paragraph = (content: string, properties = "") => `<w:p>${properties ? `<w:pPr>${properties}</w:pPr>` : ""}${content}</w:p>`;

function wordBlock(block: Block): string {
  if (block.kind === "heading") return paragraph(runs(block.text), `<w:pStyle w:val="Heading${Math.min(block.level, 3)}"/>`);
  if (block.kind === "text") return paragraph(runs(block.text));
  if (block.kind === "rule") return paragraph("", '<w:pBdr><w:bottom w:val="single" w:sz="6" w:space="1" w:color="C5CCDD"/></w:pBdr>');
  if (block.kind === "list")
    return block.items
      .map((item, index) => paragraph(`<w:r><w:t xml:space="preserve">${block.ordered ? `${block.start + index}.` : "•"}</w:t><w:tab/></w:r>${runs(item)}`, '<w:tabs><w:tab w:val="left" w:pos="500"/></w:tabs><w:spacing w:after="60"/><w:ind w:left="500" w:hanging="360"/>'))
      .join("");
  const columns = Math.max(block.head.length, ...block.rows.map((row) => row.length));
  const side = (name: string) => `<w:${name} w:val="single" w:sz="4" w:space="0" w:color="C5CCDD"/>`;
  const row = (cells: string[], bold: boolean) =>
    `<w:tr>${Array.from({ length: columns }, (_, index) => `<w:tc><w:tcPr><w:tcW w:w="${Math.floor(9000 / columns)}" w:type="dxa"/></w:tcPr>${paragraph(runs(cells[index] ?? "", bold ? "<w:b/>" : ""))}</w:tc>`).join("")}</w:tr>`;
  return `<w:tbl><w:tblPr><w:tblW w:w="9000" w:type="dxa"/><w:tblBorders>${["top", "left", "bottom", "right", "insideH", "insideV"].map(side).join("")}</w:tblBorders></w:tblPr><w:tblGrid>${`<w:gridCol w:w="${Math.floor(9000 / columns)}"/>`.repeat(columns)}</w:tblGrid>${row(block.head, true)}${block.rows.map((cells) => row(cells, false)).join("")}</w:tbl>${paragraph("")}`;
}

const XML = '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>';
const W = 'xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"';
const heading = (level: number, size: number) =>
  `<w:style w:type="paragraph" w:styleId="Heading${level}"><w:name w:val="heading ${level}"/><w:basedOn w:val="Normal"/><w:next w:val="Normal"/><w:pPr><w:keepNext/><w:spacing w:before="280" w:after="120"/><w:outlineLvl w:val="${level - 1}"/></w:pPr><w:rPr><w:b/><w:sz w:val="${size}"/></w:rPr></w:style>`;

export function toWord(text: string): Uint8Array<ArrayBuffer> {
  const files = {
    "[Content_Types].xml": `${XML}<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/><Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/><Override PartName="/word/styles.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.styles+xml"/></Types>`,
    "_rels/.rels": `${XML}<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="word/document.xml"/></Relationships>`,
    "word/_rels/document.xml.rels": `${XML}<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/styles" Target="styles.xml"/></Relationships>`,
    "word/styles.xml": `${XML}<w:styles ${W}><w:docDefaults><w:rPrDefault><w:rPr><w:rFonts w:ascii="Calibri" w:hAnsi="Calibri" w:cs="Calibri"/><w:sz w:val="22"/></w:rPr></w:rPrDefault><w:pPrDefault><w:pPr><w:spacing w:after="140" w:line="276" w:lineRule="auto"/></w:pPr></w:pPrDefault></w:docDefaults><w:style w:type="paragraph" w:default="1" w:styleId="Normal"><w:name w:val="Normal"/></w:style>${heading(1, 36)}${heading(2, 28)}${heading(3, 24)}</w:styles>`,
    "word/document.xml": `${XML}<w:document ${W}><w:body>${parseBlocks(text).map(wordBlock).join("")}<w:sectPr><w:pgSz w:w="11906" w:h="16838"/><w:pgMar w:top="1440" w:right="1440" w:bottom="1440" w:left="1440" w:header="708" w:footer="708" w:gutter="0"/></w:sectPr></w:body></w:document>`,
  };
  return zipSync(Object.fromEntries(Object.entries(files).map(([name, content]) => [name, strToU8(content)]))) as Uint8Array<ArrayBuffer>;
}

export const saveWord = (title: string, text: string) =>
  saveFile(fileName(title, "docx"), toWord(text), "application/vnd.openxmlformats-officedocument.wordprocessingml.document");

// PDF, through the browser's own print dialog, which has every font and language the device has

const spansHtml = (text: string) =>
  parseSpans(text)
    .map(({ text: words, bold, italic, code, href }) => {
      const safe = escape(words).replace(/\n/g, "<br>");
      if (href) return `<a href="${escape(href)}">${safe}</a>`;
      return bold ? `<b>${safe}</b>` : italic ? `<i>${safe}</i>` : code ? `<code>${safe}</code>` : safe;
    })
    .join("");

function htmlBlock(block: Block): string {
  if (block.kind === "heading") return `<h${Math.min(block.level, 3)}>${spansHtml(block.text)}</h${Math.min(block.level, 3)}>`;
  if (block.kind === "text") return `<p>${spansHtml(block.text)}</p>`;
  if (block.kind === "rule") return "<hr>";
  if (block.kind === "list") {
    const items = block.items.map((item) => `<li>${spansHtml(item)}</li>`).join("");
    return block.ordered ? `<ol start="${block.start}">${items}</ol>` : `<ul>${items}</ul>`;
  }
  const row = (cells: string[], tag: string) => `<tr>${cells.map((cell) => `<${tag}>${spansHtml(cell)}</${tag}>`).join("")}</tr>`;
  return `<table>${row(block.head, "th")}${block.rows.map((cells) => row(cells, "td")).join("")}</table>`;
}

export function printable(title: string, text: string): string {
  return `<!doctype html><meta charset="utf-8"><title>${escape(title)}</title><style>@page{margin:22mm 20mm}body{margin:0;color:#111;font:11.5pt/1.55 system-ui,sans-serif}h1{font-size:21pt;line-height:1.2;margin:0 0 12pt}h2{font-size:15pt;margin:18pt 0 6pt}h3{font-size:12.5pt;margin:14pt 0 4pt}h1,h2,h3{break-after:avoid}p,ul,ol,table{margin:0 0 9pt}ul,ol{padding-left:18pt}table{border-collapse:collapse;width:100%}th,td{border:1px solid #ccc;padding:5pt 7pt;text-align:left}hr{border:0;border-top:1px solid #ccc;margin:14pt 0}code{font-family:monospace}</style>${parseBlocks(text).map(htmlBlock).join("")}`;
}

export function savePdf(title: string, text: string): void {
  const frame = document.createElement("iframe");
  frame.style.cssText = "position:fixed;width:0;height:0;border:0;visibility:hidden";
  frame.setAttribute("aria-hidden", "true");
  frame.srcdoc = printable(title, text);
  frame.onload = () => {
    const page = frame.contentWindow!;
    // The dialog names the file after the top page.
    const before = document.title;
    document.title = title;
    page.onafterprint = () => {
      document.title = before;
      setTimeout(() => frame.remove(), 500);
    };
    page.focus();
    page.print();
    document.title = before;
  };
  document.body.append(frame);
}

// Copy

const plainSpans = (text: string) => parseSpans(text).map(({ text: words, href }) => (href && href !== words ? `${words} (${href})` : words)).join("");

function plainBlock(block: Block): string {
  if (block.kind === "heading" || block.kind === "text") return plainSpans(block.text);
  if (block.kind === "rule") return "";
  if (block.kind === "list") return block.items.map((item, index) => `${block.ordered ? `${block.start + index}.` : "•"} ${plainSpans(item)}`).join("\n");
  return [block.head, ...block.rows].map((row) => row.map(plainSpans).join("\t")).join("\n");
}

const isDocument = (language: string) => language === "document" || language === "doc";

/** A reply as a person would type it: no #, ** or ``` left in. */
export function plainText(reply: string): string {
  return segments(reply)
    .map((segment) => (segment.fenced && !isDocument(segment.language) ? segment.code : parseBlocks(segment.fenced ? segment.code : segment.text).map(plainBlock).filter(Boolean).join("\n\n")))
    .filter((part) => part.trim())
    .join("\n\n");
}

export function richText(reply: string): string {
  return segments(reply)
    .map((segment) => (segment.fenced && !isDocument(segment.language) ? `<pre>${escape(segment.code)}</pre>` : parseBlocks(segment.fenced ? segment.code : segment.text).map(htmlBlock).join("")))
    .join("");
}

/** Chat boxes and editors take the plain text; Word, Docs and email take the bold, lists and tables. */
export async function copyReply(reply: string): Promise<void> {
  const plain = plainText(reply);
  try {
    await navigator.clipboard.write([new ClipboardItem({ "text/plain": new Blob([plain], { type: "text/plain" }), "text/html": new Blob([richText(reply)], { type: "text/html" }) })]);
  } catch {
    await navigator.clipboard.writeText(plain);
  }
}
