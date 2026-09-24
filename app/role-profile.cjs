'use strict'

/* ============================================================
 * 行业信息分包（Role Profile）—— 一人公司 · 角色驱动
 *
 * 场景：用户选了一个行业角色（财务 / 法务 / 学生……），进主界面后
 *       应当立刻看见「这一行该知道的事」，而不是面对一个空白的对话框。
 *
 * 🔴 职责边界（与 industry-roles.cjs 一致，写清楚免得被乱改）：
 *   - **纯声明式数据，不含任何逻辑**。这里只描述「展示什么」，
 *     不判断「能不能做」。工具授权与审批门在别处，本模块一根手指都不伸过去。
 *   - 卡片是**给人看的资料**，不是给模型执行的指令。
 *     所以 `text` 里绝不写「请自动帮我删除……」这类祈使句 ——
 *     那等于把 prompt 注入伪装成行业知识，会变成绕过审批的后门。
 *   - `promptHint` 是「丢给助手」时附在用户消息前面的上下文（可选）。
 *     它只描述背景，不下达动作。
 *
 * 与 industry-roles.cjs 的关系：
 *   后者管「有哪些角色、什么人格、什么形象」；本模块管「这个角色该看什么」。
 *   两边用 roleId 对齐，互相不 import —— 拆开是为了让信息包可以独立增删，
 *   将来即使移到服务端下发，界面也不用改结构。
 *
 * 不依赖任何 Electron API，可被 Node 测试直接 require。
 * ============================================================ */

const MAX_CARDS = 24
const MAX_ITEMS_PER_CARD = 12
const MAX_TITLE = 80
const MAX_LINE = 220

/**
 * 卡片类型：
 *   knowledge  该知道的事（口径、规则、术语）
 *   pitfall    常踩的坑（负面提醒，视觉上要区分）
 *   template   可套用的模板（能落到工作空间）
 *   term       术语速查
 */
const CARD_TYPES = ['knowledge', 'pitfall', 'template', 'term']

