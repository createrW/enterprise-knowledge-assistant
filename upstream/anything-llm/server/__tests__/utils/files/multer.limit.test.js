/* eslint-env jest */
// indexing-6：文档上传有大小上限（DOCUMENT_UPLOAD_MAX_MB），超过时返回 413，不留下文件。
const fs = require("fs");
const os = require("os");
const path = require("path");

const ROOT = fs.mkdtempSync(path.join(os.tmpdir(), "upload-limit-"));
const STORAGE_DIR = path.join(ROOT, "server", "storage");
fs.mkdirSync(STORAGE_DIR, { recursive: true });
const HOTDIR = path.join(ROOT, "collector", "hotdir");
fs.mkdirSync(HOTDIR, { recursive: true });
process.env.STORAGE_DIR = STORAGE_DIR;
const savedNodeEnv = process.env.NODE_ENV;
process.env.NODE_ENV = "production";

const express = require("express");
const {
  handleFileUpload,
  handleAPIFileUpload,
  documentUploadMaxBytes,
} = require("../../../utils/files/multer");

afterAll(() => {
  process.env.NODE_ENV = savedNodeEnv;
  delete process.env.DOCUMENT_UPLOAD_MAX_MB;
  fs.rmSync(ROOT, { recursive: true, force: true });
});

async function upload(handler, bytes) {
  const app = express();
  app.post("/upload", handler, (request, response) =>
    response.status(200).json({ stored: request.file.filename })
  );
  const server = await new Promise((resolve) => {
    const s = app.listen(0, "127.0.0.1", () => resolve(s));
  });
  try {
    const form = new FormData();
    form.append("file", new Blob([Buffer.alloc(bytes, 97)]), "doc.txt");
    const res = await fetch(
      `http://127.0.0.1:${server.address().port}/upload`,
      {
        method: "POST",
        body: form,
      }
    );
    return { status: res.status, body: await res.json() };
  } finally {
    await new Promise((resolve) => server.close(resolve));
  }
}

describe("document upload size limit", () => {
  it("defaults to 100 MB", () => {
    delete process.env.DOCUMENT_UPLOAD_MAX_MB;
    expect(documentUploadMaxBytes()).toBe(100 * 1024 * 1024);
  });

  it.each([
    ["GUI uploads", handleFileUpload],
    ["API uploads", handleAPIFileUpload],
  ])(
    "%s over the limit get 413 and leave no file behind",
    async (_label, handler) => {
      process.env.DOCUMENT_UPLOAD_MAX_MB = "0.01"; // 约 10 KB
      const before = fs.readdirSync(HOTDIR);
      const res = await upload(handler, 20 * 1024);
      expect(res.status).toBe(413);
      expect(res.body.error).toMatch(/upload limit/);
      expect(fs.readdirSync(HOTDIR)).toEqual(before);
    }
  );

  it("uploads under the limit still go through", async () => {
    process.env.DOCUMENT_UPLOAD_MAX_MB = "0.01";
    const res = await upload(handleAPIFileUpload, 1024);
    expect(res.status).toBe(200);
    expect(fs.existsSync(path.join(HOTDIR, res.body.stored))).toBe(true);
  });
});
