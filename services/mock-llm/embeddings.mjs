// 确定性嵌入：哈希词袋（中文按字二元组 + 单字，拉丁文字按单词），映射到固定维度后做 L2 归一化。
// 目的不是语义质量，而是让"共享词语的文本更相似"且结果可重复，便于测试断言检索命中了哪些 chunk。

const CJK = /[㐀-鿿豈-﫿]/;

/** 把文本切成 token：拉丁单词（>=2 字符）、中文单字与相邻二元组。 */
export function tokenize(text = "") {
  const tokens = [];
  const lower = String(text).toLowerCase();
  for (const word of lower.match(/[a-z0-9]{2,}/g) || []) tokens.push(word);
  let prevCjk = null;
  for (const ch of lower) {
    if (CJK.test(ch)) {
      tokens.push(ch);
      if (prevCjk) tokens.push(prevCjk + ch);
      prevCjk = ch;
    } else {
      prevCjk = null;
    }
  }
  return tokens;
}

/** FNV-1a 32 位哈希。 */
function fnv1a(str) {
  let h = 0x811c9dc5;
  for (let i = 0; i < str.length; i++) {
    h ^= str.charCodeAt(i);
    h = Math.imul(h, 0x01000193) >>> 0;
  }
  return h >>> 0;
}

/** 生成固定维度、L2 归一化的向量；空文本返回一个固定的单位向量，避免出现 NaN。 */
export function embedText(text, dim = 384) {
  const vec = new Array(dim).fill(0);
  for (const token of tokenize(text)) {
    const h = fnv1a(token);
    const sign = fnv1a("s:" + token) & 1 ? 1 : -1;
    vec[h % dim] += sign;
  }
  const norm = Math.sqrt(vec.reduce((acc, v) => acc + v * v, 0));
  if (norm === 0) {
    vec[0] = 1;
    return vec;
  }
  return vec.map((v) => v / norm);
}

/** 余弦相似度（向量已归一化时等于点积），供测试使用。 */
export function cosine(a, b) {
  let dot = 0;
  for (let i = 0; i < a.length; i++) dot += a[i] * b[i];
  return dot;
}

/** OpenAI 的 base64 编码格式：float32 小端序字节的 base64。 */
export function toBase64(vec) {
  return Buffer.from(new Float32Array(vec).buffer).toString("base64");
}
