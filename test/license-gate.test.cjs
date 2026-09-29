/* ============================================================
 * 许可合规闸门 · 单测
 *
 * 重点钉住三件事：
 *   1. **拿不到许可证 = 阻断**（不能默认放行）；
 *   2. **传染性许可证 = 阻断**，且双许可写法不误报；
 *   3. 豁免必须**显式**且有痕迹（降级为提醒，不静默消失）。
 * ============================================================ */

const test = require('node:test')
const assert = require('node:assert/strict')

const gate = require('../app/license-gate.cjs')

test('许可证明确且非传染性 → 放行', () => {
  const r = gate.classifyPackage({ name: 'react', version: '18.3.1', declaredLicense: 'MIT' })
  assert.equal(r.risk, gate.RISK.OK)
  assert.equal(r.blocked, false)
})

test('既无 license 字段也无许可证文件 → 阻断（不能默认放行）', () => {
  const r = gate.classifyPackage({ name: 'buffers', version: '0.1.1' })
  assert.equal(r.risk, gate.RISK.UNKNOWN)
  assert.equal(r.blocked, true, '拿不到授权依据就必须拦')
  assert.match(r.reason, /拿不到授权依据/)
})

test('无声明但有许可证文件 → 放行（有依据了）', () => {
  const r = gate.classifyPackage({ name: 'x', version: '1.0.0', hasLicenseFile: true })
  assert.equal(r.blocked, false)
  assert.match(r.license, /许可证文件/)
})

test('传染性许可证 → 阻断', () => {
  for (const lic of ['GPL-3.0', 'AGPL-3.0-only', 'SSPL-1.0', 'LGPL-2.1']) {
    const r = gate.classifyPackage({ name: 'copyleft-pkg', version: '1.0.0', declaredLicense: lic })
    assert.equal(r.risk, gate.RISK.COPYLEFT, lic + ' 应判为传染性')
    assert.equal(r.blocked, true, lic + ' 应阻断')
  }
})

test('🔴 双许可 (MIT OR GPL-3.0-or-later) 应放行 —— 选 MIT 即可', () => {
  /* jszip 就是这个写法。若按「文本里出现 GPL 就拦」会误报，
     导致发布流程被一个实际可用的组件卡死。 */
  const r = gate.classifyPackage({
    name: 'jszip', version: '3.10.2', declaredLicense: '(MIT OR GPL-3.0-or-later)',
  })
  assert.notEqual(r.risk, gate.RISK.COPYLEFT, '双许可不该判为传染性')
  assert.equal(r.blocked, false)
})

test('人工核实为 ok 覆盖自动判定', () => {
  const r = gate.classifyPackage({
    name: 'y', version: '2.0.0', override: { declared: 'MIT', risk: 'ok' },
  })
  assert.equal(r.blocked, false)
})

test('人工填了但风险为 unknown → 仍然阻断（人工填过 ≠ 放行）', () => {
  const r = gate.classifyPackage({
    name: 'buffers', version: '0.1.1',
    override: { declared: '未声明', risk: 'unknown', note: '上游 404' },
  })
  assert.equal(r.blocked, true, '人工核实结论是「无法确认」时，不能因为填过表就放行')
})

test('🔴 「未声明」这类占位串必须当作「没有声明」处理', () => {
  /* 坑：'未声明' 是**非空字符串**，朴素判 `!declared` 会放行 ——
     而 buffers@0.1.1 的人工表里恰好就是写的这个值，
     等于把最该拦的那个放进去了。必须识别占位串。 */
  for (const placeholder of ['未声明', '无', '未知', 'unknown', 'none', 'N/A', '-']) {
    const r = gate.classifyPackage({
      name: 'p', version: '1.0.0', override: { declared: placeholder, risk: 'unknown' },
    })
    assert.equal(r.blocked, true, '占位串「' + placeholder + '」被误判为已声明')
    assert.equal(r.risk, gate.RISK.UNKNOWN)
  }
  // 不带 override 时同理
  assert.equal(
    gate.classifyPackage({ name: 'p', version: '1.0.0', declaredLicense: '未声明' }).blocked,
    true,
  )
})

test('evaluate：全部合规 → ok', () => {
  const rep = gate.evaluate([
    { name: 'a', version: '1.0.0', declaredLicense: 'MIT' },
    { name: 'b', version: '1.0.0', declaredLicense: 'Apache-2.0' },
  ])
  assert.equal(rep.ok, true)
  assert.equal(rep.blocked.length, 0)
  assert.equal(gate.exitCodeFor(rep), 0)
})

test('evaluate：有阻断项 → ok=false 且退出码 1', () => {
  const rep = gate.evaluate([
    { name: 'a', version: '1.0.0', declaredLicense: 'MIT' },
    { name: 'buffers', version: '0.1.1' },
  ])
  assert.equal(rep.ok, false)
  assert.equal(rep.blocked.length, 1)
  assert.equal(rep.blocked[0].name, 'buffers')
  assert.equal(gate.exitCodeFor(rep), 1)
  assert.match(rep.summary, /buffers/)
})

test('🔴 豁免需显式声明，且降级为提醒而不是静默消失', () => {
  const rep = gate.evaluate(
    [{ name: 'buffers', version: '0.1.1' }],
    { allow: ['buffers@0.1.1'] },
  )
  assert.equal(rep.ok, true, '显式豁免后应放行')
  assert.equal(rep.blocked.length, 0)
  assert.equal(rep.warnings.length, 1, '豁免项必须留在提醒里，让人看得见')
  assert.match(rep.warnings[0].reason, /已人工豁免/)
})

test('🔴 豁免按 name@version 精确匹配 —— 换个版本不再豁免', () => {
  const rep = gate.evaluate(
    [{ name: 'buffers', version: '0.2.0' }],
    { allow: ['buffers@0.1.1'] },
  )
  assert.equal(rep.ok, false, '升级后必须重新核实，不能沿用旧豁免')
})

test('脏输入不抛错', () => {
  assert.doesNotThrow(() => gate.classifyPackage(null))
  assert.doesNotThrow(() => gate.classifyPackage(undefined))
  assert.doesNotThrow(() => gate.classifyPackage(42))
  assert.doesNotThrow(() => gate.classifyPackage({}))
  assert.doesNotThrow(() => gate.evaluate(null))
  assert.doesNotThrow(() => gate.evaluate([null, undefined, 1, 'x']))
  const r = gate.classifyPackage({})
  assert.equal(r.blocked, true, '空输入拿不到许可证 → 应阻断')
})

test('🔴 拿不到报告 → 退出码 1（不能证明合规就等于不合规）', () => {
  assert.equal(gate.exitCodeFor(null), 1)
  assert.equal(gate.exitCodeFor(undefined), 1)
  assert.equal(gate.exitCodeFor({}), 1, 'report 存在但 ok 不是 true，同样拦')
  assert.equal(gate.exitCodeFor({ ok: false }), 1)
  assert.equal(gate.exitCodeFor({ ok: true }), 0)
})

test('空清单 → 通过（没组件就没风险）', () => {
  const rep = gate.evaluate([])
  assert.equal(rep.ok, true)
  assert.equal(gate.exitCodeFor(rep), 0)
})
