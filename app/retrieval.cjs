/* ============================================================
 * 资料库检索层（本地、零依赖）
 *
 * 设计取舍（重要，改动前先读）：
 *
 *   1. 不引入任何第三方依赖。BM25 是公开算法（Robertson & Spärck Jones，
 *      1970s），无专利与许可证问题；分词与切块自行实现。引入向量模型会
 *      同时带来「许可证核查」与「数据出境」两个新问题，本版刻意不做。
 *
 *   2. 全部计算在本机内存中完成，索引不落盘。用户资料不会因为「建索引」
 *      而在磁盘上多出一份副本，撤销授权后立即消失。
 *
 *   3. 本层是「词法检索」而非「语义向量检索」。它能做到的是：按相关性只把
 *      命中的片段送进上下文，省 token、可覆盖大文件夹。真正的语义（同义改写）
 *      需要向量模型，属于后续可选升级，且必须先解决模型来源与合规。
 *
 *   4. 中文分词策略：汉字单字 + 相邻双字（bigram）。中文没有空格，单字噪声大，
 *      bigram 是性价比最高的近似切分；英文/数字按连续串切。
 * ============================================================ */

'use strict'

const fs = require('node:fs')
const path = require('node:path')

/* ---------------- 分词 ---------------- */

function isDigitCode(c) {
  return c >= 48 && c <= 57
}
function isLetterCode(c) {
  return (c >= 97 && c <= 122) || (c >= 65 && c <= 90)
}
/** 中日韩统一表意文字（含扩展 A 与兼容区） */
function isIdeograph(c) {
  return (
    (c >= 0x3400 && c <= 0x4dbf) ||
    (c >= 0x4e00 && c <= 0x9fff) ||
    (c >= 0xf900 && c <= 0xfaff)
  )
}

/**
 * 把文本切成检索用词元。
 * 刻意不使用正则转义（本环境曾出现反斜杠被工具层破坏的问题），
 * 改用码点判断，行为可预期。
 */
function tokenize(text) {
  const s = String(text == null ? '' : text)
  const out = []
  let i = 0

  while (i < s.length) {
    const cp = s.codePointAt(i)

    // 英文 / 数字 / 下划线 / 连字符 / 点 视为一个词
    if (isDigitCode(cp) || isLetterCode(cp)) {
      let j = i
      let buf = ''
      while (j < s.length) {
        const c = s.codePointAt(j)
        const keep =
          isDigitCode(c) || isLetterCode(c) || c === 95 || c === 45 || c === 46
        if (!keep) break
        buf += String.fromCodePoint(c).toLowerCase()
        j += c > 0xffff ? 2 : 1
      }
      if (buf.length >= 2) out.push(buf)
      i = j
      continue
    }

    // 连续汉字段 → 单字 + 双字
    if (isIdeograph(cp)) {
      let j = i
      const run = []
      while (j < s.length) {
        const c = s.codePointAt(j)
        if (!isIdeograph(c)) break
        run.push(String.fromCodePoint(c))
        j += c > 0xffff ? 2 : 1
      }
      for (let k = 0; k < run.length; k++) {
        out.push(run[k])
        if (k + 1 < run.length) out.push(run[k] + run[k + 1])
      }
      i = j
      continue
    }

    i += cp > 0xffff ? 2 : 1
  }

  return out
}

/* ---------------- 切块 ---------------- */

const CHUNK_TARGET = 600 // 目标片段长度（字符）
const CHUNK_OVERLAP = 120 // 相邻片段重叠，避免答案落在边界被切断
const CHUNK_MAX = 1400 // 单段超长则先按句切分

/** 超长段落按句末标点切成句子组 */
function splitLongParagraph(p) {
  const stops = {
    0x3002: 1, // 。
    0xff01: 1, // ！
    0xff1f: 1, // ？
    0xff1b: 1, // ；
    0x2e: 1, // .
    0x21: 1, // !
    0x3f: 1, // ?
    0x3b: 1, // ;
  }
  const out = []
  let start = 0
  for (let i = 0; i < p.length; i++) {
    const c = p.codePointAt(i)
    if (stops[c] && i - start + 1 >= 200) {
      out.push(p.slice(start, i + 1))
      start = i + 1
    }
  }
  if (start < p.length) out.push(p.slice(start))
  return out
}

/**
 * 把整篇文本切成检索片段。
 * 先按空行分段（保留文档原有结构），过长段落再按句切，最后合并到目标长度。
 */
