/* eslint-env jest */
// Citations of documents that are no longer active come back as tombstones on
// every read, and are rewritten permanently once the document is purged.
jest.mock("jsonwebtoken", () => ({}));
jest.mock("../../../../utils/prisma", () => ({
  workspace_documents: { findMany: jest.fn() },
  workspaces: { findUnique: jest.fn() },
  workspace_chats: { findMany: jest.fn(), update: jest.fn() },
}));

const prisma = require("../../../../utils/prisma");
const {
  tombstone,
  presentSource,
  resolveSources,
  withTombstonedSources,
  tombstoneStoredSources,
  activeDocIdsForNamespace,
} = require("../../../../utils/helpers/chat/sources");

const liveSource = {
  id: "c1",
  docId: "live",
  title: "handbook.pdf",
  text: "LIVE TEXT",
  score: 0.9,
};
const goneSource = {
  id: "c2",
  docId: "gone",
  title: "old-spec.txt",
  text: "SECRET OF A REMOVED DOC",
  score: 0.8,
};
const legacySource = {
  id: "c3",
  title: "legacy.txt",
  text: "no docId",
  score: 0.7,
};

function chat(id, workspaceId, sources) {
  return {
    id,
    workspaceId,
    prompt: "q",
    response: JSON.stringify({ text: "answer", sources }),
  };
}

beforeEach(() => {
  jest.clearAllMocks();
  prisma.workspace_documents.findMany.mockResolvedValue([
    { workspaceId: 1, docId: "live" },
    { workspaceId: 2, docId: "gone" }, // active elsewhere, not in workspace 1
  ]);
});

describe("resolveSources", () => {
  it("replaces citations of inactive documents with tombstones without text", () => {
    const resolved = resolveSources(
      [liveSource, goneSource],
      new Set(["live"])
    );
    expect(resolved[0]).toEqual(liveSource);
    expect(resolved[1]).toEqual({
      docId: "gone",
      title: "old-spec.txt",
      deleted: true,
    });
  });

  it("keeps citations it cannot attribute and normalizes stored tombstones", () => {
    const stored = { docId: "x", title: "t", deleted: true, text: "leftover" };
    const resolved = resolveSources([legacySource, stored], new Set());
    expect(resolved[0]).toEqual(legacySource);
    expect(resolved[1]).toEqual(tombstone(stored));
  });
});

describe("presentSource", () => {
  it("keeps the citation and its location but drops storage details and server paths", () => {
    const shown = presentSource({
      ...liveSource,
      page: 2,
      chunkStart: 10,
      chunkEnd: 90,
      url: "file:///app/collector/hotdir/1732-handbook.pdf",
      pageOffsets: [{ page: 1, start: 0 }],
      originalPath: "originals/abc.pdf",
    });
    expect(shown).toEqual({
      ...liveSource,
      page: 2,
      chunkStart: 10,
      chunkEnd: 90,
      url: "file://1732-handbook.pdf",
    });
  });

  it("shortens Windows paths too and leaves other urls alone", () => {
    expect(presentSource({ url: "file://C:\\Users\\me\\plan.txt" }).url).toBe(
      "file://plan.txt"
    );
    expect(presentSource({ url: "file://plan.txt" }).url).toBe(
      "file://plan.txt"
    );
    expect(presentSource({ url: "https://example.com/a/b" }).url).toBe(
      "https://example.com/a/b"
    );
    expect(presentSource({ title: "no url" })).toEqual({ title: "no url" });
    expect(presentSource(null)).toBeNull();
  });

  it("is applied to every citation resolveSources keeps", () => {
    const [kept] = resolveSources(
      [{ ...liveSource, url: "file:///srv/a/handbook.pdf", originalPath: "x" }],
      new Set(["live"])
    );
    expect(kept.url).toBe("file://handbook.pdf");
    expect(kept).not.toHaveProperty("originalPath");
  });
});

describe("withTombstonedSources", () => {
  it("resolves each chat against its own workspace's active documents", async () => {
    const [ws1, ws2] = await withTombstonedSources([
      chat(1, 1, [liveSource, goneSource]),
      chat(2, 2, [goneSource]),
    ]);

    const sources1 = JSON.parse(ws1.response).sources;
    expect(sources1[0].text).toBe("LIVE TEXT");
    expect(sources1[1]).toEqual({
      docId: "gone",
      title: "old-spec.txt",
      deleted: true,
    });
    expect(ws1.response).not.toContain("SECRET OF A REMOVED DOC");

    expect(JSON.parse(ws2.response).sources[0].text).toBe(
      "SECRET OF A REMOVED DOC"
    );
    expect(prisma.workspace_documents.findMany).toHaveBeenCalledTimes(1);
  });

  it("removes server paths stored in older citations, even without a docId", async () => {
    const stored = {
      ...legacySource,
      url: "file:///app/collector/hotdir/legacy.txt",
    };
    const [result] = await withTombstonedSources([chat(4, 1, [stored])]);

    expect(result.response).not.toContain("/app/collector");
    expect(JSON.parse(result.response).sources[0]).toEqual({
      ...legacySource,
      url: "file://legacy.txt",
    });
  });

  it("does not query or copy chats without citations", async () => {
    const plain = {
      id: 3,
      workspaceId: 1,
      response: JSON.stringify({ text: "hi" }),
    };
    const [result] = await withTombstonedSources([plain]);
    expect(result).toBe(plain);
    expect(prisma.workspace_documents.findMany).not.toHaveBeenCalled();
  });
});

describe("tombstoneStoredSources", () => {
  it("rewrites stored citations of a purged document and leaves others intact", async () => {
    prisma.workspace_chats.findMany.mockResolvedValue([
      {
        id: 10,
        response: JSON.stringify({
          text: "a",
          sources: [liveSource, goneSource],
        }),
      },
      {
        id: 11,
        response: JSON.stringify({
          text: "b",
          sources: [{ ...goneSource, deleted: true, text: undefined }],
        }),
      },
    ]);

    expect(await tombstoneStoredSources(1, "gone")).toBe(1);
    expect(prisma.workspace_chats.findMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { workspaceId: 1, response: { contains: "gone" } },
      })
    );
    const [{ where, data }] = prisma.workspace_chats.update.mock.calls[0];
    expect(where).toEqual({ id: 10 });
    const sources = JSON.parse(data.response).sources;
    expect(sources[0]).toEqual(liveSource);
    expect(sources[1]).toEqual({
      docId: "gone",
      title: "old-spec.txt",
      deleted: true,
    });
  });
});

describe("activeDocIdsForNamespace", () => {
  it("returns the docIds of the workspace that owns the namespace", async () => {
    prisma.workspaces.findUnique.mockResolvedValue({
      documents: [{ docId: "a" }, { docId: "b" }],
    });
    expect(await activeDocIdsForNamespace("rd")).toEqual(new Set(["a", "b"]));
    expect(prisma.workspaces.findUnique).toHaveBeenCalledWith(
      expect.objectContaining({ where: { slug: "rd" } })
    );
  });

  it("returns an empty set for unknown namespaces", async () => {
    prisma.workspaces.findUnique.mockResolvedValue(null);
    expect(await activeDocIdsForNamespace("nope")).toEqual(new Set());
  });
});