/** 每个角色的行业信息包。roleId 与 industry-roles.cjs 对齐。 */
const PROFILES = {
  general: {
    headline: '通用助理 · 用得上的基本功',
    intro: '没有特定行业背景时，先建立「怎么问、怎么验」的习惯，比背知识更值钱。',
    cards: [
      {
        type: 'knowledge',
        title: '让 AI 给出可用答案的三件事',
        items: [
          '说清目标与用途：给谁看、要多长、要什么形式',
          '给它材料而不是让它猜：把文件放进资料目录再提问',
          '要求区分「已确认」与「推测」——不要一句「大概是这样」',
        ],
      },
      {
        type: 'pitfall',
        title: '常见误区',
        items: [
          '答案看着通顺就当对：涉及数字与出处的必须自己核一遍',
          '一句话问太宽：「帮我写个方案」不如「写给谁、解决什么、限制条件」',
          '把 AI 的复述当成新信息：它可能只是把你的话换了个说法',
        ],
      },
      {
        type: 'template',
        title: '通用提问骨架',
        items: [
          '背景：……（现状是什么）',
          '目标：……（想达成什么）',
          '约束：……（时间、预算、不能碰的底线）',
          '输出：……（要表格 / 要清单 / 要 300 字以内）',
        ],
      },
    ],
  },

  student: {
    headline: '教育 · 学得进去才叫学到',
    intro: '学习的瓶颈通常不在「没资料」，而在「没反馈」——不知道自己哪里没懂。',
    cards: [
      {
        type: 'knowledge',
        title: '把知识变成自己的三步',
        items: [
          '复述：合上资料用自己的话讲一遍，卡住的地方就是没懂的地方',
          '举例：能举出一个自己的例子，才算真的理解',
          '连网：说出它和已学内容的联系，孤立的知识点记不住',
        ],
      },
      {
        type: 'pitfall',
        title: '常见误区',
        items: [
          '把「看懂了」当成「会做了」——看得懂是别人的逻辑，做得出来才是你的',
          '只刷题不归因：错题要写「为什么错」，否则同一个坑会反复踩',
          '抄答案式整理笔记：抄写不产生理解，重写才对',
        ],
      },
      {
        type: 'template',
        title: '错题归因表',
        items: [
          '题目：……',
          '我的答案：…… / 正确答案：……',
          '错因归类：概念不清 / 计算失误 / 审题漏条件 / 方法没想到',
          '下次怎么避免：……（一句可执行的话）',
        ],
      },
      {
        type: 'term',
        title: '学习术语',
        items: [
          '主动回忆：不看书努力回想，比重复阅读有效得多',
          '间隔重复：在快忘的时候复习，比一次学很久更牢',
          '费曼技巧：用给外行讲明白的方式检验自己是否真懂',
        ],
      },
    ],
  },

  boss: {
    headline: '企业管理 · 先看结论，再看代价',
    intro: '决策者最缺的不是信息，是「把信息压缩成选择」的能力。',
    cards: [
      {
        type: 'knowledge',
        title: '做决定前先问四句',
        items: [
          '这件事不做会怎样？（很多事其实可以不做）',
          '最坏结果是什么，我能不能承受？',
          '有没有可逆的小步试法？先花小钱验证',
          '半年后回看，什么信号能证明我错了？',
        ],
      },
      {
        type: 'pitfall',
        title: '常见误区',
        items: [
          '把「忙」当成效：要看结果指标，不看投入时长',
          '只看好消息：让助手刻意指出风险与代价，别只听顺耳的',
          '沉没成本绑架：已经投入多少，不该影响下一步判断',
        ],
      },
      {
        type: 'template',
        title: '一页纸决策备忘',
        items: [
          '要决定的事：……（一句话）',
          '选项：A / B / 不做，各自的收益与代价',
          '关键假设：这件事成立的前提是什么',
          '验证方式：多久后、看什么指标、谁来盯',
        ],
      },
      {
        type: 'pitfall',
        title: '经营者常忽略的成本',
        items: [
          '沟通成本：人一多，协调开销会吃掉新增产能',
          '切换成本：同时推进的事越多，每件都变慢',
          '注意力成本：只有一双眼睛，决策排队会堵住整条线',
        ],
      },
    ],
  },

  finance: {
    headline: '财务 · 数字要能对上，才对',
    intro: '财务的第一个问题永远不是「是多少」，而是「口径是什么」。',
    cards: [
      {
        type: 'knowledge',
        title: '先定口径，再算数',
        items: [
          '含税还是不含税——金额必须标明，混用必错',
          '权责发生制还是收付实现制——什么时候确认收入',
          '期间对齐：比本月和上月，别拿 30 天比 31 天',
          '单位与币种：万元 / 元、人民币 / 外币，别靠猜',
        ],
      },
      {
        type: 'pitfall',
        title: '常见差错',
        items: [
          '把应收当收入：签了合同≠收到钱，= 不等于现金流',
          '跨期费用没摊销：一次记进当期，利润就失真了',
          '毛利率用不同口径比较：含运费与不含运费不能直接比',
          '四舍五入累积偏差：明细求和与总额对不上，多半毁在这里',
        ],
      },
      {
        type: 'template',
        title: '对账检查清单',
        items: [
          '账面余额：……',
          '银行 / 对方余额：……',
          '差异：…… 元',
          '差异原因归类：未达账项 / 记账错误 / 时间差',
          '处理方式：……（谁在什么时候调平）',
        ],
      },
      {
        type: 'term',
        title: '常用术语',
        items: [
          '进项税额：采购时支付的、可抵扣的增值税',
          '留抵税额：进项大于销项，留着以后抵的部分',
          '摊销：把一笔支出分摊到它受益的多个期间',
          '权责发生制：按「该不该算」记账，不按「有没有收到钱」',
        ],
      },
    ],
  },

  legal: {
    headline: '法务 · 只提示风险，不代替决定',
    intro: '法务助手能做的是「把风险摆出来」，最终判断仍需执业律师与决策人。',
    cards: [
      {
        type: 'pitfall',
        title: '看合同最容易漏的地方',
        items: [
          '违约与赔偿：赔多少、怎么算、有没有上限',
          '解除条件：什么情况下能退，退出要付什么代价',
          '争议解决：去哪里的法院 / 仲裁委，成本差很多',
          '知识产权与保密：谁拥有成果、保密期多久',
          '期限与自动续约：有没有「到期自动延长」的条款',
        ],
      },
      {
        type: 'knowledge',
        title: '条款审阅的顺序',
        items: [
          '先看「定义」——后面所有条款都建立在这里，定义歪了全篇都歪',
          '再看「义务与责任」——我方要做什么、做不到怎么办',
          '再看「例外与免责」——对方在什么情况下可以不负责',
          '最后看「附件与补充协议」——真正的坑常藏在附件里',
        ],
      },
      {
        type: 'knowledge',
        title: '边界声明（必须说清楚）',
        items: [
          '本工具只做条款梳理与风险提示，不构成法律意见',
          '引用法条须核对最新版本——法律会修订',
          '重大决策请咨询执业律师，并要求出具书面意见',
        ],
      },
      {
        type: 'template',
        title: '风险条目记录',
        items: [
          '条款位置：第 X 条第 Y 款',
          '问题：……（对方可能如何利用）',
          '影响程度：高 / 中 / 低',
          '建议：修改为…… / 增加限制…… / 可接受但需知晓',
        ],
      },
    ],
  },

  medical: {
    headline: '医疗 · 只整理信息，不做诊断',
    intro: '医疗助手定位是「信息整理与文献检索」，任何诊断与用药决定必须由执业医师做出。',
    cards: [
      {
        type: 'knowledge',
        title: '信息整理的规矩',
        items: [
          '药物与剂量必须标注来源（说明书 / 指南 / 文献），不凭印象写',
          '区分「指南推荐」与「文献报道」——证据等级不同',
          '涉及患者信息须去标识化后再处理',
          '版本与时间：指南有年份，用最新版并标明',
        ],
      },
      {
        type: 'pitfall',
        title: '必须避免的事',
        items: [
          '不下诊断结论、不给治疗方案、不开处方',
          '不根据症状描述推断疾病——这是最危险的越界',
          '不省略「需执业医师确认」这句提示',
          '不把科普文章当成临床依据',
        ],
      },
      {
        type: 'template',
        title: '文献整理表',
        items: [
          '标题 / 作者 / 年份 / 期刊',
          '研究类型：RCT / 队列 / 综述 / 病例报告',
          '样本与人群：……',
          '主要结论：……',
          '局限性：……（样本量、随访时长、利益冲突）',
          '与本问题的相关性：高 / 中 / 低',
        ],
      },
      {
        type: 'term',
        title: '常用术语',
        items: [
          '循证等级：证据强度从高到低，决定推荐力度',
          '禁忌症：绝对不能用的情形，必须先排除',
          '不良反应：用药后出现的、与用药可能相关的不适',
          '知情同意：患者了解风险后自愿接受',
        ],
      },
    ],
  },

  retail: {
    headline: '电商零售 · 转化与复购是两条腿',
    intro: '店铺的活儿可以归成两类：把人引来、让他再来。两者指标不同，别混着看。',
    cards: [
      {
        type: 'knowledge',
        title: '该盯的几个数',
        items: [
          '转化率：访客变买家的比例——降了先查详情页与价格',
          '客单价：一笔卖多少钱——靠搭配与满减往上抬',
          '复购率：回头客比例——比拉新便宜得多',
          '退款率：异常升高往往先出在描述与实物不符上',
        ],
      },
      {
        type: 'pitfall',
        title: '常见误区',
        items: [
          '只盯 GMV 不看退款：卖得多退得多，其实是白忙',
          '标题堆关键词：平台会判违规，且买家看不懂',
          '详情页只堆参数不讲场景：买家想的是「我用它做什么」',
          '忽视平台规则时效：规则常改，以官方最新公告为准',
        ],
      },
      {
        type: 'template',
        title: '商品卖点提炼',
        items: [
          '谁在用：……（具体到场景，不写「所有人」）',
          '解决什么问题：……（痛点，一句话）',
          '凭什么信：……（材质 / 检测 / 销量 / 评价）',
          '和别家比：……（一句差异点）',
          '下单理由：……（今天买的理由）',
        ],
      },
      {
        type: 'template',
        title: '客服话术骨架',
        items: [
          '先共情：「理解您的着急，我马上帮您看」',
          '给事实：不推诿，说明当前状态与时间点',
          '给方案：能补发 / 能退 / 能改，给具体选项',
          '给承诺：明确下一步与时间，别只说「尽快」',
        ],
      },
    ],
  },

  dev: {
    headline: '研发 · 先搞清问题，再动手写',
    intro: '工程上最贵的错误是「解决了一个不是问题的问题」。',
    cards: [
      {
        type: 'knowledge',
        title: '动手前的三件事',
        items: [
          '复现：能稳定复现，才算找到问题；偶发要先找触发条件',
          '定位边界：二分法缩小范围，比通读代码快得多',
          '确认预期：先写清「正确行为应该是什么」，否则改完也不知道对不对',
        ],
      },
      {
        type: 'pitfall',
        title: '常见坑',
        items: [
          '改了但没验证：只看编译通过就说修好了',
          '凭猜测改代码：一次改多处，最后不知道哪一处生效',
          '忽略环境差异：本地好线上坏，先比对版本与配置',
          '把「看起来对」当「真的对」：边界条件与空值最容易漏',
        ],
      },
      {
        type: 'template',
        title: '问题记录骨架',
        items: [
          '现象：……（可观察到的具体表现）',
          '复现步骤：1)…… 2)…… 3)……',
          '预期行为：……',
          '实际行为：……',
          '已排除：……（避免重复排查）',
          '根因：……（定位后再填）',
        ],
      },
      {
        type: 'knowledge',
        title: '给方案时的规矩',
        items: [
          '说取舍与代价，不只说好处——没有免费的方案',
          '贴可运行的最小片段，不贴大段未验证的伪代码',
          '不确定的接口明确标注「待验证」，不编造 API',
        ],
      },
    ],
  },
}

