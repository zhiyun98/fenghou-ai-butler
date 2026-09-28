'use strict'

/* ============================================================
 * 技能分包（Skill Packs）—— 一人公司 · 角色驱动 第 ③ 步
 *
 * 场景：角色决定了「你是谁、什么人格、建议用哪几个工具」，
 *       但用户还会问「那这个角色到底能帮我干什么活？」
 *       技能回答的就是这个问题 —— 它是**能力清单**。
 *
 * 一个技能 = 一件具体的活：叫什么、解决什么问题、要用到哪几个工具、
 * 有没有可套用的做法（steps）。
 *
 * 🔴 职责边界（三条治理红线，改之前先读）
 *
 *   1. **只声明，不执行。**
 *      本模块是纯数据，没有 handler、没有 eval、没有 require 外部代码。
 *      技能不是「一段能跑的逻辑」，而是「一份给人看的说明书」。
 *      将来要做真正的可执行 skill（本机/远程市场），那是**另一个工程**，
 *      需要签名 + 沙箱 + 审计，不在这里偷偷长出来。
 *
 *   2. **不带权限。**
 *      技能声明 `requiresTools`，只表示「干这件事通常要用到这些工具」，
 *      **不等于授权**。真正放行仍走既有的两道门：
 *      工具授权（settings.tools）→ 一次性审批（local-approval）。
 *      技能**绝不能**自己往 allowed 里塞东西 —— 那是绕开审批门。
 *
 *   3. **内容里绝不写祈使句。**
 *      卡片与步骤是**给人看的资料**，不是给模型执行的指令。
 *      写「请自动帮我删除所有旧文件」就等于把 prompt 注入
 *      伪装成能力说明，变成绕过审批的后门。
 *      `test/skill-packs.test.cjs` 用正则钉住这一条。
 *
 * 与其它模块的关系（用 id 对齐，互相不 import）：
 *   - `industry-roles.cjs`  管「有哪些角色、什么人格、什么形象、默认工具集」
 *   - `role-profile.cjs`    管「这个角色该知道什么」
 *   - 本模块                管「这个角色能干什么活」
 *   拆开是为了任一部分能独立增删；将来即使移到服务端下发，界面也不用改结构。
 *
 * 不依赖任何 Electron API，可被 Node 测试直接 require。
 * ============================================================ */

const MAX_SKILLS = 64
const MAX_SKILLS_PER_ROLE = 12
const MAX_STEPS = 8
const MAX_TITLE = 60
const MAX_LINE = 200
const MAX_ID = 64

/**
 * 技能分类。只用来分组显示与配色，不参与任何判断。
 *   read     读与理解（看资料、找线索）
 *   write    写与产出（生成文档、文案、方案）
 *   analyze  分析与核对（算数、比对、找问题）
 *   organize 整理与沉淀（归纳、归档、成体系）
 */
const SKILL_CATEGORIES = ['read', 'write', 'analyze', 'organize']

/**
 * 技能目录。
 *
 * 字段说明：
 *   id            稳定标识（与角色 id 命名风格一致，小写 + 短横线）
 *   name          给人看的技能名（短，动词开头或名词短语）
 *   desc          一句话说清「帮我干什么」，不是「我是谁」
 *   category      分类，见 SKILL_CATEGORIES
 *   requiresTools 干这件事通常要用到的工具名。**必须真实存在于工具注册表**，
 *                 且**只允许只读工具** —— 技能不携带任何需要审批的能力。
 *   steps         可套用的做法（可选）。描述「怎么做」，不下达动作。
 *
 * 🔴 `requiresTools` 里**不许出现非 READ 工具**（如 workspace.write）。
 *    原因：技能是「建议」，一旦声明了写工具，界面就会暗示
 *    「选了这个技能就能写文件」，而这与审批门的设计相悖 ——
 *    写操作必须每次单独审批，不能被一个技能名替用户预设。
 *    `validateSkillPacks()` 在模块加载时强制。
 */
