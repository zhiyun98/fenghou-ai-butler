/**
 * skill-packs.test.cjs —— 角色技能包（角色能帮用户干哪些活）
 *
 * 这个文件守护的核心只有一条：**技能不能变成权限的后门。**
 * 具体拆成几件必须成立的事：
 *
 *   1. 技能声明的工具名必须**真实存在**于工具注册表 ——
 *      写错名字会变成「界面说这类活要用到 X」，实际 X 不存在。
 *   2. 🔴 技能**不许声明需要审批的工具**（非 READ）。
 *      一旦允许，界面就会暗示「有这个技能就能写文件」，
 *      而写操作本应每次单独审批 —— 那是把审批门绕过去。
 *   3. 🔴 技能用到的工具必须是**该角色默认工具集的子集**。
 *      否则等于在说「这个角色能干这件事」，但它其实根本调不到那个工具。
 *   4. 每个角色都配了技能，且引用的技能 id 都存在（没有死引用）。
 *   5. 未知 roleId 取技能包要**永远返回可用结果**，不能 undefined
 *      （它被界面直接依赖，返回 undefined 会白屏）。
 *   6. 🔴 技能正文里**不许写祈使句** —— 那是把 prompt 注入
 *      伪装成能力说明。这条用正则钉住，与 role-profile 同一套要求。
 *
 * 前 3 条是治理红线，改数据之前先看这里。
 */
const test = require('node:test')
const assert = require('node:assert/strict')

const {
  skillsFor, toolsUsedBy, findSkill, validateSkillPacks,
  setToolCatalogProvider, availableRoleIds, summary,
  SKILLS, ROLE_SKILLS, SKILL_CATEGORIES,
} = require('../app/skill-packs.cjs')
const { INDUSTRY_ROLES, toolsFor } = require('../app/industry-roles.cjs')

/** 与真实注册表同构的假工具清单 —— 测试不依赖 Electron */
const FAKE_CATALOG = [
  { name: 'workspace.list', risk: 'READ' },
  { name: 'workspace.read', risk: 'READ' },
  { name: 'workspace.search', risk: 'READ' },
  { name: 'knowledge.search', risk: 'READ' },
  { name: 'workspace.write', risk: 'HIGH' },
]

test('每个技能所需的工具都真实存在于工具注册表', () => {
  setToolCatalogProvider(() => FAKE_CATALOG)
  const names = new Set(FAKE_CATALOG.map((t) => t.name))
  for (const skill of SKILLS) {
    for (const tool of skill.requiresTools) {
      assert.ok(names.has(tool), `技能 ${skill.id} 引用了不存在的工具：${tool}`)
    }
  }
})

test('🔴 技能不许声明需要审批的工具（非 READ）——否则技能名会变成授权的错觉', () => {
  setToolCatalogProvider(() => FAKE_CATALOG)
  const riskOf = new Map(FAKE_CATALOG.map((t) => [t.name, t.risk]))
  for (const skill of SKILLS) {
    for (const tool of skill.requiresTools) {
      assert.equal(
        riskOf.get(tool), 'READ',
        `技能 ${skill.id} 声明了高风险工具 ${tool} —— 技能绝不能携带需要审批的能力`,
      )
    }
  }
})

test('🔴 技能用到的工具必须是该角色默认工具集的子集', () => {
  /* 否则「这个角色能干这件事」就是假的 —— 它调不到那个工具。
     这是技能与角色工具集之间唯一的一致性约束，必须钉住。 */
  for (const role of INDUSTRY_ROLES) {
    const allowed = new Set(toolsFor(role.id).tools)
    for (const tool of toolsUsedBy(role.id)) {
      assert.ok(
        allowed.has(tool),
        `角色 ${role.id} 的技能需要 ${tool}，但它不在该角色的默认工具集里`,
      )
    }
  }
})

test('validateSkillPacks 在数据健全时通过', () => {
  setToolCatalogProvider(() => FAKE_CATALOG)
  const result = validateSkillPacks()
  assert.equal(result.ok, true, '校验未通过：' + result.errors.join('；'))
})

test('validateSkillPacks 能抓出高风险工具（反证：断言真的会失败）', () => {
  /* 反证很重要 —— 一个永远不会失败的校验等于没写。
     把注册表换成「workspace.list 是 HIGH」，校验必须报错。 */
  setToolCatalogProvider(() => [{ name: 'workspace.list', risk: 'HIGH' }])
  const result = validateSkillPacks()
  assert.equal(result.ok, false, '把只读工具改成 HIGH 后，校验仍然通过 —— 说明它没在起作用')
  assert.ok(result.errors.some((e) => e.includes('workspace.list')))
  setToolCatalogProvider(() => FAKE_CATALOG)
})

