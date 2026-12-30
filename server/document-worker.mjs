// Read only text layers. Never run macros, follow relationships or unpack files to disk.
import { parentPort, workerData } from "node:worker_threads";
import fs from "node:fs/promises";

const { filePath, format, limit } = workerData;
let text = "";
let truncated = false;
function append(value) {
  const room = limit - text.length;
  text += value.slice(0, room);
  if (value.length > room) truncated = true;
}

async function pdfText() {
  const { getDocumentProxy } = await import("unpdf");
  const pdf = await getDocumentProxy(await fs.readFile(filePath), {
    isEvalSupported: false, useWorkerFetch: false, disableFontFace: true, verbosity: 0,
  });
  try {
    for (let n = 1; n <= pdf.numPages; n++) {
      if (n > 150 || truncated) { truncated = true; break; }
      const page = await pdf.getPage(n);
      const { items } = await page.getTextContent();
      for (const item of items) {
        if (typeof item.str === "string") append(item.str + (item.hasEOL ? "\n" : " "));
        if (truncated) break;
      }
      append("\n");
      page.cleanup();
    }
  } finally { await pdf.loadingTask.destroy(); }
}

async function officeText() {
  const { default: yauzl } = await import("yauzl");
  const { DOMParser } = await import("linkedom");
  const wanted = {
    docx: /^word\/document\.xml$/,
    pptx: /^ppt\/slides\/slide\d+\.xml$/,
    xlsx: /^xl\/(?:sharedStrings|worksheets\/sheet\d+)\.xml$/,
  }[format];
  const zip = await yauzl.openPromise(filePath);
  const parts = new Map();
  let total = 0;
  try {
    if (zip.entryCount > 4096) throw Error("Too many entries");
    for await (const entry of zip.eachEntry()) {
      if (!wanted.test(entry.fileName)) continue;
      total += entry.uncompressedSize;
      if (total > 12 * 1024 ** 2 || parts.size >= 300) throw Error("Document too large");
      const stream = await zip.openReadStreamPromise(entry);
      const chunks = [];
      for await (const chunk of stream) chunks.push(chunk);
      const xml = Buffer.concat(chunks).toString("utf8");
      if (/<!DOCTYPE|<!ENTITY/i.test(xml)) throw Error("Unsupported XML");
      parts.set(entry.fileName, xml);
    }
  } finally { zip.close(); }
  const elements = (node, tag) => Array.from(node.getElementsByTagName(tag));
  const strings = (node, tag) => elements(node, tag).map(t => t.textContent).join("");
  let shared = [];
  for (const name of [...parts.keys()].sort((a,b) => a.localeCompare(b, "en", { numeric: true }))) {
    if (truncated) break;
    const doc = new DOMParser().parseFromString(parts.get(name), "text/xml");
    if (name === "xl/sharedStrings.xml") {
      shared = elements(doc, "si").map(si => strings(si, "t"));
    } else if (format === "xlsx") {
      for (const row of elements(doc, "row")) {
        for (const cell of elements(row, "c")) {
          const type = cell.getAttribute("t");
          const value = strings(cell, type === "inlineStr" ? "t" : "v");
          const content = type === "s" ? shared[Number(value)] : value;
          if (content) append((cell.getAttribute("r") || "") + " " + content + "\t");
          if (truncated) break;
        }
        append("\n");
        if (truncated) break;
      }
    } else {
      const prefix = format === "docx" ? "w:" : "a:";
      for (const p of elements(doc, prefix + "p")) {
        append(strings(p, prefix + "t") + "\n");
        if (truncated) break;
      }
    }
    append("\n");
  }
}

try {
  if (format === "pdf") await pdfText();
  else await officeText();
  parentPort.postMessage({ text: text.trim(), truncated });
} catch {
  parentPort.postMessage(null);
}