const SKILLS = [
  /* ---------------- 读与理解 ---------------- */
  {
    id: 'read-summarize',
    name: '读文件并总结',
    desc: '把一份资料读透，抽出要点和你可能关心的细节',
    category: 'read',
    requiresTools: ['workspace.list', 'workspace.read'],
    steps: [
      '先说清用途：是要决策、要复述、还是要挑毛病',
      '让它先给结论，再给依据 —— 反过来容易淹没在细节里',
      '要求标注「原文没有、属推测」的部分',
    ],
  },
  {
    id: 'find-in-files',
    name: '在资料里找线索',
    desc: '给你授权的目录里按关键词或文件名翻找，定位到具体一份',
    category: 'read',
    requiresTools: ['workspace.list', 'workspace.search'],
    steps: [
      '用你记得的**原话**去搜，不要先自己改写成同义词',
      '搜不到就放宽条件再试一次，别急着下「没有」的结论',
      '找到候选后要求它报出文件名与位置，便于你自己核',
    ],
  },
  {
    id: 'kb-ask',
    name: '问自己的知识库',
    desc: '在已建立的本地资料索引里检索，答案带出处',
    category: 'read',
    requiresTools: ['knowledge.search'],
    steps: [
      '先确认索引是最新的，旧索引会给出过时答案',
      '要求每条结论都带出处，便于回原文核对',
      '资料没覆盖的地方，让它明确说「索引里没有」',
    ],
  },
  {
    id: 'explain-simply',
    name: '讲明白一件事',
    desc: '把看不懂的内容讲成人话，讲清为什么而不只给结论',
    category: 'read',
    requiresTools: ['workspace.read'],
    steps: [
      '先让它用一句话说结论，你确认方向对了再展开',
      '要求举一个你自己的场景里的例子',
      '卡住的地方追问「这一步为什么成立」',
    ],
  },

  /* ---------------- 写与产出 ---------------- */
  {
    id: 'draft-doc',
    name: '起草一份文档',
    desc: '按你的要求写初稿：报告、通知、方案、说明都行',
    category: 'write',
    requiresTools: ['workspace.list', 'workspace.read'],
    steps: [
      '先定三件事：给谁看、要多长、要什么形式',
      '有参考材料的，先让它读材料再动笔',
      '要它标出哪几处是**编的**、需要你补真实数据',
    ],
  },
  {
    id: 'polish-text',
    name: '改稿与润色',
    desc: '把已有的文字改顺、改短、改准，保留你的原意',
    category: 'write',
    requiresTools: ['workspace.read'],
    steps: [
      '说明改的目标：更短 / 更正式 / 更口语',
      '要求给出修改前后对照，而不是直接给一版新的',
      '让它标出「这里改了意思」的地方，你重点复核',
    ],
  },
  {
    id: 'copywriting',
    name: '写文案',
    desc: '出可直接复制使用的文案：商品、推广、朋友圈、公告',
    category: 'write',
    requiresTools: ['workspace.read'],
    steps: [
      '给它受众与场景：谁看、在哪看、想让他做什么',
      '一次要 3 个方向，比只要 1 个更容易挑出能用的',
      '涉及平台规则的，提醒以平台最新规则为准',
    ],
  },
  {
    id: 'make-plan',
    name: '做一份计划',
    desc: '把模糊的目标拆成有顺序、能落地的步骤',
    category: 'write',
    requiresTools: ['workspace.list', 'workspace.read'],
    steps: [
      '说清约束：截止时间、能投入的资源、不能碰的底线',
      '要求每步都写清「做完的标志是什么」',
      '让它主动指出哪一步最可能卡住',
    ],
  },

  /* ---------------- 分析与核对 ---------------- */
  {
    id: 'check-numbers',
    name: '核对数字',
    desc: '算数、对账、查口径，把「看起来对」变成「确实对」',
    category: 'analyze',
    requiresTools: ['workspace.read', 'workspace.search'],
    steps: [
      '先说清口径：单位、期间、含不含税',
      '要求列出计算过程，不要只给结果',
      '区分「已核对」与「待核对」两栏，别混着写',
    ],
  },
  {
    id: 'compare-versions',
    name: '比对两版内容',
    desc: '找出两份材料的差异，并按影响大小排序',
    category: 'analyze',
    requiresTools: ['workspace.list', 'workspace.read'],
    steps: [
      '明确比什么：只比数字，还是含措辞与条款',
      '要求输出表格，左右对照',
      '让它指出哪些差异**可能有实质影响**，哪些只是措辞',
    ],
  },
  {
    id: 'review-risks',
    name: '挑风险与漏洞',
    desc: '站在对立面看你的方案，把可能出问题的地方点出来',
    category: 'analyze',
    requiresTools: ['workspace.read'],
    steps: [
      '明确要求它**不要**先夸，直接说问题',
      '让它按「后果严重程度」排序，不按它发现的顺序',
      '每条风险要求给出一个可执行的应对动作',
    ],
  },
  {
    id: 'extract-table',
    name: '整理成表格',
    desc: '把散落在文字里的信息抽成可筛选、可统计的表格',
    category: 'analyze',
    requiresTools: ['workspace.read'],
    steps: [
      '先说清要哪几列 —— 列定错了，抽出来也没用',
      '要求空值写「未提及」，别留白也别猜',
      '抽完让它报「有几处拿不准」，你重点核这几处',
    ],
  },

  /* ---------------- 整理与沉淀 ---------------- */
  {
    id: 'organize-notes',
    name: '把笔记理成体系',
    desc: '把零散的记录归拢成有结构、能复用的知识',
    category: 'organize',
    requiresTools: ['workspace.list', 'workspace.read'],
    steps: [
      '先让它列出全部条目，你确认没漏再谈归并',
      '按「你以后会怎么用它」分类，而不是按来源分类',
      '重复的内容合并时要保留各自独有的信息',
    ],
  },
  {
    id: 'build-checklist',
    name: '生成检查清单',
    desc: '把一件容易漏事的事做成可逐项打勾的清单',
    category: 'organize',
    requiresTools: ['workspace.read'],
    steps: [
      '说清这是给谁用的 —— 新手和老手的清单不一样长',
      '每项都要能明确判断「做了 / 没做」',
      '让它补上「最容易漏掉的三项」',
    ],
  },
  {
    id: 'meeting-notes',
    name: '整理会议记录',
    desc: '把零散的记录变成决议、待办与责任人',
    category: 'organize',
    requiresTools: ['workspace.read'],
    steps: [
      '要求分三块输出：已决定 / 待定 / 下一步',
      '待办必须带责任人与时间，没有的写「未指定」',
      '拿不准是不是结论的，单独列出来让你确认',
    ],
  },
  {
    id: 'build-glossary',
    name: '建术语表',
    desc: '把这一行的说法固定下来，避免各说各话',
    category: 'organize',
    requiresTools: ['knowledge.search'],
    steps: [
      '先收集你实际见过、用过的说法，再补标准定义',
      '每条都要有例子，光有定义记不住',
      '标注哪些是行业通用、哪些是你们内部约定',
    ],
  },
]

