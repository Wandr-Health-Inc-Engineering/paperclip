import { readZip } from "./zip.js";

// The text inside a Word, Excel or PowerPoint file (phase 22), so the chat can
// read what people attach: Claude's Read tool opens text, images and PDFs, not
// Office files. Word → paragraphs (headings marked), Excel → one CSV block per
// sheet, PowerPoint → the text of each slide. Read straight from the file's XML.

export type OfficeKind = "docx" | "xlsx" | "pptx";
export const OFFICE_KINDS: OfficeKind[] = ["docx", "xlsx", "pptx"];

const MAX_SHEET_ROWS = 2_000;
const MAX_CHARS = 400_000;
const MAX_COLUMNS = 16_384;
const MAX_CELLS = 200_000;

const XML_ENTITIES: Record<string, string> = { amp: "&", lt: "<", gt: ">", quot: '"', apos: "'" };
function unescapeXml(s: string): string {
  return s.replace(/&(#x[0-9a-f]+|#\d+|amp|lt|gt|quot|apos);/gi, (_, e: string) => {
    if (e[0] === "#") {
      const code = e[1] === "x" || e[1] === "X" ? parseInt(e.slice(2), 16) : parseInt(e.slice(1), 10);
      return Number.isFinite(code) && code > 0 && code <= 0x10ffff ? String.fromCodePoint(code) : "";
    }
    return XML_ENTITIES[e.toLowerCase()] ?? "";
  });
}

/** The text of an Office file as Markdown-ish plain text. Throws when the file
 * isn't a readable Office document. */
export function officeText(kind: OfficeKind, data: Buffer): string {
  const files = readZip(data);
  const read = (name: string) => files.get(name)?.().toString("utf8") ?? null;
  const text = kind === "docx" ? wordText(read) : kind === "xlsx" ? workbookText(read, [...files.keys()]) : slidesText(read, [...files.keys()]);
  return text.length > MAX_CHARS ? `${text.slice(0, MAX_CHARS)}\n\n[Cut off here: the file has more text than tethr reads.]\n` : text;
}

type ReadPart = (name: string) => string | null;

// Scanning (security audit H5, 2026-11-11): every element is found with indexOf, never a
// lazy `[\s\S]*?` regex. On an unclosed tag a lazy regex rescans the rest of the text
// from every opening, so a ~60 KB .docx dropped in 00 Inbox froze the server for hours.
// Here an opening with no closing ends the scan, so each part is read once.

interface Element {
  attrs: string;
  body: string;
}

/** Each `<tag …>…</tag>` (or `<tag …/>`) in order. Not nested: the first closing ends it. */
function* elements(xml: string, tag: string): Generator<Element> {
  const open = `<${tag}`;
  const close = `</${tag}>`;
  let i = 0;
  for (;;) {
    const s = xml.indexOf(open, i);
    if (s < 0) return;
    const next = xml.charCodeAt(s + open.length);
    // "<w:p" must not match "<w:pPr": the name ends at ">", "/" or whitespace.
    if (!(next === 62 || next === 47 || next === 32 || next === 9 || next === 10 || next === 13)) {
      i = s + open.length;
      continue;
    }
    const gt = xml.indexOf(">", s);
    if (gt < 0) return;
    if (xml.charCodeAt(gt - 1) === 47) {
      yield { attrs: xml.slice(s + open.length, gt - 1), body: "" };
      i = gt + 1;
      continue;
    }
    const c = xml.indexOf(close, gt + 1);
    if (c < 0) return;
    yield { attrs: xml.slice(s + open.length, gt), body: xml.slice(gt + 1, c) };
    i = c + close.length;
  }
}

/** The opening tags `<tag …>` (attributes only). */
function* openTags(xml: string, tag: string): Generator<string> {
  for (const e of elements(xml, tag)) yield e.attrs;
}

