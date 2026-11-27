/* eslint-env jest */
// chunk 知道自己在文档文本中的位置（不计 chunk 头部），
// 对 PDF 还知道从哪一页开始。
const { TextSplitter } = require("../../../utils/TextSplitter");

const paragraph = (marker) =>
  `${marker} ` +
  "The on-call engineer acknowledges every page within five minutes. ".repeat(
    4
  );

describe("TextSplitter.splitTextWithOffsets", () => {
  it("returns offsets that slice exactly the chunk text out of the document", async () => {
    const text = ["TXT-1", "TXT-2", "TXT-3", "TXT-4"]
      .map(paragraph)
      .join("\n\n");
    const splitter = new TextSplitter({ chunkSize: 200, chunkOverlap: 40 });

    const chunks = await splitter.splitTextWithOffsets(text);

    expect(chunks.length).toBeGreaterThan(3);
    for (const chunk of chunks) {
      expect(text.slice(chunk.start, chunk.end)).toBe(chunk.text);
    }
    // 与普通切分得到的 chunk 相同，按文档顺序排列。
    expect(chunks.map((chunk) => chunk.text)).toEqual(
      await splitter.splitText(text)
    );
    const starts = chunks.map((chunk) => chunk.start);
    expect([...starts].sort((a, b) => a - b)).toEqual(starts);
  });

  it("does not count the chunk header (metadata and embedder prefix) in offsets", async () => {
    const text = ["HDR-1", "HDR-2", "HDR-3"].map(paragraph).join("\n\n");
    const splitter = new TextSplitter({
      chunkSize: 200,
      chunkOverlap: 20,
      chunkHeaderMeta: { sourceDocument: "handbook.pdf", published: "today" },
      chunkPrefix: "search_document: ",
    });
    const header = splitter.stringifyHeader();
    expect(header).toMatch(/^search_document: <document_metadata>/);

    const chunks = await splitter.splitTextWithOffsets(text);

    expect(chunks.map((chunk) => chunk.text)).toEqual(
      await splitter.splitText(text)
    );
    for (const chunk of chunks) {
      expect(chunk.text.startsWith(header)).toBe(true);
      expect(text.slice(chunk.start, chunk.end)).toBe(
        chunk.text.slice(header.length)
      );
    }
    expect(chunks[0].start).toBe(0);
  });

  it("locates repeated passages at their own occurrence, not the first one", async () => {
    const repeated = "Escalate to the duty manager. ".repeat(3).trim();
    const text = [repeated, "Unrelated middle section.", repeated].join("\n\n");
    const splitter = new TextSplitter({ chunkSize: 100, chunkOverlap: 0 });

    const chunks = await splitter.splitTextWithOffsets(text);

    const occurrences = chunks.filter((chunk) => chunk.text === repeated);
    expect(occurrences.map((chunk) => chunk.start)).toEqual([
      0,
      text.lastIndexOf(repeated),
    ]);
  });
});

describe("page of a chunk", () => {
  // 三页按收集器的方式拼接（页与页之间用 "\n\n"）。第 2 页
  // 和第 3 页较短，所以切分器会把它们跨页合并成 chunk。
  const pages = [
    paragraph("P1-A") + paragraph("P1-B"),
    "P2: escalate after two missed pages.",
    "P3: the duty manager closes the incident.",
  ];
  const pageOffsets = [];
  let offset = 0;
  pages.forEach((page, i) => {
    pageOffsets.push({ page: i + 1, start: offset });
    offset += page.length + 2;
  });
  const text = pages.join("\n\n");

  it("assigns every chunk the page its start lies on, a chunk crossing pages its first page", async () => {
    const splitter = new TextSplitter({ chunkSize: 300, chunkOverlap: 0 });
    const chunks = await splitter.splitTextWithOffsets(text);
    const pageOfOffset = (at) =>
      [...pageOffsets].reverse().find((entry) => entry.start <= at).page;

    for (const chunk of chunks) {
      const location = TextSplitter.chunkLocation(chunk, pageOffsets);
      expect(location).toEqual({
        chunkStart: chunk.start,
        chunkEnd: chunk.end,
        page: pageOfOffset(chunk.start),
      });
    }
    const crossing = chunks.find(
      (chunk) => pageOfOffset(chunk.start) !== pageOfOffset(chunk.end - 1)
    );
    expect(crossing).toBeDefined();
    expect(TextSplitter.chunkLocation(crossing, pageOffsets).page).toBe(
      pageOfOffset(crossing.start)
    );
  });

  it("pageAt uses the last page starting at or before the offset", () => {
    const offsets = [
      { page: 1, start: 0 },
      { page: 3, start: 100 }, // 第 2 页没有文本
    ];
    expect(TextSplitter.pageAt(offsets, 0)).toBe(1);
    expect(TextSplitter.pageAt(offsets, 99)).toBe(1);
    expect(TextSplitter.pageAt(offsets, 100)).toBe(3);
    expect(TextSplitter.pageAt(offsets, 5000)).toBe(3);
    expect(TextSplitter.pageAt([{ page: 2, start: 10 }], 5)).toBeNull();
    expect(TextSplitter.pageAt(null, 5)).toBeNull();
    expect(TextSplitter.pageAt(offsets, null)).toBeNull();
  });

  it("leaves out what is unknown: no page without a page map, nothing for unlocated chunks", () => {
    expect(TextSplitter.chunkLocation({ start: 4, end: 9 }, null)).toEqual({
      chunkStart: 4,
      chunkEnd: 9,
    });
    expect(
      TextSplitter.chunkLocation({ start: null, end: null }, pageOffsets)
    ).toEqual({});
  });
});