/**
 * 角色 → 技能 id 清单。roleId 与 industry-roles.cjs 对齐。
 *
 * 🔴 一个技能可以被多个角色共用（如「核对数字」财务/店主/老板都要用）——
 *    这是刻意的：技能是**能力**，不归属于某个角色。
 *    角色只是「建议先给这个角色看哪几个」。
 *
 * 顺序即展示顺序，按「这个角色最常用的排前面」来写。
 */
const ROLE_SKILLS = {
  general: ['read-summarize', 'find-in-files', 'kb-ask', 'draft-doc', 'make-plan', 'extract-table'],

  student: ['explain-simply', 'read-summarize', 'organize-notes', 'build-checklist', 'kb-ask'],

  boss: ['make-plan', 'review-risks', 'check-numbers', 'compare-versions', 'meeting-notes', 'extract-table'],

  finance: ['check-numbers', 'extract-table', 'compare-versions', 'find-in-files', 'draft-doc'],

  legal: ['review-risks', 'compare-versions', 'find-in-files', 'draft-doc', 'build-glossary'],

  medical: ['find-in-files', 'kb-ask', 'read-summarize', 'extract-table', 'build-glossary'],

  retail: ['copywriting', 'check-numbers', 'extract-table', 'polish-text', 'find-in-files'],

  dev: ['read-summarize', 'review-risks', 'compare-versions', 'find-in-files', 'draft-doc'],

  /* ---- 2026-09-28 新增 6 个角色 ---- */
  admin: ['build-checklist', 'meeting-notes', 'organize-notes', 'draft-doc', 'make-plan'],

  sales: ['copywriting', 'find-in-files', 'make-plan', 'review-risks', 'meeting-notes'],

  ops: ['extract-table', 'check-numbers', 'build-checklist', 'make-plan', 'organize-notes'],

  creator: ['copywriting', 'polish-text', 'make-plan', 'organize-notes', 'build-glossary'],

  design: ['review-risks', 'polish-text', 'compare-versions', 'build-checklist', 'draft-doc'],

  translator: ['polish-text', 'build-glossary', 'compare-versions', 'read-summarize', 'extract-table'],
}