/** The text runs of a part: `<t>` elements joined. */
function runs(xml: string, tag: string): string {
  let out = "";
  for (const t of elements(xml, tag)) out += t.body;
  return out;
}

/** Each table as a Markdown table (one synthetic paragraph): the first row is
 * the header, cells are joined with " | " and their own pipes escaped. */
function flattenTables(xml: string): string {
  let out = "";
  let i = 0;
  for (;;) {
    const s = xml.indexOf("<w:tbl>", i);
    if (s < 0) break;
    const c = xml.indexOf("</w:tbl>", s);
    if (c < 0) break;
    const table = xml.slice(s + 7, c);
    const rows = [...elements(table, "w:tr")].map((row) => [...elements(row.body, "w:tc")].map((cell) => [...elements(cell.body, "w:t")].map((t) => t.body).join(" ").replace(/\|/g, "\\|").trim()));
    out += xml.slice(i, s);
    if (rows.length) {
      const line = (cells: string[]) => `| ${cells.join(" | ")} |`;
      const header = [line(rows[0]), line(rows[0].map(() => "---"))];
      out += `<w:p><w:r><w:t>${[...header, ...rows.slice(1).map(line)].join("\n")}</w:t></w:r></w:p>`;
    }
    i = c + 8;
  }
  return out + xml.slice(i);
}

/** A Word paragraph's text in order: runs, tabs and line breaks. */
function paragraphText(body: string): string {
  let text = "";
  let i = 0;
  for (;;) {
    const s = body.indexOf("<w:", i);
    if (s < 0) return text;
    if (body.startsWith("<w:tab/>", s)) {
      text += "\t";
      i = s + 8;
    } else if (body.startsWith("<w:br/>", s) || body.startsWith("<w:cr/>", s)) {
      text += "\n";
      i = s + 7;
    } else if (body.startsWith("<w:t>", s) || body.startsWith("<w:t ", s)) {
      const gt = body.indexOf(">", s);
      const c = gt < 0 ? -1 : body.indexOf("</w:t>", gt);
      if (c < 0) return text;
      text += body.slice(gt + 1, c);
      i = c + 6;
    } else {
      i = s + 3;
    }
  }
}

function wordText(read: ReadPart): string {
  const raw = read("word/document.xml");
  if (raw === null) throw new Error("this isn't a Word document");
  const xml = flattenTables(raw);
  const lines: string[] = [];
  for (const para of elements(xml, "w:p")) {
    const text = unescapeXml(paragraphText(para.body));
    const style = /<w:pStyle w:val="([^"]+)"/.exec(para.body)?.[1] ?? "";
    const level = style === "Title" ? 1 : Number(/^heading\s?(\d)$/i.exec(style)?.[1] ?? 0);
    lines.push(level && text.trim() ? `${"#".repeat(Math.min(6, level))} ${text.trim()}` : text);
  }
  return collapse(lines.join("\n"));
}

