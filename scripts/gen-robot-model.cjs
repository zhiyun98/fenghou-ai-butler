#!/usr/bin/env node
/* ============================================================
 * 把 3D 形象模型（glb）内联成 TS 模块
 * ------------------------------------------------------------
 * 为什么内联，而不是放 public/ 直接 fetch：
 *   风候生产环境是 win.loadFile()（file:// 协议）+ webSecurity: true，
 *   且 index.html 的 CSP 是 connect-src 'self'。
 *   ⇒ 渲染进程 fetch 本地 .glb 会被 Chromium 拦住（file: 不支持 fetch）。
 *   内联成字符串 + atob 解码后交给 GLTFLoader.parse(arrayBuffer)，
 *   完全不经过网络层，也就不受 CSP 限制。
 *
 * 源模型：three.js 官方示例 assets/models/gltf/RobotExpressive/RobotExpressive.glb
 *         作者 Tomás Laulhé（CC0 1.0），Don McCurdy 二次修整。
 *
 * 用法：node scripts/gen-robot-model.cjs
 * ============================================================ */
const fs = require('node:fs')
const path = require('node:path')

const root = path.resolve(__dirname, '..')
const src = path.join(root, 'assets', 'robot-expressive.glb')
const out = path.join(root, 'src', 'robot-model.ts')
const CHUNK = 8000 // 每行 base64 长度，避免单行几十万字符

if (!fs.existsSync(src)) {
  console.error(`[gen-robot-model] 找不到源模型：${src}`)
  process.exit(1)
}

const buf = fs.readFileSync(src)
const b64 = buf.toString('base64')
const lines = []
for (let i = 0; i < b64.length; i += CHUNK) {
  lines.push(`  '${b64.slice(i, i + CHUNK)}',`)
}

const ts = `/* ============================================================
 * 自动生成，请勿手改 —— 用 \`node scripts/gen-robot-model.cjs\` 重新生成。
 * ------------------------------------------------------------
 * 源模型：three.js 官方示例 RobotExpressive.glb
 *         作者 Tomás Laulhé（CC0 1.0）；Don McCurdy 修整。
 *         原始尺寸 ${buf.length} 字节 → base64 ${b64.length} 字符。
 * 为什么内联：见 scripts/gen-robot-model.cjs 顶部注释（file:// + CSP 限制）。
 * ============================================================ */

export const ROBOT_GLB_BYTES = ${buf.length}

export const ROBOT_GLB_BASE64 = [
${lines.join('\n')}
].join('')
`

fs.writeFileSync(out, ts)
console.log(`[gen-robot-model] ${buf.length} bytes → ${out} (${b64.length} chars base64)`)