const FALLBACK_KEY = 'general'

function normalizeLine(value) {
  return String(value == null ? '' : value).trim().slice(0, MAX_LINE)
}

function normalizeCard(card) {
  const src = card && typeof card === 'object' ? card : {}
  const type = CARD_TYPES.includes(src.type) ? src.type : 'knowledge'
  const items = (Array.isArray(src.items) ? src.items : [])
    .map(normalizeLine)
    .filter(Boolean)
    .slice(0, MAX_ITEMS_PER_CARD)
  return {
    type,
    title: String(src.title || '').trim().slice(0, MAX_TITLE) || '未命名',
    items,
    // 可选：这张卡片丢给助手时附带的背景说明（只讲背景，不下命令）
    promptHint: src.promptHint ? String(src.promptHint).trim().slice(0, 400) : '',
  }
}

/**
 * 取某个角色的行业信息包。
 *
 * ⚠️ **永远返回可用结果**：查不到就回退到通用包。
 * 这个函数挡在主界面上（选完角色立刻要展示），
 * 它返回 undefined 会让界面白屏 —— 比「信息不贴切」严重得多。
 *
 * @returns {{roleId: string, headline: string, intro: string, cards: Array, fallback: boolean}}
 */
function profileFor(roleId) {
  const key = String(roleId == null ? '' : roleId).trim()
  const hit = Object.prototype.hasOwnProperty.call(PROFILES, key) ? PROFILES[key] : null
  const src = hit || PROFILES[FALLBACK_KEY]
  const cards = (Array.isArray(src.cards) ? src.cards : []).map(normalizeCard).slice(0, MAX_CARDS)
  // 明确把 fallback 告诉界面：它可以在标题上标一句「（通用）」，让用户知道为什么看到的不是本行业的
  return {
    roleId: hit ? key : FALLBACK_KEY,
    headline: src.headline,
    intro: src.intro,
    cards,
    fallback: !hit,
  }
}

/** 有哪些角色配了信息包 —— 供自检与界面判断用 */
function availableRoleIds() {
  return Object.keys(PROFILES).sort()
}

/** 每个角色的卡片数量概览（自检用，不暴露卡片正文） */
function summary() {
  return availableRoleIds().map((roleId) => ({
    roleId,
    cards: PROFILES[roleId].cards.length,
    types: [...new Set(PROFILES[roleId].cards.map((c) => c.type))].sort(),
  }))
}

module.exports = {
  profileFor,
  availableRoleIds,
  summary,
  CARD_TYPES,
  MAX_CARDS,
  MAX_ITEMS_PER_CARD,
}
