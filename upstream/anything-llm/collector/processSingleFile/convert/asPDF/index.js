const { v4 } = require("uuid");
const {
  createdDate,
  trashFile,
  writeToServerDocuments,
  retainOriginal,
} = require("../../../utils/files");
const { tokenizeString } = require("../../../utils/tokenizer");
const { default: slugify } = require("slugify");
const PDFLoader = require("./PDFLoader");
const OCRLoader = require("../../../utils/OCRLoader");

const PAGE_SEPARATOR = "\n\n";

/**
 * Best-effort author from a PDF's Info dictionary. Author names the person who
 * wrote the document, so it is preferred; Creator names the application that
 * produced the PDF and is used only when Author is missing.
 * @param {Object|undefined} info - the Info dictionary from pdf.js getMetadata()
 * @returns {string|null}
 */
function pdfAuthor(info) {
  return info?.Author || info?.Creator || null;
}

async function asPdf({
  fullFilePath = "",
  filename = "",
  options = {},
  metadata = {},
}) {
  const pdfLoader = new PDFLoader(fullFilePath, {
    splitPages: true,
  });

  console.log(`-- Working ${filename} --`);
  const pageContent = [];
  // Where each page starts in the joined text, so chunks can be mapped to pages.
  const pageOffsets = [];
  let offset = 0;
  let docs = await pdfLoader.load();

  // A scan can carry a text layer with no text in it, which gives empty pages.
  if (!docs.some((doc) => doc.pageContent?.length)) {
    console.log(
      `[asPDF] No text content found for ${filename}. Will attempt OCR parse.`
    );
    docs = await new OCRLoader({
      targetLanguages: options?.ocr?.langList,
    }).ocrPDF(fullFilePath);
  }

  for (const doc of docs) {
    console.log(
      `-- Parsing content from pg ${
        doc.metadata?.loc?.pageNumber || "unknown"
      } --`
    );
    if (!doc.pageContent || !doc.pageContent.length) continue;
    pageOffsets.push({
      page: doc.metadata?.loc?.pageNumber || pageOffsets.length + 1,
      start: offset,
    });
    pageContent.push(doc.pageContent);
    offset += doc.pageContent.length + PAGE_SEPARATOR.length;
  }

  if (!pageContent.length) {
    console.error(`[asPDF] Resulting text content was empty for ${filename}.`);
    if (!options.absolutePath) trashFile(fullFilePath);
    return {
      success: false,
      reason: `No text content found in ${filename}.`,
      documents: [],
    };
  }

  const content = pageContent.join(PAGE_SEPARATOR);
  const id = v4();
  // Library documents (not chat attachments) keep a page map, and uploads also
  // keep their original file.
  const isLibraryDocument = !options.parseOnly;
  const originalPath =
    isLibraryDocument && !options.absolutePath
      ? retainOriginal(fullFilePath, id)
      : null;
  const data = {
    id,
    // The upload is removed after parsing; never record the server path.
    url: "file://" + filename,
    title: metadata.title || filename,
    docAuthor:
      metadata.docAuthor ||
      pdfAuthor(docs[0]?.metadata?.pdf?.info) ||
      "no author found",
    description:
      metadata.description ||
      docs[0]?.metadata?.pdf?.info?.Title ||
      "No description found.",
    docSource: metadata.docSource || "pdf file uploaded by the user.",
    chunkSource: metadata.chunkSource || "",
    published: createdDate(fullFilePath),
    wordCount: content.split(" ").length,
    pageContent: content,
    token_count_estimate: tokenizeString(content),
    ...(isLibraryDocument ? { pageOffsets } : {}),
    ...(originalPath ? { originalPath } : {}),
  };

  const document = writeToServerDocuments({
    data,
    filename: `${slugify(filename)}-${data.id}`,
    options: { parseOnly: options.parseOnly },
  });
  if (!options.absolutePath) trashFile(fullFilePath);
  console.log(`[SUCCESS]: ${filename} converted & ready for embedding.\n`);
  return { success: true, reason: null, documents: [document] };
}

module.exports = asPdf;