function chunkText(text) {
  const norm = String(text == null ? '' : text).replace(/\r\n?/g, '\n')
  const paras = norm
    .split(/\n[ \t]*\n+/)
    .map((p) => p.trim())
    .filter((p) => p.length > 0)

  const pieces = []
  for (const p of paras) {
    if (p.length <= CHUNK_MAX) {
      pieces.push(p)
    } else {
      for (const s of splitLongParagraph(p)) pieces.push(s)
    }
  }

  const chunks = []
  let buf = ''
  for (const piece of pieces) {
    if (buf && buf.length + piece.length + 1 > CHUNK_TARGET) {
      chunks.push(buf)
      // 带重叠：把上一段的尾部并入下一段开头
      const tail = buf.slice(-CHUNK_OVERLAP)
      buf = tail + '\n' + piece
    } else {
      buf = buf ? buf + '\n' + piece : piece
    }
  }
  if (buf.trim()) chunks.push(buf)

  return chunks
}

/* ---------------- BM25 ---------------- */

const K1 = 1.5
const B = 0.75

/**
 * 词元权重。
 *
 * 汉字单字词元噪声很大：像「的」「不」「全」这类字几乎出现在任何文本里，
 * 会让完全无关的查询也产生命中（实测过，是真实缺陷）。因此把「双字词」当作
 * 主信号给足权重，单字降到 0.5 作为补充召回，靠阈值把纯单字噪声挡在门外。
 */
function tokenWeight(term) {
  if (term.length === 1) {
    return isIdeograph(term.codePointAt(0)) ? 0.5 : 1
  }
  return 1
}

class Bm25 {
  constructor() {
    this.docLens = []
    this.df = new Map() // term -> 文档频率
    this.postings = new Map() // term -> [[docId, tf], ...]
    this.totalLen = 0
  }

  /** 加入一篇文档，返回其 docId */
  add(tokens) {
    const id = this.docLens.length
    const tf = new Map()
    for (const t of tokens) tf.set(t, (tf.get(t) || 0) + 1)

    this.docLens.push(tokens.length)
    this.totalLen += tokens.length

    for (const [term, n] of tf) {
      let p = this.postings.get(term)
      if (!p) {
        p = []
        this.postings.set(term, p)
      }
      p.push([id, n])
      this.df.set(term, (this.df.get(term) || 0) + 1)
    }
    return id
  }

  /** 按 BM25 打分返回前 topK 篇 */
  search(queryTokens, topK) {
    const N = this.docLens.length
    if (N === 0) return []
    const avgdl = this.totalLen / N || 1

    const scores = new Map()
    const seen = new Set()

    for (const term of queryTokens) {
      if (seen.has(term)) continue
      seen.add(term)

      const p = this.postings.get(term)
      if (!p) continue

      const df = this.df.get(term) || 0
      // 加 1 的平滑 IDF，避免高频词产生负分
      const idf = Math.log(1 + (N - df + 0.5) / (df + 0.5)) * tokenWeight(term)

      for (const post of p) {
        const docId = post[0]
        const tfv = post[1]
        const dl = this.docLens[docId] || 1
        const denom = tfv + K1 * (1 - B + (B * dl) / avgdl)
        const s = idf * ((tfv * (K1 + 1)) / denom)
        scores.set(docId, (scores.get(docId) || 0) + s)
      }
    }

    const ranked = []
    for (const entry of scores) ranked.push(entry)
    ranked.sort((a, b) => b[1] - a[1])
    return ranked.slice(0, topK).map((e) => ({ docId: e[0], score: e[1] }))
  }
}

/* ---------------- 建索引 ---------------- */

const MAX_FILES = 400
const MAX_TOTAL_CHARS = 8000000
const MAX_DEPTH = 6
const MAX_FILE_BYTES = 2 * 1024 * 1024

/**
 * 明显无检索价值的目录与文件。
 *
 * 这组规则是拿真实语料实测后补上的：早先索引一个工程目录时，
 * package-lock.json（12 万字哈希）与构建产物 dist/ 都进了索引，
 * 既白占字符预算，又会在检索时被当成噪声命中。锁定文件与压缩产物
 * 几乎没有可读语义，构建目录则是同一份内容的重复拷贝。
 */
const SKIP_DIRS = new Set([
  'node_modules', 'dist', 'build', 'out', 'coverage', 'vendor',
  'target', '__pycache__', 'bower_components',
])
const SKIP_FILES = new Set([
  'package-lock.json', 'yarn.lock', 'pnpm-lock.yaml',
  'composer.lock', 'poetry.lock', 'cargo.lock', 'gemfile.lock',
])
const SKIP_SUFFIX = ['.min.js', '.min.css', '.map', '.lock']

/**
 * 遍历目录并建立检索索引。
 *
 * @param {object} opts
 * @param {string} opts.rootDir        已授权目录（调用方须已完成边界校验）
 * @param {Function} opts.isSensitive  判断是否密钥类文件，命中则跳过
 * @param {Function} opts.extract      文本提取函数 (absPath) => { text, kind }
 * @param {Function} opts.canExtract   判断扩展名是否可解析
 * @param {Function} [opts.onProgress] 进度回调
 * @param {Function} [opts.shouldCancel] 返回 true 则中止
 */