function workbookText(read: ReadPart, names: string[]): string {
  const workbook = read("xl/workbook.xml");
  if (workbook === null) throw new Error("this isn't an Excel workbook");
  const shared = sharedStrings(read("xl/sharedStrings.xml"));
  const rels = read("xl/_rels/workbook.xml.rels") ?? "";
  const targets = new Map([...openTags(rels, "Relationship")].map((a) => [attr(a, "Id"), attr(a, "Target")]));
  const sheets = [...openTags(workbook, "sheet")].map((a) => ({ name: unescapeXml(attr(a, "name")), rid: attr(a, "r:id") }));
  const blocks: string[] = [];
  let cells = 0;
  sheets.forEach((sheet, i) => {
    if (cells >= MAX_CELLS) return;
    const target = (targets.get(sheet.rid) ?? `worksheets/sheet${i + 1}.xml`).replace(/^\/?xl\//, "").replace(/^\//, "");
    const xml = read(`xl/${target}`) ?? (names.includes(`xl/worksheets/sheet${i + 1}.xml`) ? read(`xl/worksheets/sheet${i + 1}.xml`) : null);
    if (xml === null) return;
    const { rows, cut, used } = sheetRows(xml, shared, MAX_CELLS - cells);
    cells += used;
    blocks.push(`## Sheet: ${sheet.name}\n${rows.map(csvLine).join("\n")}${cut ? `\n[Only the first ${rows.length < MAX_SHEET_ROWS ? "part" : `${MAX_SHEET_ROWS} rows`}.]` : ""}`);
  });
  return blocks.join("\n\n") + "\n";
}

function sharedStrings(xml: string | null): string[] {
  if (!xml) return [];
  return [...elements(xml, "si")].map((si) => unescapeXml(runs(si.body, "t")));
}

function sheetRows(xml: string, shared: string[], cellBudget: number): { rows: string[][]; cut: boolean; used: number } {
  const rows: string[][] = [];
  let cut = false;
  let used = 0;
  for (const rowEl of elements(xml, "row")) {
    if (rows.length >= MAX_SHEET_ROWS || used >= cellBudget) {
      cut = true;
      break;
    }
    const row: string[] = [];
    for (const cell of elements(rowEl.body, "c")) {
      if (++used > cellBudget) break;
      const ref = attr(cell.attrs, "r");
      const col = ref ? columnIndex(ref) : row.length;
      // Excel's last column is XFD (16,384); a made-up "AAAAAAA" would build a huge row.
      if (col < 0 || col >= MAX_COLUMNS) continue;
      const type = attr(cell.attrs, "t");
      const v = firstElementBody(cell.body, "v");
      let value = "";
      if (type === "s" && v !== null) value = shared[Number(v)] ?? "";
      else if (type === "inlineStr") value = unescapeXml(runs(cell.body, "t"));
      else if (type === "b") value = v === "1" ? "TRUE" : "FALSE";
      else if (v !== null) value = unescapeXml(v);
      row[col] = value;
    }
    rows.push(Array.from(row, (c) => c ?? ""));
  }
  return { rows: rows.filter((r) => r.some((c) => c.trim() !== "")), cut, used };
}

function firstElementBody(xml: string, tag: string): string | null {
  for (const e of elements(xml, tag)) return e.body;
  return null;
}

function slidesText(read: ReadPart, names: string[]): string {
  const slides = names
    .map((n) => /^ppt\/slides\/slide(\d+)\.xml$/.exec(n))
    .filter((m): m is RegExpExecArray => m !== null)
    .sort((a, b) => Number(a[1]) - Number(b[1]));
  if (!slides.length) throw new Error("this isn't a PowerPoint deck");
  return (
    slides
      .map((m) => {
        const xml = read(m[0]) ?? "";
        const paras = [...elements(xml, "a:p")].map((p) => unescapeXml(runs(p.body, "a:t")).trim()).filter(Boolean);
        return `## Slide ${m[1]}\n${paras.join("\n")}`;
      })
      .join("\n\n") + "\n"
  );
}

function attr(tag: string, name: string): string {
  const m = new RegExp(`\\s${name.replace(":", "\\:")}="([^"]*)"`).exec(tag);
  return m ? m[1] : "";
}

/** "C7" → 2; -1 past Excel's last column. */
function columnIndex(ref: string): number {
  const letters = /^[A-Z]+/i.exec(ref)?.[0].toUpperCase() ?? "A";
  if (letters.length > 3) return -1;
  let n = 0;
  for (const ch of letters) n = n * 26 + (ch.charCodeAt(0) - 64);
  return n - 1;
}

function csvLine(row: string[]): string {
  return row.map((c) => (/[",\n]/.test(c) ? `"${c.replace(/"/g, '""')}"` : c)).join(",");
}

function collapse(text: string): string {
  return text.replace(/\n{3,}/g, "\n\n").trim() + "\n";
}