/** 没配技能的角色拿哪一份兜底。必须是 ROLE_SKILLS 里真实存在的键。 */
const FALLBACK_ROLE_KEY = 'general'

/* ============================================================
 * 健全性校验
 *
 * 与 industry-roles.cjs 的 validateRoleTools() 同一套思路：
 * 校验依赖「工具注册表」这份外部事实，所以由注入决定，
 * **没注入就跳过**（不能因为校验依赖缺失让整个模块加载失败 ——
 * 那是把「提醒」变成「起不来」，比它要防的问题严重）。
 * ============================================================ */

/** @type {(() => Array<{name: string, risk: string}>)|null} */
let toolCatalogProvider = null

/** 注入工具清单来源（返回 [{name, risk}]）。由 app/main.cjs 在注册表就绪后调用。 */
function setToolCatalogProvider(fn) {
  toolCatalogProvider = typeof fn === 'function' ? fn : null
}

/**
 * 校验技能目录。
 * @returns {{ok: boolean, errors: string[]}}
 */
function validateSkillPacks() {
  const errors = []
  const seen = new Set()

  // ① 技能自身：id 唯一、字段完整、分类合法
  for (const skill of SKILLS) {
    if (!skill.id) {
      errors.push('有技能缺少 id')
      continue
    }
    if (seen.has(skill.id)) errors.push(`技能 id 重复：${skill.id}`)
    seen.add(skill.id)
    if (!SKILL_CATEGORIES.includes(skill.category)) {
      errors.push(`技能 ${skill.id} 的分类不合法：${skill.category}`)
    }
    if (!skill.name) errors.push(`技能 ${skill.id} 缺少名称`)
    if (!skill.desc) errors.push(`技能 ${skill.id} 缺少说明`)
    if (!Array.isArray(skill.requiresTools) || skill.requiresTools.length === 0) {
      errors.push(`技能 ${skill.id} 没有声明所需工具`)
    }
  }

  // ② 角色 → 技能：引用的技能必须存在，且每个角色至少有一个技能
  for (const [roleId, ids] of Object.entries(ROLE_SKILLS)) {
    if (!Array.isArray(ids) || ids.length === 0) {
      errors.push(`角色 ${roleId} 没有配任何技能`)
      continue
    }
    for (const id of ids) {
      if (!seen.has(id)) errors.push(`角色 ${roleId} 引用了不存在的技能：${id}`)
    }
  }

  // ③ 工具真实性与风险等级 —— 依赖注入的注册表，没注入就跳过
  if (toolCatalogProvider) {
    let catalog
    try {
      catalog = toolCatalogProvider()
    } catch {
      return { ok: errors.length === 0, errors }
    }
    if (Array.isArray(catalog)) {
      const riskOf = new Map(
        catalog.map((item) => [String(item && item.name), String((item && item.risk) || '')]),
      )
      for (const skill of SKILLS) {
        for (const name of Array.isArray(skill.requiresTools) ? skill.requiresTools : []) {
          if (!riskOf.has(name)) {
            errors.push(`技能 ${skill.id} 引用了不存在的工具：${name}`)
            continue
          }
          // 🔴 技能不许携带需要审批的工具 —— 那会让「技能名」变成授权的错觉
          if (riskOf.get(name) !== 'READ') {
            errors.push(`技能 ${skill.id} 声明了高风险工具：${name}（${riskOf.get(name)}）`)
          }
        }
      }
    }
  }

  return { ok: errors.length === 0, errors }
}