async function buildIndex(opts) {
  const rootDir = opts.rootDir
  const isSensitive = opts.isSensitive
  const extract = opts.extract
  const canExtract = opts.canExtract
  const onProgress = opts.onProgress
  const shouldCancel = opts.shouldCancel

  // ---- 1) 收集候选文件 ----
  const files = []
  const walk = async (dir, depth) => {
    if (depth > MAX_DEPTH || files.length >= MAX_FILES) return
    let entries
    try {
      entries = await fs.promises.readdir(dir, { withFileTypes: true })
    } catch {
      return
    }
    for (const ent of entries) {
      if (files.length >= MAX_FILES) return
      // 跳过隐藏项：既避免噪音，也避免误入 .git / .venv 之类的目录
      if (ent.name.charAt(0) === '.') continue

      const nameLower = ent.name.toLowerCase()
      const abs = path.join(dir, ent.name)

      if (ent.isDirectory()) {
        // 构建产物与依赖目录直接跳过，不进也不递归
        if (SKIP_DIRS.has(nameLower)) continue
        await walk(abs, depth + 1)
        continue
      }
      if (!ent.isFile()) continue
      if (SKIP_FILES.has(nameLower)) continue
      if (SKIP_SUFFIX.some((s) => nameLower.endsWith(s))) continue
      if (isSensitive(abs)) continue
      if (!canExtract(path.extname(nameLower))) continue

      let st
      try {
        st = await fs.promises.stat(abs)
      } catch {
        continue
      }
      if (st.size > MAX_FILE_BYTES) continue
      files.push({ abs, size: st.size })
    }
  }
  await walk(rootDir, 0)

  // ---- 2) 逐个提取、切块、入索引 ----
  const bm25 = new Bm25()
  const chunks = []
  const perFile = []
  let totalChars = 0
  let failed = 0
  let tooLarge = 0

  for (let i = 0; i < files.length; i++) {
    if (shouldCancel && shouldCancel()) break

    const f = files[i]
    const rel = path.relative(rootDir, f.abs).split(path.sep).join('/')

    if (onProgress) {
      onProgress({ phase: 'parse', done: i, total: files.length, current: rel })
    }

    let result
    try {
      result = await extract(f.abs)
    } catch {
      failed++
      continue
    }

    if (totalChars + result.text.length > MAX_TOTAL_CHARS) {
      tooLarge++
      continue
    }
    totalChars += result.text.length

    const parts = chunkText(result.text)
    const ids = []
    for (let ci = 0; ci < parts.length; ci++) {
      const text = parts[ci]
      const docId = bm25.add(tokenize(text))
      chunks[docId] = { rel, kind: result.kind, seq: ci, text }
      ids.push(docId)
    }
    perFile.push({ rel, kind: result.kind, chunks: ids.length, chars: result.text.length })
  }

  const cancelled = Boolean(shouldCancel && shouldCancel())

  if (onProgress) {
    onProgress({
      phase: 'done',
      done: files.length,
      total: files.length,
      current: '',
      cancelled,
    })
  }

  return {
    bm25,
    chunks,
    files: perFile,
    stats: {
      scanned: files.length,
      indexed: perFile.length,
      chunks: chunks.length,
      chars: totalChars,
      failed,
      skippedTooLarge: tooLarge,
      cancelled,
      truncated: files.length >= MAX_FILES,
    },
  }
}

/* ---------------- 检索 ---------------- */

/**
 * 检索最相关的片段。
 * 同一个文件最多取 maxPerFile 段，避免一个长文档把结果全占满。
 */
function search(index, query, options) {
  const opts = options || {}
  const topK = opts.topK || 6
  const maxPerFile = opts.maxPerFile || 3
  const minScore = opts.minScore == null ? 0.8 : opts.minScore

  if (!index || !index.bm25 || index.chunks.length === 0) return []

  const qTokens = tokenize(query)
  if (qTokens.length === 0) return []

  // 多取一些候选，再按「每文件上限」过滤
  const raw = index.bm25.search(qTokens, Math.max(topK * 6, 30))

  const out = []
  const used = new Map()
  for (const hit of raw) {
    if (hit.score < minScore) continue
    const chunk = index.chunks[hit.docId]
    if (!chunk) continue
    const n = used.get(chunk.rel) || 0
    if (n >= maxPerFile) continue
    used.set(chunk.rel, n + 1)
    out.push({ ...chunk, docId: hit.docId, score: hit.score })
    if (out.length >= topK) break
  }

  return out
}

module.exports = {
  tokenize,
  chunkText,
  Bm25,
  buildIndex,
  search,
  limits: { MAX_FILES, MAX_TOTAL_CHARS, MAX_DEPTH, MAX_FILE_BYTES, CHUNK_TARGET, CHUNK_OVERLAP },
}