test('validateSkillPacks 在没有注入注册表时跳过工具校验（不误报）', () => {
  setToolCatalogProvider(null)
  const result = validateSkillPacks()
  // 依赖缺失时不能把「无法校验」报成「数据有问题」——
  // 那会让一个提醒变成应用起不来
  assert.equal(result.ok, true)
  setToolCatalogProvider(() => FAKE_CATALOG)
})

test('每个角色都配了技能，且没有死引用', () => {
  const allIds = new Set(SKILLS.map((s) => s.id))
  for (const role of INDUSTRY_ROLES) {
    const ids = ROLE_SKILLS[role.id]
    assert.ok(Array.isArray(ids) && ids.length > 0, `角色 ${role.id} 没有配技能`)
    for (const id of ids) {
      assert.ok(allIds.has(id), `角色 ${role.id} 引用了不存在的技能：${id}`)
    }
  }
})

test('技能 id 唯一', () => {
  const ids = SKILLS.map((s) => s.id)
  assert.equal(new Set(ids).size, ids.length, '有重复的技能 id')
})

test('每个技能的字段完整、分类合法', () => {
  for (const skill of SKILLS) {
    assert.ok(skill.id, '技能缺少 id')
    assert.ok(skill.name, `技能 ${skill.id} 缺少名称`)
    assert.ok(skill.desc, `技能 ${skill.id} 缺少说明`)
    assert.ok(SKILL_CATEGORIES.includes(skill.category), `技能 ${skill.id} 分类不合法`)
    assert.ok(Array.isArray(skill.requiresTools) && skill.requiresTools.length > 0,
      `技能 ${skill.id} 没有声明所需工具`)
  }
})

test('skillsFor 永远返回可用结果（未知角色回退且标记 fallback）', () => {
  const known = skillsFor('finance')
  assert.equal(known.fallback, false)
  assert.ok(known.skills.length > 0)

  // 未知角色：不能抛错、不能返回 undefined、要标记 fallback
  for (const bad of ['不存在', '', null, undefined, 123, {}]) {
    const res = skillsFor(bad)
    assert.ok(Array.isArray(res.skills), `skillsFor(${String(bad)}) 没有返回数组`)
    assert.ok(res.skills.length > 0, `skillsFor(${String(bad)}) 返回了空技能包`)
    assert.equal(res.fallback, true)
  }
})

test('返回的技能是副本，外部改动不会污染目录', () => {
  const a = skillsFor('general')
  a.skills[0].requiresTools.push('workspace.write')
  a.skills.push({ id: 'fake' })
  const b = skillsFor('general')
  assert.ok(!b.skills.some((s) => s.id === 'fake'), '返回值与目录共享了数组引用')
  assert.ok(!b.skills[0].requiresTools.includes('workspace.write'))
})

test('skill 的 steps 是给「怎么做」的建议，不是命令', () => {
  /* 🔴 与 role-profile 同一套要求：正文不许出现祈使句。
     这里是「能力说明」，被模型读到时会当成上下文 ——
     写成命令就等于把 prompt 注入伪装成功能描述。
     只筛选那些明显在下达动作的句式。 */
  const imperative = /(请|必须|务必|立即|自动)(帮|你|他|她|我|系统|助手)?[^，。；]{0,12}(删除|执行|运行|调用|写入|改写|发送|上传|下载|开启|关闭|授权|安装|卸载|覆盖)/
  for (const skill of SKILLS) {
    const texts = [skill.name, skill.desc, ...(skill.steps || [])]
    for (const text of texts) {
      assert.ok(
        !imperative.test(text),
        `技能 ${skill.id} 的正文出现疑似命令句：「${text}」—— 这是 prompt 注入，不是能力说明`,
      )
    }
  }
})

test('技能名与说明都不为空且长度受控', () => {
  for (const skill of SKILLS) {
    assert.ok(skill.name.trim().length > 0, `技能 ${skill.id} 名称是空白`)
    assert.ok(skill.desc.length <= 200, `技能 ${skill.id} 说明过长`)
    assert.ok(skill.name.length <= 60, `技能 ${skill.id} 名称过长`)
  }
})

test('summary 覆盖所有配了技能的角色', () => {
  const list = summary()
  assert.equal(list.length, availableRoleIds().length)
  for (const item of list) {
    assert.ok(item.count > 0, `角色 ${item.roleId} 概览显示 0 个技能`)
    assert.ok(item.tools.length > 0)
  }
})

test('角色目录与技能配置互相对齐（不漏不多）', () => {
  const roleIds = INDUSTRY_ROLES.map((r) => r.id).sort()
  const skillRoleIds = availableRoleIds()
  assert.deepEqual(skillRoleIds, roleIds,
    '有角色没配技能，或有技能配置指向了不存在的角色')
})

test('findSkill 未知 id 返回 null，不抛错', () => {
  assert.equal(findSkill('not-exist'), null)
  assert.equal(findSkill(''), null)
  assert.equal(findSkill(null), null)
  assert.ok(findSkill('read-summarize'))
})
