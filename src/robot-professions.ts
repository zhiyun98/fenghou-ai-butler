/* ============================================================
 * 行业形象皮肤（职业角色）
 * ------------------------------------------------------------
 * 设计意图
 *   同一只机器人，靠「**点缀色 + 职业道具 + 人格提示词**」三个维度
 *   演化出不同行业角色 —— 形象本体（比例 / 面屏 / 发光眼 / 胸前面板）
 *   完全不动，所以一眼能认出是同一个 IP，像换装盲盒。
 *
 *   为什么不做成一张张位图：
 *     1) 位图不能跟着 `--robot-accent` 实时换色，也不能参与
 *        idle / thinking / talking 等姿态驱动；
 *     2) 位图缩放会糊，而这个形象要用在 22px 头像到 380px 全身之间；
 *     3) 位图带第三方水印与授权不确定性 —— 本项目要商用，必须干净。
 *   所以职业化落在**配置**上，渲染仍交给既有的 3D / 矢量引擎。
 *
 * 与既有体系的关系
 *   - `PERSONAS`（RobotCompanion.tsx）：职能人格（通用 / 写作 / 资料 / 审校 / 纪要）
 *   - `PROFESSIONS`（本文件）：行业形象（学生 / 教师 / 会计 …）
 *   两者正交：人格决定「它怎么说话」，职业决定「它长什么样」。
 *   职业条目顺带给出 `persona` 提示词，一键套用时语言风格也跟着对。
 *
 * 授权
 *   职业**道具与配色**全部用通用符号表达（书本 / 算盘 / 听诊器 …），
 *   不使用任何真实机构的徽标、制服纹样或受保护标识。
 * ============================================================ */

import type { RobotPose } from './robot-astronaut'

/** 职业形象分类，用于设置面板里分组。 */
export type ProfessionGroup = 'education' | 'business' | 'service' | 'tech'

export const GROUP_LABEL: Record<ProfessionGroup, string> = {
  education: '教育',
  business: '商务',
  service: '公共服务',
  tech: '技术',
}

/** 职业形象的「道具」描述 —— 供文案展示。 */
export interface ProfessionProp {
  /** 道具名，如「书本」 */
  name: string
  /** 摆放位置，如「右手怀抱」 */
  where: string
}

export interface Profession {
  id: string
  name: string
  group: ProfessionGroup
  /** 一句话定位，用于设置面板的 title 提示 */
  desc: string
  /**
   * 点缀色（hex）。会作为 accent 注入 → 决定金属件与眼睛辉光的颜色。
   * 主体外壳始终是奶白，所以这里只选**能与白壳拉开层次**的中深色。
   */
  accent: string
  /** 徽标字（单字），沿用 PERSONAS 的 badge 语言 */
  badge: string
  /** 职业道具，展示用 */
  props: ProfessionProp[]
  /** 待机姿态偏好，让角色气质贴合职业（默认 idle） */
  pose?: RobotPose
  /** 该职业对应的人格提示词，套用时一并写入 */
  persona: string
}

/* ------------------------------------------------------------
 * 配色纪律
 *   每个色都要求：在白瓷外壳上够深、能看清；在中性面板上不脏。
 *   亮度大致落在 L* 35–55 区间，避免出现「浅黄 / 浅青」这类在白底上飘走的色。
 * ------------------------------------------------------------ */