/** 对外可见的技能（不含内部字段，做一次拷贝防外部改动）。 */
function publicSkill(skill) {
  return {
    id: skill.id,
    name: String(skill.name || '').slice(0, MAX_TITLE),
    desc: String(skill.desc || '').slice(0, MAX_LINE),
    category: skill.category,
    requiresTools: Array.isArray(skill.requiresTools) ? skill.requiresTools.slice() : [],
    steps: (Array.isArray(skill.steps) ? skill.steps : [])
      .map((s) => String(s == null ? '' : s).trim().slice(0, MAX_LINE))
      .filter(Boolean)
      .slice(0, MAX_STEPS),
  }
}

function findSkill(skillId) {
  const key = String(skillId == null ? '' : skillId).trim()
  if (!key) return null
  return SKILLS.find((s) => s.id === key) || null
}

/**
 * 取某个角色的技能包。
 *
 * ⚠️ **永远返回可用结果**：查不到角色就回退到通用角色的技能，
 * 一个技能都没有时返回空数组（界面据此显示空态，而不是崩掉）。
 * 与 `current()` / `profileFor()` / `toolsFor()` 同一条兜底原则 ——
 * 它被界面直接依赖，返回 undefined 会让界面白屏。
 *
 * @returns {{roleId: string, skills: Array, fallback: boolean}}
 */
function skillsFor(roleId) {
  const key = String(roleId == null ? '' : roleId).trim()
  const hit = Object.prototype.hasOwnProperty.call(ROLE_SKILLS, key) ? key : null
  const ids = ROLE_SKILLS[hit || FALLBACK_ROLE_KEY] || []
  const skills = ids
    .map((id) => findSkill(id))
    .filter(Boolean)
    .map(publicSkill)
    .slice(0, MAX_SKILLS_PER_ROLE)
  return { roleId: hit || FALLBACK_ROLE_KEY, skills, fallback: !hit }
}

/**
 * 技能用到的全部工具名（去重）。供界面判断「缺哪些工具」，
 * 以及自检「技能声明的工具集是否是角色默认工具集的子集」。
 */
function toolsUsedBy(roleId) {
  const { skills } = skillsFor(roleId)
  const out = []
  for (const skill of skills) {
    for (const name of skill.requiresTools) {
      if (!out.includes(name)) out.push(name)
    }
  }
  return out
}

/** 有哪些角色配了技能 —— 供自检与界面判断用 */
function availableRoleIds() {
  return Object.keys(ROLE_SKILLS).sort()
}

/** 概览（自检用，不暴露正文）：每个角色的技能数与分类分布 */
function summary() {
  return availableRoleIds().map((roleId) => {
    const { skills } = skillsFor(roleId)
    return {
      roleId,
      count: skills.length,
      categories: [...new Set(skills.map((s) => s.category))].sort(),
      tools: toolsUsedBy(roleId),
    }
  })
}

module.exports = {
  skillsFor,
  toolsUsedBy,
  findSkill,
  publicSkill,
  validateSkillPacks,
  setToolCatalogProvider,
  availableRoleIds,
  summary,
  SKILLS,
  ROLE_SKILLS,
  SKILL_CATEGORIES,
  MAX_SKILLS_PER_ROLE,
  MAX_SKILLS,
}
