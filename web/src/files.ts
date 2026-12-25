import { strFromU8, unzipSync } from "fflate";

export type TextFile = { name: string; text: string; /** Only the first part fitted. */ cut?: boolean };

export const FILE_LIMITS = { count: 3, bytes: 10 * 1024 * 1024, chars: 40_000 };
const TEXT = /\.(txt|md|markdown|csv|tsv|json|jsonl|ya?ml|toml|ini|env\.example|xml|html?|css|scss|m?[jt]sx?|cjs|py|rs|go|java|kt|swift|c|h|cpp|hpp|cs|php|rb|sh|sql|prisma|sol|move|cairo|log|tex|srt|vtt)$/i;
export const FILE_ACCEPT = ".pdf,.docx,.txt,.md,.csv,.tsv,.json,.yaml,.yml,.toml,.xml,.html,.css,.js,.ts,.tsx,.jsx,.py,.rs,.go,.java,.kt,.swift,.c,.h,.cpp,.cs,.php,.rb,.sh,.sql,.sol,.log,text/*";

async function pdfText(data: ArrayBuffer): Promise<string> {
  const [pdfjs, worker] = await Promise.all([import("pdfjs-dist"), import("pdfjs-dist/build/pdf.worker.min.mjs?url")]);
  pdfjs.GlobalWorkerOptions.workerSrc = worker.default;
  const task = pdfjs.getDocument({ data });
  try {
    const pdf = await task.promise;
    let text = "";
    for (let page = 1; page <= pdf.numPages && text.length < FILE_LIMITS.chars; page++) {
      const { items } = await (await pdf.getPage(page)).getTextContent();
      text += `${items.map((item) => ("str" in item ? item.str + (item.hasEOL ? "\n" : "") : "")).join("")}\n\n`;
    }
    return text;
  } finally {
    void task.destroy();
  }
}

function wordText(data: ArrayBuffer): string {
  // Only the document itself is unpacked, and never past a sane size.
  const files = unzipSync(new Uint8Array(data), { filter: (file) => file.name === "word/document.xml" && file.originalSize < 50_000_000 });
  const xml = files["word/document.xml"];
  if (!xml) throw new Error("no document");
  const page = new DOMParser().parseFromString(strFromU8(xml), "application/xml");
  return [...page.getElementsByTagName("w:p")]
    .map((paragraph) =>
      [...paragraph.getElementsByTagName("*")]
        .map((node) => (node.tagName === "w:t" ? node.textContent : node.tagName === "w:tab" && node.parentNode?.nodeName === "w:r" ? "\t" : node.tagName === "w:br" ? "\n" : ""))
        .join(""),
    )
    .join("\n");
}

/** Reads a document in this browser. Throws with a sentence fit to show. */
export async function readFile(file: File): Promise<TextFile> {
  if (file.size > FILE_LIMITS.bytes) throw new Error(`${file.name} is over ${FILE_LIMITS.bytes / 1024 / 1024} MB.`);
  const pdf = /\.pdf$/i.test(file.name) || file.type === "application/pdf";
  const word = /\.docx$/i.test(file.name);
  if (!pdf && !word && !TEXT.test(file.name) && !file.type.startsWith("text/")) throw new Error(`${file.name} can't be read. Use a PDF, a Word file (.docx), or a text or code file.`);
  let text: string;
  try {
    text = pdf ? await pdfText(await file.arrayBuffer()) : word ? wordText(await file.arrayBuffer()) : await file.text();
  } catch {
    throw new Error(`${file.name} could not be opened. It may be damaged or locked with a password.`);
  }
  text = text.replace(/\r\n?/g, "\n").replace(/\u0000/g, "").replace(/\n{3,}/g, "\n\n").trim();
  if (!text) throw new Error(pdf ? `${file.name} has no text in it. It is probably a scan.` : `${file.name} is empty.`);
  return text.length > FILE_LIMITS.chars ? { name: file.name, text: text.slice(0, FILE_LIMITS.chars), cut: true } : { name: file.name, text };
}

/** A message as the model sees it: the files first, then the words about them. */
export function withFiles(content: string, files: TextFile[] = []): string {
  if (files.length === 0) return content;
  const parts = files.map(({ name, text, cut }) => `<file name="${name.replace(/["<>\n]/g, "")}"${cut ? ' note="only the first part"' : ""}>\n${text}\n</file>`);
  return [...parts, content].join("\n\n");
}

export const roughTokens = (files: TextFile[]) => Math.ceil(files.reduce((sum, file) => sum + file.text.length, 0) / 4);
