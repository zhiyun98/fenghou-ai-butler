/* ============================================================
 * 文档文本提取
 *
 * 只使用以下许可的解析库（引入新库前必须先核许可证）：
 *   pdfjs-dist  Apache-2.0   （Mozilla，PDF）
 *   mammoth     BSD-2-Clause （Word .docx）
 *   exceljs     MIT          （Excel .xlsx / .xlsm）
 * 刻意不用 xlsx/SheetJS：npm 版本停在 0.18.5 且有已知原型污染漏洞。
 *
 * 提取结果统一为纯文本，并带上「是否被截断」的标记 ——
 * 宁可明确告诉用户内容不全，也不要悄悄丢一半。
 * ============================================================ */

const fs = require('node:fs')
const path = require('node:path')

const MAX_PDF_PAGES = 200
const MAX_SHEET_ROWS = 500
const MAX_SHEET_COLS = 50
const MAX_TEXT_CHARS = 200000
const MAX_BYTES = 2 * 1024 * 1024

/** 可直接按文本读取的扩展名 */
const PLAIN_TEXT_EXT = new Set([
  '.txt', '.md', '.markdown', '.log', '.csv', '.tsv', '.json', '.jsonl',
  '.xml', '.yml', '.yaml', '.ini', '.conf', '.toml', '.sql',
  '.js', '.mjs', '.cjs', '.ts', '.tsx', '.jsx', '.css', '.scss', '.html', '.htm',
  '.py', '.java', '.go', '.rs', '.c', '.h', '.cpp', '.cs', '.php', '.rb', '.sh', '.bat', '.ps1',
])

const SUPPORTED_EXT = new Set([...PLAIN_TEXT_EXT, '.pdf', '.docx', '.xlsx', '.xlsm'])

function isSupported(ext) {
  return SUPPORTED_EXT.has(String(ext || '').toLowerCase())
}

function clampText(text) {
  const t = String(text || '')
  if (t.length <= MAX_TEXT_CHARS) return { text: t, truncated: false }
  return { text: t.slice(0, MAX_TEXT_CHARS), truncated: true }
}

/* ---------------- PDF ---------------- */
async function extractPdf(absPath) {
  // pdfjs 是 ESM 包，在 CJS 主进程里用动态 import 加载
  const pdfjs = await import('pdfjs-dist/legacy/build/pdf.mjs')
  const data = new Uint8Array(await fs.promises.readFile(absPath))

  const doc = await pdfjs.getDocument({
    data,
    useSystemFonts: true,
    // 安全加固：不启用 eval
    isEvalSupported: false,
    verbosity: 0,
  }).promise

  const pages = []
  const limit = Math.min(doc.numPages, MAX_PDF_PAGES)
  for (let i = 1; i <= limit; i++) {
    const page = await doc.getPage(i)
    const content = await page.getTextContent()
    const line = content.items
      .map((it) => (typeof it.str === 'string' ? it.str : ''))
      .join('')
      .replace(/[ \t]+/g, ' ')
      .trim()
    if (line) pages.push('— 第 ' + i + ' 页 —\n' + line)
  }
  await doc.destroy().catch(() => {})

  const head = '【PDF：共 ' + doc.numPages + ' 页' + (doc.numPages > limit ? '，仅解析前 ' + limit + ' 页' : '') + '】'
  return {
    text: head + '\n\n' + pages.join('\n\n'),
    kind: 'pdf',
    meta: { pages: doc.numPages, parsedPages: limit, truncated: doc.numPages > limit },
  }
}

/* ---------------- Word (.docx) ---------------- */
async function extractDocx(absPath) {
  const mammoth = require('mammoth')
  const r = await mammoth.extractRawText({ path: absPath })
  return {
    text: '【Word 文档】\n\n' + String(r.value || ''),
    kind: 'docx',
    meta: { warnings: (r.messages || []).length },
  }
}

/* ---------------- Excel (.xlsx) ---------------- */
function cellText(v) {
  if (v === null || v === undefined) return ''
  if (v instanceof Date) return v.toISOString().slice(0, 10)
  if (typeof v === 'object') {
    if (Array.isArray(v.richText)) return v.richText.map((t) => t.text || '').join('')
    if (v.text !== undefined) return String(v.text)
    if (v.result !== undefined) return String(v.result)
    if (v.hyperlink !== undefined) return String(v.text || v.hyperlink)
    if (v.error !== undefined) return String(v.error)
    return ''
  }
  return String(v)
}

async function extractXlsx(absPath) {
  const ExcelJS = require('exceljs')
  const wb = new ExcelJS.Workbook()
  await wb.xlsx.readFile(absPath)

  const out = []
  let anyTruncated = false

  wb.eachSheet((ws) => {
    out.push('【工作表：' + ws.name + '（' + ws.rowCount + ' 行）】')
    let printed = 0
    ws.eachRow({ includeEmpty: false }, (row, rowNumber) => {
      if (printed >= MAX_SHEET_ROWS) return
      printed++
      const cells = []
      row.eachCell({ includeEmpty: true }, (cell, colNumber) => {
        if (colNumber <= MAX_SHEET_COLS) cells.push(cellText(cell.value))
      })
      out.push(rowNumber + ' | ' + cells.join(' | '))
    })
    if (ws.rowCount > MAX_SHEET_ROWS) {
      anyTruncated = true
      out.push('（该表仅显示前 ' + MAX_SHEET_ROWS + ' 行）')
    }
    out.push('')
  })

  return {
    text: '【Excel 工作簿】\n\n' + out.join('\n'),
    kind: 'xlsx',
    meta: { sheets: wb.worksheets.length, truncated: anyTruncated },
  }
}

/* ---------------- 入口 ---------------- */
async function extractText(absPath) {
  const ext = path.extname(absPath).toLowerCase()
  const st = await fs.promises.stat(absPath)

  if (!st.isFile()) throw new Error('目标不是文件')
  if (st.size > MAX_BYTES) {
    throw new Error('文件过大（' + (st.size / 1024 / 1024).toFixed(1) + ' MB），当前上限 2 MB')
  }

  let result
  if (PLAIN_TEXT_EXT.has(ext)) {
    const buf = await fs.promises.readFile(absPath)
    if (buf.includes(0)) throw new Error('这是二进制文件，无法按文本解析')
    result = { text: buf.toString('utf8'), kind: 'text', meta: {} }
  } else if (ext === '.pdf') {
    result = await extractPdf(absPath)
  } else if (ext === '.docx') {
    result = await extractDocx(absPath)
  } else if (ext === '.xlsx' || ext === '.xlsm') {
    result = await extractXlsx(absPath)
  } else if (ext === '.doc' || ext === '.xls' || ext === '.ppt' || ext === '.pptx') {
    throw new Error('暂不支持 ' + ext + '（旧版二进制格式或演示文稿）。建议先另存为 .docx / .xlsx')
  } else {
    throw new Error('暂不支持 ' + (ext || '该') + ' 格式')
  }

  const clamped = clampText(result.text)
  const meta = Object.assign({}, result.meta, {
    truncated: Boolean(result.meta && result.meta.truncated) || clamped.truncated,
  })

  return {
    kind: result.kind,
    chars: clamped.text.length,
    truncated: meta.truncated,
    meta,
    text: clamped.text,
  }
}

module.exports = { extractText, isSupported, SUPPORTED_EXT, MAX_BYTES }
