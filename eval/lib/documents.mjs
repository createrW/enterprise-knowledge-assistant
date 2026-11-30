// 文档入库：上传并等待后台索引任务成功 → 用新版本替换旧版本 → 把语料的逻辑文档 id 解析成本次运行的真实 docId。
// docId 每次建库都会变，语料与问题集只写逻辑 id（如 rd-release），在这里统一解析。
import { readFile } from "node:fs/promises";
import path from "node:path";
import { InfraError, pollUntil } from "./http.mjs";

const TERMINAL = new Set(["succeeded", "failed", "cancelled"]);

function blobOf(bytes, entry) {
  return new Blob([bytes], { type: entry.kind === "pdf" ? "application/pdf" : "text/plain" });
}

async function waitForJob(client, token, slug, job, title, timeoutMs) {
  if (!job) return;
  const final = await pollUntil(
    `索引 ${title}`,
    async () => {
      const { jobs = [] } = await client.expectOk("GET", `/workspace/${slug}/index-jobs`, { bearer: token });
      const current = jobs.find((j) => j.id === job.id) ?? null;
      return { done: Boolean(current && TERMINAL.has(current.status)), value: current, state: current };
    },
    { timeoutMs }
  );
  if (final.status !== "succeeded") {
    throw new InfraError(`索引 ${title} 失败：任务 ${job.id} 状态 ${final.status}（${final.lastError ?? "无详情"}）`);
  }
}

async function uploadFile(client, token, slug, entry, bytes, replaces) {
  const form = new FormData();
  if (replaces) form.append("replaces", replaces);
  form.append("file", blobOf(bytes, entry), entry.title);
  const route = replaces ? `/workspace/${slug}/replace-document` : `/workspace/${slug}/upload-and-embed`;
  const data = await client.expectOk("POST", route, { bearer: token, form });
  if (!replaces && !data?.success) throw new InfraError(`上传 ${entry.title} 失败：${JSON.stringify(data)}`);
  return data;
}

function titleOf(doc) {
  try {
    return JSON.parse(doc.metadata || "{}").title ?? null;
  } catch {
    throw new InfraError(`文档 ${doc.docId} 的 metadata 不是合法 JSON`);
  }
}

async function activeDocIds(client, token, slug) {
  const { workspace } = await client.expectOk("GET", `/workspace/${slug}`, { bearer: token });
  const byTitle = new Map();
  for (const doc of workspace?.documents ?? []) byTitle.set(titleOf(doc), doc.docId);
  return byTitle;
}

/**
 * 按 manifest 把每个部门的文档入库。返回 docIndex：
 * { [逻辑 id]: { docId, department, title, active } }，被替换的旧版本 active=false（旧版本是否泄露按其暗号判定）。
 */
export async function ingestCorpus(client, adminToken, stack, manifest, datasetDir, timeoutMs) {
  const docIndex = {};
  const locations = {};
  const read = (entry) => readFile(path.join(datasetDir, "docs", entry.file));
  for (const phase of ["initial", "replace"]) {
    for (const entry of manifest.documents.filter((d) => d.upload === phase)) {
      const { slug } = stack.departments[entry.department];
      const replaces = phase === "replace" ? locations[entry.replaces] : null;
      if (phase === "replace" && !replaces) throw new InfraError(`${entry.id} 要替换的 ${entry.replaces} 没有入库记录`);
      const result = await uploadFile(client, adminToken, slug, entry, await read(entry), replaces);
      await waitForJob(client, adminToken, slug, result.job, entry.title, timeoutMs);
      locations[entry.id] = result.document?.location ?? null;
      const docIds = await activeDocIds(client, adminToken, slug);
      if (!docIds.has(entry.title)) throw new InfraError(`入库后工作区 ${slug} 中找不到 ${entry.title}`);
      if (phase === "replace") docIndex[entry.replaces].active = false;
      docIndex[entry.id] = { docId: docIds.get(entry.title), department: entry.department, title: entry.title, active: true };
    }
  }
  return docIndex;
}
