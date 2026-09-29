/* ============================================================
 * 许可合规闸门（纯判定，不做 IO）
 *
 * 为什么需要单独一层：
 *   `scripts/notices.cjs` 早就在收集「未声明许可证」「传染性许可证」，
 *   但**只 console.warn，退出码恒为 0**；发布脚本虽然调用了它，
 *   却拦不住任何东西 —— 检出 `buffers@0.1.1`（无许可证、上游 404）
 *   照样能打出安装包。
 *   这就是「**有观测、无闸门**」：看着像有防护，实际一路放行。
 *
 * 本模块把「什么算阻断、什么算提醒」变成**可测的纯判定**，
 * 让 notices.cjs（生成清单）与 build-release.mjs（发布前拦截）
 * 用同一套判据，而不是各自写一份。
 *
 * 🔴 三条设计约束：
 *   1. **纯函数、绝不抛错** —— 判据本身出问题不能反过来炸掉发布流程
 *      （但它返回的 wouldBlock 会让上层以非零码退出，那是**故意**的）。
 *   2. **不猜** —— 拿不到许可证不等于「没问题」，也不等于「有问题」。
 *      拿不到就归为 `unknown` 并阻断（分发未声明许可证的包是真实法律风险）。
 *   3. **可解释** —— 每条结论都带 `reason`，让人能看懂为什么被拦。
 * ============================================================ */

/** 风险等级：从轻到重 */
const RISK = {
  OK: 'ok', // 许可证明确且非传染性
  UNKNOWN: 'unknown', // 拿不到许可证声明 —— 不能默认放行
  COPYLEFT: 'copyleft', // 传染性许可证 —— 闭源分发有法律风险
}

/** 传染性许可证 —— 出现就必须人工确认，不能默认放行 */
const COPYLEFT_RE = /^(A?GPL|LGPL|SSPL|OSL|CPL|EPL|MPL|CDDL)/i

/** 归一到可判定字符串 */
function str(v) {
  return typeof v === 'string' ? v.trim() : ''
}

/**
 * 「未声明」类占位串。
 * 🔴 坑：人工核实表里 `declared: '未声明'` 是一个**非空字符串**，
 * 朴素判 `!declared` 会把它当「已声明」放行 —— 恰好放过最该拦的那个
 * （`buffers@0.1.1` 就是这么写的）。所以必须先识别占位串。
 */
const NOT_DECLARED_RE = /^(未声明|无|未知|none|unknown|n\/?a|--?)$/i

function isMeaningfulLicense(v) {
  const s = str(v)
  if (!s) return false
  if (NOT_DECLARED_RE.test(s.replace(/[()\s]/g, ''))) return false
  return true
}

/**
 * 判定单个组件。
 *
 * @param {{name?:string, version?:string, declaredLicense?:string, hasLicenseFile?:boolean, override?:{declared?:string, risk?:string, note?:string}}} pkg
 * @returns {{name:string, version:string, license:string, risk:string, blocked:boolean, reason:string}}
 */
function classifyPackage(pkg) {
  const src = pkg && typeof pkg === 'object' ? pkg : {}
  const name = str(src.name) || '(未知组件)'
  const version = str(src.version)

  /* 人工核实结果优先：脚本读不到的东西，人工读过并留下依据的，以人工为准。
     但仍然要走同一套风险判定，不能因为「人工填了」就无条件放行。 */
  const override = src.override && typeof src.override === 'object' ? src.override : null
  const declaredRaw = override ? str(override.declared) : str(src.declaredLicense)
  // 「未声明」占位串等于没有声明 —— 归一成空，走下面的拿不到分支
  const declared = isMeaningfulLicense(declaredRaw) ? declaredRaw : ''
  const hasFile = src.hasLicenseFile === true

  // 人工表里若直接给了风险等级，以它为准（例如已知是 MIT 但字段写不全）
  const overrideRisk = override ? str(override.risk).toLowerCase() : ''
  if (overrideRisk === RISK.OK) {
    return {
      name, version,
      license: declared || '(未声明)',
      risk: RISK.OK,
      blocked: false,
      reason: '人工核实为可分发许可证',
    }
  }

  /* 传染性判定：只看**声明的许可证**，不看文件内容 ——
     文件里出现 GPL 字样常见于「MIT 且附带 GPL 备选」这类双许可，
     按声明字段判更准（jszip 的 `(MIT OR GPL-3.0-or-later)` 就是这种）。 */
  const plain = declared.replace(/[()]/g, '')
  if (plain && COPYLEFT_RE.test(plain)) {
    return {
      name, version,
      license: declared,
      risk: RISK.COPYLEFT,
      blocked: true,
      reason: '传染性许可证（' + declared + '）—— 闭源分发前必须人工确认',
    }
  }

  if (!declared && !hasFile) {
    return {
      name, version,
      license: '(未声明)',
      risk: RISK.UNKNOWN,
      blocked: true,
      reason: '既无 license 字段也无许可证文件 —— 拿不到授权依据，不能默认放行',
    }
  }

  return {
    name, version,
    license: declared || '(以包内许可证文件为准)',
    risk: RISK.OK,
    blocked: false,
    reason: '许可证已声明',
  }
}

/**
 * 判定整份依赖清单。
 *
 * @param {Array} packages 组件数组
 * @param {{allow?:string[]}} [opts] allow = 显式豁免的 `name@version` 列表（人工确认过的例外）
 * @returns {{results:Array, blocked:Array, warnings:Array, ok:boolean, summary:string}}
 */
function evaluate(packages, opts) {
  const options = opts && typeof opts === 'object' ? opts : {}
  const allow = new Set(
    (Array.isArray(options.allow) ? options.allow : []).map((s) => str(s)).filter(Boolean),
  )
  const list = Array.isArray(packages) ? packages : []

  const results = []
  const blocked = []
  const warnings = []

  for (const pkg of list) {
    const r = classifyPackage(pkg)
    // 显式豁免：人工确认过的例外放行，但**降级为提醒**，不静默
    if (r.blocked && allow.has(r.name + '@' + r.version)) {
      const waived = { ...r, blocked: false, reason: r.reason + '（已人工豁免）' }
      results.push(waived)
      warnings.push(waived)
      continue
    }
    results.push(r)
    if (r.blocked) blocked.push(r)
  }

  const ok = blocked.length === 0
  const summary = ok
    ? '许可检查通过（' + results.length + ' 个组件，' + warnings.length + ' 个已豁免）'
    : '许可检查未通过：' + blocked.length + ' 个组件需处理 —— '
      + blocked.map((b) => b.name + '@' + b.version + '(' + b.risk + ')').join('、')

  return { results, blocked, warnings, ok, summary }
}

/**
 * 退出码口径（与「查不到就放行」相反 —— 这里是「不确定就拦」）：
 *   0 = 通过（含全部豁免）
 *   1 = 有组件被阻断
 *
 * 🔴 为什么这里和界面上的「查不到就放行」不冲突：
 *   界面上放行是为了不让用户被锁在自己的功能外面；
 *   这里是**发布前**的合规闸门，放行的代价是把法律风险带给用户。
 *   两者方向相反是正确的 —— 判据不同，失败的代价也不同。
 */
function exitCodeFor(report) {
  if (!report || typeof report !== 'object') return 1 // 拿不到报告 = 不能证明合规 = 拦
  return report.ok === true ? 0 : 1
}

module.exports = {
  RISK,
  COPYLEFT_RE,
  classifyPackage,
  evaluate,
  exitCodeFor,
}