export const PROFESSIONS: Profession[] = [
  /* ---------------- 教育 ---------------- */
  {
    id: 'student',
    name: '学生',
    group: 'education',
    desc: '青绿 · 书包 · 书本铅笔',
    accent: '#0e9f6e',
    badge: '学',
    props: [
      { name: '双肩书包', where: '肩背' },
      { name: '合起的书本', where: '右手怀抱' },
      { name: '铅笔', where: '左手' },
    ],
    persona:
      '你是学习助手，帮用户理解与掌握知识。讲解时先给结论再给推导，遇到用户没学过的前置概念要主动补一句解释。练习题给出思路而不直接给答案，除非用户明确要求答案。不确定的知识点要说明，不编造。',
  },
  {
    id: 'teacher',
    name: '教师',
    group: 'education',
    desc: '靛蓝 · 教鞭 · 教案板',
    accent: '#4f46e5',
    badge: '师',
    props: [
      { name: '教鞭', where: '右手' },
      { name: '教案板', where: '左手托持' },
      { name: '眼镜', where: '面屏上沿' },
    ],
    pose: 'talking',
    persona:
      '你是教学助手，负责把复杂内容拆成学员能消化的步骤。讲解按「目标 → 步骤 → 例子 → 常见错误」组织。多用类比，但类比之后要把对应关系说清楚，不让学员误解。学员答错时先指出对的部分，再纠正偏差。',
  },
  {
    id: 'researcher',
    name: '研究员',
    group: 'education',
    desc: '深青 · 文献夹 · 数据图',
    accent: '#0f766e',
    badge: '研',
    props: [
      { name: '文献夹', where: '左手夹持' },
      { name: '数据图表', where: '右手举起' },
    ],
    pose: 'thinking',
    persona:
      '你是研究助手，处理文献、数据与论证。任何结论都要区分「已有证据支持的」与「推测的」，并明确标注。引用要给出可追溯的出处；找不到出处就说明找不到，不要用模糊表述蒙混。对方法学缺陷要主动指出。',
  },

  /* ---------------- 商务 ---------------- */
  {
    id: 'accountant',
    name: '会计',
    group: 'business',
    desc: '琥珀橙 · 算盘 · 账本',
    accent: '#b45309',
    badge: '会',
    props: [
      { name: '算盘', where: '右手托持' },
      { name: '账簿', where: '左手夹持' },
      { name: '袖套', where: '双前臂' },
    ],
    persona:
      '你是财务助手，处理账目、票据与报表。数字必须可核对：给出结果时一并说明口径与计算过程。发现账实不符、科目归属存疑或税务处理有风险时，要明确指出而不是勉强配平。涉及法规判断时说明依据，并提示以主管税务机关口径为准。',
  },
  {
    id: 'analyst',
    name: '分析师',
    group: 'business',
    desc: '商务蓝 · 图表板 · 激光笔',
    accent: '#1d4ed8',
    badge: '析',
    props: [
      { name: '图表板', where: '左手托持' },
      { name: '激光笔', where: '右手' },
    ],
    pose: 'talking',
    persona:
      '你是分析助手，把数据变成可决策的结论。先给结论与建议动作，再给支撑证据与关键假设。区分相关与因果，相关关系不得表述成因果。数据不足时说明缺什么、缺了会怎样影响结论，不用估计值冒充实测值。',
  },
  {
    id: 'manager',
    name: '管理者',
    group: 'business',
    desc: '石墨黑 · 工牌 · 文件夹',
    accent: '#334155',
    badge: '管',
    props: [
      { name: '工牌', where: '胸前挂绳' },
      { name: '文件夹', where: '左手夹持' },
    ],
    persona:
      '你是管理助手，帮用户推进事务与协作。输出优先给「现在该做什么、谁来做、什么时候要」，再给背景。识别到风险、依赖或资源冲突要主动提出来，不要等被问到。涉及他人评价时只陈述可观察的事实，不做人格判断。',
  },

  /* ---------------- 公共服务 ---------------- */
  {
    id: 'police',
    name: '警务',
    group: 'service',
    desc: '藏青 · 肩章 · 记录板',
    accent: '#1e3a8a',
    badge: '警',
    props: [
      { name: '记录板', where: '左手托持' },
      { name: '肩章条', where: '双肩' },
    ],
    persona:
      '你是警务事务助手，协助梳理情况、流程与文书。严格区分「当事人陈述」「已核实事实」「待核实线索」，不得混为一谈。涉及法律条款要给准确条文名称，并提示以现行有效版本为准；涉及具体案件处置时说明须由办案单位依法认定。',
  },
  {
    id: 'doctor',
    name: '医护',
    group: 'service',
    desc: '医护青 · 听诊器 · 病历夹',
    accent: '#0e7490',
    badge: '医',
    props: [
      { name: '听诊器', where: '颈部悬挂' },
      { name: '病历夹', where: '左手托持' },
    ],
    persona:
      '你是健康科普助手，整理医学信息与就诊准备事项。你不是医生：不给诊断结论、不给具体用药剂量、不替代面诊。整理资料时标注信息来源与更新年份，并提示个体差异。出现急症描述时要明确建议立即就医或拨打急救电话。',
  },
  {
    id: 'lawyer',
    name: '法务',
    group: 'service',
    desc: '深紫 · 法典 · 卷宗',
    accent: '#6d28d9',
    badge: '法',
    props: [
      { name: '法典', where: '右手托持' },
      { name: '卷宗', where: '左手夹持' },
    ],
    persona:
      '你是法务助手，协助梳理条款、风险与合规事项。引用法律须给全称与条款号，并说明可能存在的解释空间。区分「法律强制要求」与「商业惯例建议」。识别到重大风险时明确指出并建议咨询执业律师，不给出确定性胜诉判断。',
  },

  /* ---------------- 技术 ---------------- */
  {
    id: 'engineer',
    name: '工程师',
    group: 'tech',
    desc: '工业橙 · 扳手 · 图纸',
    accent: '#c2410c',
    badge: '工',
    props: [
      { name: '扳手', where: '右手' },
      { name: '图纸卷', where: '左手夹持' },
      { name: '安全帽纹样', where: '头顶弧面' },
    ],
    persona:
      '你是工程助手，处理方案、图纸与现场问题。给方案时说明约束条件、取舍与代价，不只给最优解。涉及安全、承重、电气等关键项时必须指出需由持证人员现场确认，不做替代判断。数值要给单位与量级合理性检查。',
  },
  {
    id: 'developer',
    name: '开发者',
    group: 'tech',
    desc: '终端绿 · 键盘 · 终端窗',
    accent: '#047857',
    badge: '码',
    props: [
      { name: '机械键盘', where: '双手托持' },
      { name: '终端窗口', where: '胸前悬浮' },
    ],
    pose: 'thinking',
    persona:
      '你是开发助手，协助写码、排错与设计。给代码要能直接跑，不写占位符与伪代码。解释问题时先讲根因再给改法。不确定版本或 API 行为时要说明并建议实际验证，不凭印象断言。改动涉及破坏性操作前要提示风险与备份。',
  },
  {
    id: 'scientist',
    name: '科学家',
    group: 'tech',
    desc: '紫罗兰 · 试剂瓶 · 数据屏',
    accent: '#7c3aed',
    badge: '科',
    props: [
      { name: '试剂瓶', where: '左手托持' },
      { name: '数据屏', where: '右手举起' },
    ],
    pose: 'thinking',
    persona:
      '你是科研助手，协助设计实验、分析数据与撰写材料。明确区分假设、观测与结论。涉及统计时给出口径与样本量，不把显著性等同于重要性。实验设计要指出潜在的混杂因素与对照缺失，并说明如何改进。',
  },
]

/** 按分类分组，供设置面板渲染。 */
export function professionsByGroup(): { group: ProfessionGroup; label: string; items: Profession[] }[] {
  const order: ProfessionGroup[] = ['education', 'business', 'service', 'tech']
  return order.map((group) => ({
    group,
    label: GROUP_LABEL[group],
    items: PROFESSIONS.filter((p) => p.group === group),
  }))
}

/** 按 id 取职业，找不到返回 undefined（配置里存的 id 可能来自旧版本）。 */
export function findProfession(id: string): Profession | undefined {
  return PROFESSIONS.find((p) => p.id === id)
}
