/* eslint-env jest */
// PDF parsing records where every page starts in the joined document text, and an
// uploaded PDF keeps its original file.
const fs = require("fs");
const os = require("os");
const path = require("path");

const STORAGE_DIR = fs.mkdtempSync(path.join(os.tmpdir(), "collector-pdf-"));
process.env.STORAGE_DIR = STORAGE_DIR;

const mockWritten = [];
jest.mock("../../utils/files", () => {
  const actual = jest.requireActual("../../utils/files");
  return {
    ...actual,
    trashFile: jest.fn(),
    writeToServerDocuments: jest.fn(({ data }) => {
      mockWritten.push(data);
      return { ...data, location: `custom-documents/${data.id}.json` };
    }),
  };
});
jest.mock("../../utils/tokenizer", () => ({
  tokenizeString: (text) => text.length,
}));

const asPdf = require("../../processSingleFile/convert/asPDF");
const PDFLoader = require("../../processSingleFile/convert/asPDF/PDFLoader");

// PDFLoader loads pdf.js with a dynamic import(), which jest only supports behind
// --experimental-vm-modules; the same pdf.js build is required directly instead.
jest.spyOn(PDFLoader.prototype, "getPdfJS").mockImplementation(async () => {
  const pdfjs = require("pdf-parse/lib/pdf.js/v1.10.100/build/pdf.js");
  return { getDocument: pdfjs.getDocument, version: pdfjs.version };
});

/**
 * A minimal PDF with one text line per entry of each page (Helvetica, ASCII).
 * @param {string[][]} pages
 * @returns {Buffer}
 */
function makePdf(pages) {
  const objects = [];
  objects[1] = "<< /Type /Catalog /Pages 2 0 R >>";
  const kids = pages.map((_, i) => `${4 + i * 2} 0 R`).join(" ");
  objects[2] = `<< /Type /Pages /Kids [${kids}] /Count ${pages.length} >>`;
  objects[3] = "<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>";
  pages.forEach((lines, i) => {
    const pageObject = 4 + i * 2;
    const stream = lines
      .map((line, j) => `BT /F1 12 Tf 72 ${720 - j * 20} Td (${line}) Tj ET`)
      .join("\n");
    objects[pageObject] =
      "<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] " +
      `/Resources << /Font << /F1 3 0 R >> >> /Contents ${pageObject + 1} 0 R >>`;
    objects[pageObject + 1] =
      `<< /Length ${Buffer.byteLength(stream)} >>\nstream\n${stream}\nendstream`;
  });
  let pdf = "%PDF-1.4\n";
  const offsets = [];
  for (let n = 1; n < objects.length; n++) {
    offsets[n] = Buffer.byteLength(pdf);
    pdf += `${n} 0 obj\n${objects[n]}\nendobj\n`;
  }
  const xref = Buffer.byteLength(pdf);
  pdf += `xref\n0 ${objects.length}\n0000000000 65535 f \n`;
  for (let n = 1; n < objects.length; n++)
    pdf += `${String(offsets[n]).padStart(10, "0")} 00000 n \n`;
  pdf += `trailer\n<< /Size ${objects.length} /Root 1 0 R >>\nstartxref\n${xref}\n%%EOF\n`;
  return Buffer.from(pdf, "latin1");
}

const PAGES = [
  ["Chapter one: on-call scope", "Marker PAGE-ONE-1111 starts here."],
  [], // a page without text must not shift the page numbers that follow
  ["Chapter three: escalation", "Marker PAGE-THREE-3333 closes the book."],
];

function writeUpload(name) {
  const hotdir = fs.mkdtempSync(path.join(STORAGE_DIR, "hotdir-"));
  const filePath = path.join(hotdir, name);
  fs.writeFileSync(filePath, makePdf(PAGES));
  return filePath;
}

afterAll(() => fs.rmSync(STORAGE_DIR, { recursive: true, force: true }));
beforeEach(() => (mockWritten.length = 0));

describe("asPdf page offsets", () => {
  it("records where each page starts in the document text, using real page numbers", async () => {
    const fullFilePath = writeUpload("handbook.pdf");
    const result = await asPdf({ fullFilePath, filename: "handbook.pdf" });

    expect(result.success).toBe(true);
    const [data] = mockWritten;
    expect(data.pageOffsets.map((entry) => entry.page)).toEqual([1, 3]);
    const [first, third] = data.pageOffsets;
    expect(first.start).toBe(0);
    expect(data.pageContent.slice(first.start)).toMatch(
      /^Chapter one: on-call scope/
    );
    expect(data.pageContent.slice(third.start)).toMatch(
      /^Chapter three: escalation/
    );
    // Every marker lies on the page whose range contains it.
    const markerOffset = data.pageContent.indexOf("PAGE-THREE-3333");
    expect(markerOffset).toBeGreaterThanOrEqual(third.start);
    expect(data.pageContent.indexOf("PAGE-ONE-1111")).toBeLessThan(third.start);
  });

  it("keeps the original upload and never records the server path", async () => {
    const fullFilePath = writeUpload("handbook.pdf");
    await asPdf({ fullFilePath, filename: "handbook.pdf" });

    const [data] = mockWritten;
    expect(data.url).toBe("file://handbook.pdf");
    expect(data.originalPath).toBe(`originals/${data.id}.pdf`);
    const kept = path.join(STORAGE_DIR, data.originalPath);
    expect(fs.readFileSync(kept)).toEqual(fs.readFileSync(fullFilePath));
  });

  it("does not keep originals or page maps for chat attachments (parse only)", async () => {
    const fullFilePath = writeUpload("attachment.pdf");
    await asPdf({
      fullFilePath,
      filename: "attachment.pdf",
      options: { parseOnly: true },
    });

    const [data] = mockWritten;
    expect(data.originalPath).toBeUndefined();
    expect(data.pageOffsets).toBeUndefined();
    expect(
      fs.existsSync(path.join(STORAGE_DIR, "originals", `${data.id}.pdf`))
    ).toBe(false);
  });
});
