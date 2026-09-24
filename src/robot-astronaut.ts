/* ============================================================
 * 小助手形象本体 —— 程序化生成的「宇航员机器人」
 * ------------------------------------------------------------
 * 为什么不再用现成模型：
 *   先前用的是 three.js 官方示例 RobotExpressive —— 那是「低模黄色工业机器人」，
 *   骨架感强、棱角多，无论怎么换材质都读不出「圆润 / 软萌」。形象风格是
 *   模型几何本身决定的，不是材质参数能救的。所以改为**用几何体拼一个**。
 *
 * 风格基准（对齐产品级 3D 吉祥物的通用语言）：
 *   大头小身（chibi 比例）+ 白色磨砂外壳 + 深色玻璃面屏 + 发光竖瞳
 *   + 头顶猫耳 + 胸口面板 —— 圆润、可爱，同时靠发光件和金属件保住科技感。
 *
 * 自建的好处（不只是好看）：
 *   1. 授权完全干净（自己写几何体，零第三方资产）；
 *   2. 不需要内联 618KB 的 base64 模型，产物反而更小；
 *   3. 每个部件都是独立 Object3D ⇒ 眨眼 / 转头 / 挥手 / 倾斜可以直接驱动，
 *      不必依赖模型自带的动画 clip（也没有那些 clip 能用）。
 *
 * 🔴 尺寸语义（RobotAvatar 的取景全靠它，改比例时一起改这里）：
 *   metrics.headBottom / headTop 是「胸像取景」依据；
 *   别再回退到「按包围盒猜头部」—— 那个坑踩过（包围盒上界被耳朵顶高，
 *   胸像取景会怼到胸口）。
 * ============================================================ */

import * as THREE from 'three'
import { RoundedBoxGeometry } from 'three/examples/jsm/geometries/RoundedBoxGeometry.js'

/** 形象的「情绪」状态，由调用方驱动（如 busy=true → thinking）。 */
export type RobotPose =
  /* ---- 情绪态：表达「我现在什么心情」 ---- */
  | 'idle'
  | 'thinking'
  | 'talking'
  | 'greeting'
  | 'happy'
  | 'celebrate'
  | 'deny'
  /* ---- 工作态：表达「我正在干活」 ---- */
  // 与情绪态并列，不再混在一起：风候里形象要能表达 Agent 的执行阶段，
  // 光有「开心/思考」不够 —— 用户看不懂「它到底在不在做事」。
  | 'working'   // 双手在身前操作（处理事务）
  | 'reading'   // 双手持物凑近，低头读资料
  | 'waiting'   // 单手前伸等回执，身体微前倾

/** 取景：头像（只看上半身）还是全身。 */
export type RobotFocus = 'bust' | 'full'

/* ------------------------------------------------------------
 * 一、比例常量（单位任意，相机按 metrics 自适应，改这里就换身形）
 * ------------------------------------------------------------ */

const TORSO_Y = 0.42
const TORSO_R = 0.245
const HEAD_Y = 0.9
const HEAD_R = 0.3
const SHOULDER_X = 0.25
const SHOULDER_Y = 0.1 // 相对躯干中心

export interface RobotMetrics {
  /** 含耳朵的总高 */
  height: number
  /** 脚底 y */
  base: number
  /** 头部区间（胸像取景用） */
  headBottom: number
  headTop: number
  /** 连肩半宽，用来定全息光环的半径 */
  halfWidth: number
  /**
   * 思考全息点亮后的**竖向最高点**（世界 y）。
   * 取景框必须把它算进去，否则 thinking 时头顶特效会顶出画面 / 被裁掉。
   * ⚠️ 它不参与常规 `height` —— 常规高度是「摘掉特效」量的，
   *    因为 idle/happy 等姿态下特效根本不显示，若把它算进总高，
   *    所有姿态的形象都会被无端缩小、推远。
   */
  thinkTop: number
}

export interface RobotRig {
  /** 挂到场景里的根节点（悬浮作用在它身上） */
  group: THREE.Group
  metrics: RobotMetrics
  /** 本实例私有的材质 / 几何体，卸载时统一 dispose（不能跨实例共享） */
  owned: (THREE.Material | THREE.BufferGeometry)[]
  /** 每帧驱动：表情 / 姿态 / 眨眼都在这里 */
  update: (t: number, dt: number, pose: RobotPose) => void
  /** 职业道具挂点（左右手各一）。调用方按职业往里加几何件，用完自行登记回收。 */
  propMounts: { right: THREE.Group; left: THREE.Group }
}

/* ------------------------------------------------------------
 * 二、姿态参数表：一个状态一行，读数就够，不必进 update 里翻 if
 * ------------------------------------------------------------ */
interface PoseCfg {
  /** 悬浮速度 / 幅度 */
  bobSpd: number
  bobAmp: number
  /** 双臂自然张开角（弧度，正值=向外） */
  armSpread: number
  /** 眼睛亮度倍数 */
  glow: number
  /** 眨眼间隔（秒） */
  blinkEvery: number
  /** 头部左右摆幅 / 固定倾斜角 */
  headYaw: number
  headTilt: number
  /** 特殊：举右臂挥手 / 双臂上举 / 左右摇头 */
  wave?: boolean
  armsUp?: boolean
  shake?: boolean
  /** 眼神眯起（思考时用，比单纯的暗更「像在想事」） */
  squint?: number
  /* ---- 工作态专用的三个动作开关 ---- */
  /** 双手在身前操作：双臂内收前伸、高频小幅抖动（像在处理事务） */
  handsWork?: boolean
  /** 低头读资料：头前倾、双手抬起凑近面部 */
  readDown?: boolean
  /** 单手前伸等待：右臂前伸、身体微前倾、节奏放慢 */
  reachOut?: boolean
}

const POSES: Record<RobotPose, PoseCfg> = {
  idle: { bobSpd: 1.3, bobAmp: 0.015, armSpread: 0.1, glow: 1, blinkEvery: 3.4, headYaw: 0.1, headTilt: 0.02 },
  // 思考：动作整体放慢 + 头微歪 + 眼睛半眯半暗，比「静止」更像在琢磨
  thinking: { bobSpd: 0.72, bobAmp: 0.01, armSpread: 0.06, glow: 0.42, blinkEvery: 5.4, headYaw: 0.24, headTilt: -0.15, squint: 0.7 },
  talking: { bobSpd: 2.1, bobAmp: 0.016, armSpread: 0.14, glow: 1.28, blinkEvery: 2.4, headYaw: 0.07, headTilt: 0.03 },
  greeting: { bobSpd: 1.6, bobAmp: 0.018, armSpread: 0.12, glow: 1.2, blinkEvery: 3, headYaw: 0.06, headTilt: 0.05, wave: true },
  happy: { bobSpd: 2.4, bobAmp: 0.022, armSpread: 0.1, glow: 1.5, blinkEvery: 2.6, headYaw: 0.08, headTilt: 0.06, armsUp: true },
  celebrate: { bobSpd: 3, bobAmp: 0.028, armSpread: 0.1, glow: 1.6, blinkEvery: 2.2, headYaw: 0.1, headTilt: 0.04, armsUp: true },
  deny: { bobSpd: 1.2, bobAmp: 0.013, armSpread: 0.22, glow: 1.05, blinkEvery: 3.2, headYaw: 0.05, headTilt: 0, shake: true },

  /* ---- 工作态 ----
   * 与情绪态的区别：**眼睛不跟着情绪走、动作是功能性的**。
   * 亮度统一压在 1.0 附近（不发亮、不庆祝），重心压在「手上在做事」。
   */
  // 处理事务：双臂收在身前小幅高频动，头微低看手，眼睛专注（不眯、不放大）
  working: { bobSpd: 1.1, bobAmp: 0.012, armSpread: 0.18, glow: 1.0, blinkEvery: 3.8, headYaw: 0.06, headTilt: 0.1, handsWork: true },
  // 读资料：双手抬到面前捧住，头前倾更低，眨眼变慢（专注读字）
  reading: { bobSpd: 0.85, bobAmp: 0.009, armSpread: 0.1, glow: 0.95, blinkEvery: 4.6, headYaw: 0.09, headTilt: 0.22, readDown: true },
  // 等回执：右臂前伸递出，身体微前倾、节奏最慢，眼睛保持稳定注视
  waiting: { bobSpd: 0.62, bobAmp: 0.011, armSpread: 0.14, glow: 1.05, blinkEvery: 4.2, headYaw: 0.12, headTilt: 0.04, reachOut: true },
}

/* ------------------------------------------------------------
 * 三、材质：白瓷外壳 / 柔灰内衬 / 主题色金属 / 深色玻璃面屏 / 自发光
 * ------------------------------------------------------------ */

function buildMaterials(accent: THREE.Color) {
  // 白瓷外壳：清漆层给边缘高光，sheen 给一层柔边的「绒感」，
  // 合起来才是「产品渲染」而不是「塑料玩具」。
  const shell = new THREE.MeshPhysicalMaterial({
    color: 0xf4f7fd,
    roughness: 0.3,
    metalness: 0.04,
    clearcoat: 0.9,
    clearcoatRoughness: 0.13,
    envMapIntensity: 1.25,
    sheen: 0.4,
    sheenRoughness: 0.75,
    sheenColor: new THREE.Color(0xdce7ff),
  })
  // 柔灰内衬：面屏边框、胸前面板、背包。纯白会糊成一片，需要一层灰来压出层次。
  const soft = new THREE.MeshStandardMaterial({
    color: 0xd9e1f0,
    roughness: 0.6,
    metalness: 0.06,
    envMapIntensity: 0.95,
  })
  // 主题色金属件：肩甲、腰带、领圈、按钮 —— 科技感主要靠这些色块
  const trim = new THREE.MeshPhysicalMaterial({
    color: accent.clone(),
    roughness: 0.26,
    metalness: 0.42,
    clearcoat: 0.7,
    clearcoatRoughness: 0.17,
    envMapIntensity: 1.45,
  })
  // 面屏：深色玻璃。clearcoat 拉满 + 极低粗糙度 ⇒ 会反射环境，
  // 这一层反射是「屏幕」和「黑塑料」的区别。
  const visor = new THREE.MeshPhysicalMaterial({
    color: 0x0c1523,
    roughness: 0.07,
    metalness: 0.18,
    clearcoat: 1,
    clearcoatRoughness: 0.03,
    envMapIntensity: 1.7,
  })
  // 雾霾蓝结构件：面屏边框、耳机耳罩、耳座。
  // 定稿设计的识别色之一 —— 比纯灰更有身份，又不像主题色那样喧宾夺主，
  // 所以它**不跟 accent 走**：换角色时结构件保持雾霾蓝，只有金属件与发光件变。
  const slate = new THREE.MeshPhysicalMaterial({
    color: 0x7d8ea8,
    roughness: 0.42,
    metalness: 0.16,
    clearcoat: 0.55,
    clearcoatRoughness: 0.24,
    envMapIntensity: 1.15,
  })
  // 次级结构色（深蓝灰）：上臂 / 大腿的套环、靴头、背包主体、腹部面板。
  // 为什么必须有：全身只有一种奶白 ⇒ 渲染出来是一坨白，看不出部件分段
  // （用户直接反馈「身体太单调」）。用一个**中低明度的冷灰**去切，
  // 既保住「白瓷主调」，又把四肢的关节、躯干的分区读出来。
  // 它比 slate（雾霾蓝 0x7d8ea8）更深、更中性，两者分工：
  //   steel = 大面积次级面（有体积感），slate = 细结构件的身份色（面屏边框、耳机）。
  const steel = new THREE.MeshPhysicalMaterial({
    color: 0x5c6b82,
    roughness: 0.44,
    metalness: 0.22,
    clearcoat: 0.5,
    clearcoatRoughness: 0.28,
    envMapIntensity: 1.1,
  })
  // 哑光深色面板：腹部 / 背包内衬。比 steel 更暗、几乎不反光，
  // 给「白壳 → 灰件 → 深色块」凑出三级明度，白瓷才不会糊成一片。
  const panelDark = new THREE.MeshStandardMaterial({
    color: 0x39465c,
    roughness: 0.72,
    metalness: 0.14,
    envMapIntensity: 0.85,
  })
  // 发光件：眼睛、耳机光环、能量核心。toneMapped=false 让它不被 ACES 压暗，
  // 才能真的「亮」起来（否则只是浅色块）。
  const glow = new THREE.MeshStandardMaterial({
    color: accent.clone().lerp(new THREE.Color(0xffffff), 0.3),
    emissive: accent.clone(),
    emissiveIntensity: 1.9,
    roughness: 0.35,
    metalness: 0,
    toneMapped: false,
  })
  return { shell, soft, trim, slate, steel, panelDark, visor, glow }
}

/* ------------------------------------------------------------
 * 四、拼装
 * ------------------------------------------------------------ */

export function buildAstronaut(accentHex: string): RobotRig {
  const accent = new THREE.Color(accentHex)
  const M = buildMaterials(accent)
  const owned: (THREE.Material | THREE.BufferGeometry)[] = [M.shell, M.soft, M.trim, M.slate, M.steel, M.panelDark, M.visor, M.glow]

  /** 建几何体：自动登记，卸载时统一回收 */
  const G = <T extends THREE.BufferGeometry>(geo: T): T => {
    owned.push(geo)
    return geo
  }
  const mesh = (geo: THREE.BufferGeometry, mat: THREE.Material, pos?: [number, number, number]) => {
    const m = new THREE.Mesh(geo, mat)
    if (pos) m.position.set(pos[0], pos[1], pos[2])
    return m
  }
  /** 球：低模圆球的段数够用就好（每实例几十个网格，段数会乘起来） */
  const ball = (r: number, seg = 20) => G(new THREE.SphereGeometry(r, seg, Math.round(seg * 0.66)))

  /** 独立的发光材质：眼睛 / 核心环 / 耳机环亮度各自呼吸，必须拆成不同实例。
   *  早期是共用一份 M.glow —— 三处每帧各写一次 emissiveIntensity，同属一个对象，
   *  必然「后写的覆盖前面的」，等于只有最后那处生效（看起来像坏了）。
   *  改成 clone：各部件互不干扰，dispose 也已被 owned 收录。 */
  const glowMat = () => {
    const m = M.glow.clone()
    owned.push(m)
    return m
  }

  /** 眼睛通道材质：眼睛竖瞳 + 胸口指示灯共用（语义相同 ⇒ 同步呼吸）。
   *  在 build 早期就建好，因为胸口指示灯比头部先拼装。 */
  const eyeMat = glowMat()

  const root = new THREE.Group()

  /* ---------- 腿脚（不参与上半身摆动，固定在 root 上） ---------- */
  for (const sx of [-1, 1]) {
    const leg = mesh(G(new THREE.CapsuleGeometry(0.072, 0.1, 4, 14)), M.shell, [sx * 0.115, 0.2, 0])
    root.add(leg)
    // 大腿中段一圈深蓝灰套环：把「腿」切成上下两节，白壳才有分段读感
    const thighRing = mesh(G(new THREE.TorusGeometry(0.074, 0.016, 8, 22)), M.steel, [sx * 0.115, 0.215, 0])
    thighRing.rotation.x = Math.PI / 2
    root.add(thighRing)
    // 膝关节：一颗深色小球，四肢的转折点（也让腿不是一根直筒）
    root.add(mesh(ball(0.058, 14), M.steel, [sx * 0.115, 0.135, 0]))
    // 靴子：扁球，前端略长，才有「鞋」的读感
    const boot = mesh(ball(0.1), M.shell, [sx * 0.115, 0.072, 0.022])
    boot.scale.set(1, 0.72, 1.3)
    root.add(boot)
    // 鞋头深色块：靴子前段压深，脚才不是一颗白球
    const toe = mesh(ball(0.072, 16), M.steel, [sx * 0.115, 0.062, 0.085])
    toe.scale.set(0.92, 0.6, 0.86)
    root.add(toe)
    // 鞋底一圈主题色，很便宜但让脚「落地」
    const sole = mesh(G(new THREE.TorusGeometry(0.082, 0.012, 8, 20)), M.trim, [sx * 0.115, 0.012, 0.03])
    sole.rotation.x = Math.PI / 2
    sole.scale.set(1, 1.25, 1)
    root.add(sole)
  }

  /* ---------- 躯干 ---------- */
  const torso = new THREE.Group()
  torso.position.y = TORSO_Y
  root.add(torso)

  const body = mesh(ball(TORSO_R, 28), M.shell)
  body.scale.set(1, 1.1, 0.9) // 蛋形，比正球更「软」
  torso.add(body)

  /* ---------- 胸口纵向布局（面板 / 指示灯 / 能量核心）----------
   * 三件东西共用胸口这条中轴线，位置必须互斥 —— 早期各自拍了个 y
   * （panel 0.055 / lamp -0.015 / core -0.115），结果 core 和 lamp 的区间
   * 相互压叠、core 又被腰带切过，渲染出来是一团纠缠的环。
   * 现在改成：自上而下给定 y，段与段留出 >= 0.022 的净空（写明在下面）。
   *
   * z 的取法同理不能拍脑袋：躯干是「球 R=0.245 再 scale(1,1.1,0.9)」的蛋形，
   * 每个高度处的表面 z 要用 surfaceZ(y) 算，否则发光件会陷进壳里
   * （曾把核心放在 z=0.196，而 y=-0.115 处表面已经是 0.199 ⇒ 整圈被吞掉）。
   */
  // 蛋形躯干在任意高度 y 处的表面 z
  const surfaceZ = (y: number) =>
    TORSO_R * 0.9 * Math.sqrt(Math.max(0, 1 - (y / (TORSO_R * 1.1)) ** 2))

  // 自上而下：面板 → 指示灯 → 能量核心，各自的 y 与净空如下
  const PANEL_Y = 0.072 // 面板半高 0.0625 ⇒ 占 0.0095…0.1345
  const LAMP_Y = -0.012 // 指示灯半高 0.009  ⇒ 占 -0.021…-0.003（与面板净空 0.030）
  const CORE_Y = -0.098 // 核心底座外半径 0.06 ⇒ 占 -0.158…-0.038（与指示灯净空 0.017）

  // 胸前面板（圆角盒）+ 三颗主题色按钮
  const panel = mesh(G(new RoundedBoxGeometry(0.19, 0.125, 0.055, 3, 0.028)), M.soft, [0, PANEL_Y, surfaceZ(PANEL_Y) - 0.01])
  torso.add(panel)
  for (let i = -1; i <= 1; i++) {
    const dot = mesh(G(new THREE.CylinderGeometry(0.017, 0.017, 0.02, 14)), M.trim, [i * 0.048, PANEL_Y, surfaceZ(PANEL_Y) + 0.02])
    dot.rotation.x = Math.PI / 2
    torso.add(dot)
  }
  // 面板下方一条指示灯：面板与核心之间的一颗「心跳点」
  const lamp = mesh(G(new THREE.CapsuleGeometry(0.012, 0.07, 3, 10)), eyeMat, [0, LAMP_Y, surfaceZ(LAMP_Y) - 0.006])
  lamp.rotation.z = Math.PI / 2
  torso.add(lamp)

  /* ---------- 能量核心（定稿设计的视觉锚点） ----------
   * 原设计胸口只有一块面板，比较「仪表」；定稿在面板下方加了一个
   * 同心环结构的发光核心，这是角色最抓眼的一处 —— 也让「运转中」
   * 有了可视载体（update 里跟着姿态做呼吸/加速）。
   *
   * 放在面板下方而不是盖住面板：面板承担信息（三颗按钮），
   * 核心承担情绪（它在动），两者叠在一起会互相干扰。
   */
  const coreRings: THREE.Mesh[] = []
  const CORE_SURFACE_Z = surfaceZ(CORE_Y) // 该高度的壳面，发光件以此往外推
  // 两层同心环 + 中心实心点，越大越暗，做出「光从中心往外衰减」的层次
  const ringSpecs: [number, number][] = [
    [0.062, 0.009],
    [0.042, 0.008],
  ]
  for (const [r, tube] of ringSpecs) {
    // 向外推 tube 的 0.55 ⇒ 环整圈露出壳面，又不会显得浮空
    const z = CORE_SURFACE_Z + tube * 0.55
    const rg = mesh(G(new THREE.TorusGeometry(r, tube, 10, 34)), glowMat(), [0, CORE_Y, z])
    torso.add(rg)
    coreRings.push(rg)
  }
  // 中心核心：小球，最亮（略微再前一点点，做出层次）
  torso.add(mesh(ball(0.024, 18), glowMat(), [0, CORE_Y, CORE_SURFACE_Z + 0.014]))
  // 核心外圈一圈雾霾蓝底座，把发光件「装」在胸口上而不是浮着
  // （底座半径 0.06 < 外环 0.062，半嵌进壳面 —— 形成「环嵌在槽里」的装配感）
  const coreBase = mesh(G(new THREE.TorusGeometry(0.06, 0.014, 10, 34)), M.slate, [0, CORE_Y, CORE_SURFACE_Z + 0.002])
  torso.add(coreBase)

  // 腰带（下移到核心之下，避免横切核心；核心底部 -0.158，腰带顶 -0.159）
  const belt = mesh(G(new THREE.TorusGeometry(TORSO_R * 0.94, 0.016, 10, 40)), M.trim, [0, -0.175, 0])
  belt.rotation.x = Math.PI / 2
  belt.scale.set(1, 0.9, 1)
  torso.add(belt)

  // 下腹深色块：蛋形躯干最下沿压一层深蓝灰，做出「上身白壳 + 下身深色」的明度分层。
  // 位置贴着蛋底（躯干 y 最小值 ≈ -TORSO_R*1.1），用压扁的球做出包住底部的碗形。
  // ⚠️ 收着点：y 压得太高会让白壳中间凭空多一道横带（试过 0.42 的 Y 缩放 + 高一点的中心，
  //    正面看像肚子上勒了条深色腰带），现在只包最下面一小圈。
  const belly = mesh(ball(TORSO_R * 0.9, 26), M.steel, [0, -0.09, 0])
  belly.scale.set(0.99, 0.3, 0.89)
  torso.add(belly)

  // 领圈（把头和身体的分界交代清楚）
  const collar = mesh(G(new THREE.TorusGeometry(0.115, 0.03, 10, 28)), M.trim, [0, 0.238, 0])
  collar.rotation.x = Math.PI / 2
  torso.add(collar)

  // 背包 + 两个推进器口（正面看不见，但从侧面 / 转起来时有信息量）
  const pack = mesh(G(new RoundedBoxGeometry(0.27, 0.29, 0.13, 3, 0.05)), M.steel, [0, 0.055, -0.198])
  torso.add(pack)
  // 背包中缝：一条竖的深色压条，让背包不是一个平盒子
  const packSeam = mesh(G(new RoundedBoxGeometry(0.05, 0.22, 0.02, 2, 0.008)), M.panelDark, [0, 0.055, -0.262])
  torso.add(packSeam)
  for (const sx of [-1, 1]) {
    const thr = mesh(G(new THREE.CylinderGeometry(0.032, 0.038, 0.05, 16)), M.trim, [sx * 0.078, -0.075, -0.245])
    thr.rotation.x = Math.PI / 2
    torso.add(thr)
  }

  /* ---------- 手臂（肩关节是 pivot，挥手 / 举手都靠它） ---------- */
  const armL = new THREE.Group()
  const armR = new THREE.Group()
  for (const [sx, pivot] of [[-1, armL], [1, armR]] as const) {
    // 肩甲不跟着手臂转，留在躯干上，抬手时才不会露缝
    const pad = mesh(ball(0.088, 18), M.shell, [sx * SHOULDER_X, SHOULDER_Y, 0])
    torso.add(pad)
    const cap = mesh(G(new THREE.SphereGeometry(0.05, 16, 12, 0, Math.PI * 2, 0, Math.PI * 0.5)), M.trim, [sx * SHOULDER_X, SHOULDER_Y + 0.03, 0])
    torso.add(cap)

    pivot.position.set(sx * SHOULDER_X, SHOULDER_Y, 0)
    pivot.add(mesh(G(new THREE.CapsuleGeometry(0.055, 0.13, 4, 14)), M.shell, [0, -0.11, 0]))
    // 上臂中段一圈深蓝灰套环：手臂分段（跟大腿同一个语言）
    const armRing = mesh(G(new THREE.TorusGeometry(0.058, 0.013, 8, 20)), M.steel, [0, -0.108, 0])
    armRing.rotation.x = Math.PI / 2
    pivot.add(armRing)
    // 肘部深色关节球
    pivot.add(mesh(ball(0.05, 14), M.steel, [0, -0.163, 0]))
    // 手（拳）：深蓝灰手套色，跟白手臂拉开
    pivot.add(mesh(ball(0.07, 18), M.steel, [0, -0.212, 0]))
    torso.add(pivot)
  }

  /* ---------- 头 ---------- */
  const head = new THREE.Group()
  head.position.y = HEAD_Y - TORSO_Y
  torso.add(head)

  head.add(mesh(ball(HEAD_R, 36), M.shell))

  // 头盔后脑一条深蓝灰包片：白头盔从后侧看也是一个纯白球，
  // 有了这片之后「前白（壳）+ 后深（背壳）」有了方向性，转头时读得出来。
  // 🔴 phiStart=π / phiLength=π 才是「后半球」。
  //    three 的 phi 是**绕 Y 轴的水平角**，从 +Z（正面）起往 +X 转：
  //      phiStart=π/2, len=π  → x[0,1]     （只包右半，正面会出现一道深色竖带）
  //      phiStart=π,   len=π  → x[-1,1] z[-1,0]（正好后脑，这才是要的）
  //    第一版写成 π/2，实测截图正面正中一条深灰竖条，就是这里错了。
  const skullCap = mesh(G(new THREE.SphereGeometry(HEAD_R + 0.002, 30, 22, Math.PI, Math.PI)), M.steel)
  head.add(skullCap)

  // 面屏：球面片（不是平面贴片——平面会因为曲面头盔穿帮）
  const visorGeo = G(new THREE.SphereGeometry(HEAD_R + 0.005, 48, 34, Math.PI / 2 - 1.05, 2.1, 0.86, 1.12))
  head.add(mesh(visorGeo, M.visor))
  // 面屏外一圈**雾霾蓝**边框（不是柔灰）—— 定稿把结构件定为雾霾蓝，
  // 这一圈是正面第一眼能看到的身份色，所以单独用了 slate 材质。
  // 半径比面屏低 2.5mm，从正面看就是一条干净的边。
  head.add(mesh(G(new THREE.SphereGeometry(HEAD_R + 0.0025, 48, 34, Math.PI / 2 - 1.19, 2.38, 0.77, 1.3)), M.slate))

  // 眼睛：发光竖条。位置贴着面屏内表面（不能穿出去）。
  // 材质用前面建好的 eyeMat（与胸口指示灯同源），三处发光件因此各有独立通道：
  // eyeMat=眼神、coreRings=能量核心、podMat=耳机灯环。
  const eyeGeo = G(new THREE.CapsuleGeometry(0.026, 0.088, 4, 16))
  const eyes: THREE.Mesh[] = []
  for (const sx of [-1, 1]) {
    const eye = mesh(eyeGeo, eyeMat, [sx * 0.084, 0.045, 0.271])
    head.add(eye)
    eyes.push(eye)
  }

  /* ---------- 头戴式耳机（定稿设计的核心识别符号） ----------
   * 取代了原来的「猫耳 + 斜插天线」。
   * 为什么耳机更合适：这是「助手」而不是「宠物」——戴耳机 = 接收指令，
   * 与产品的语音/对话语义直接对齐；同时头和耳机有明确的装配关系，
   * 比悬空的天线更像一件产品。
   *
   * 结构：头梁（跨头顶的环）+ 双侧耳罩（圆润外壳）+ 耳罩外侧发光环。
   * 头梁用 TorusGeometry 的一段圆弧，贴在头盔半径外侧一点点，
   * 弧度与原设计头顶圆面自然贴合，不打孔、不穿帮。
   */
  const BAND_R = HEAD_R + 0.022 // 头梁半径：贴着头皮外一点点
  const bandGeo = G(new THREE.TorusGeometry(BAND_R, 0.021, 10, 48, Math.PI))
  const band = mesh(bandGeo, M.shell)
  // 🔴 不要转 X 轴！TorusGeometry 的半环（arc=PI）本来就长在 XY 平面的上半，
  //    identity 朝向下世界坐标为 x∈±0.322 / y∈0…0.322 / z∈±0.021 ——
  //    正好是「从左耳跨过头顶到右耳」的那道梁。
  //    曾经写了 band.rotation.x = -PI/2：那会把弧面平放进程赤道面
  //    （y 只剩 ±0.02、z 变成 ±0.343），头顶什么都没有 ——
  //    画面上只剩侧面一个小凸点，实测截图才发现（探针数据见仓库记录）。
  head.add(band)
  // 头梁顶部一条雾霾蓝饰条：纯白圆环在头顶容易读成「光环」，
  // 加这一条立刻变成「耳机梁」（产品细节，也是身份色露出位）。
  // 同理不转 X 轴，只绕 Z 把一段弧挪到头顶正中。
  const bandTrim = mesh(G(new THREE.TorusGeometry(BAND_R + 0.006, 0.012, 8, 48, Math.PI * 0.62)), M.slate)
  bandTrim.rotation.z = Math.PI * 0.19
  head.add(bandTrim)

  // 耳罩外侧的发光环：两侧是一副耳机 ⇒ 共用一个材质（podMat）同步呼吸，
  // 分开会读成「有一只坏了」。亮度在 update 里按姿态驱动。
  const podMat = glowMat()
  // 耳位中心：比头盔赤道略低一点点（戴耳机是罩在「耳朵」上，不是头顶）
  const EAR_Y = -0.055
  // 该高度处头盔表面半径：√(R² − y²)。用它把耳罩「坐」在球面上，
  // 而不是拿赤道半径 0.3 硬套 —— 否则耳罩会往球里陷。
  const shellAtEar = Math.sqrt(HEAD_R * HEAD_R - EAR_Y * EAR_Y) // ≈ 0.295
  for (const sx of [-1, 1]) {
    // 耳罩本体：压扁的球。中心放在球面外侧 shellAtEar + 0.022，
    // X 向压到 0.5 ⇒ 半厚 0.05，外沿到 ~0.37，正面能读出一个清晰的「耳罩鼓包」。
    // 早期放在 HEAD_R-0.035=0.265 且 X 只压到 0.62：大部分埋进头盔，
    // 外面只露 3cm 不到的一个小凸点 —— 截图上一眼看不出是耳机。
    const pod = mesh(ball(0.104, 20), M.shell, [sx * (shellAtEar + 0.022), EAR_Y, 0])
    pod.scale.set(0.5, 1.0, 1.0)
    head.add(pod)
    // 耳罩内侧衬垫：雾霾蓝，给它一层结构分层（紧贴外壳内缘，露出的一圈是深色）
    const pad = mesh(ball(0.078, 16), M.slate, [sx * (shellAtEar + 0.012), EAR_Y, 0])
    pad.scale.set(0.4, 0.9, 0.9)
    head.add(pad)
    // 发光环：装在耳罩最外侧，跟主题色走 —— 这是「戴上耳机在工作」的信号灯
    const ring = mesh(G(new THREE.TorusGeometry(0.056, 0.012, 8, 26)), podMat, [sx * (shellAtEar + 0.072), EAR_Y, 0])
    ring.rotation.y = Math.PI / 2
    head.add(ring)
  }

  /* ---------- 思考全息（thinking 专属特效） ----------
   * 需求：思考时要「有特效」，而不是只把动作放慢。
   * 做法：头顶悬一组全息构件 —— 两层交叉倾斜的轨道环 + 五颗沿轨道运行的数据点。
   * 为什么挂在 root 而不是 head：头顶特效要悬在**世界坐标的头顶上方**，
   * 若挂在 head 上，机器人一转头特效就跟着甩，读起来是「贴在脸上的贴纸」。
   *
   * 默认 visible=false：只有 thinking 姿态才点亮（见 update）。
   * 这样 idle / happy 等姿态下它完全不参与渲染，不增加视觉噪音。
   */
  const thinkGroup = new THREE.Group()
  thinkGroup.visible = false
  root.add(thinkGroup)
  // 悬在头盔顶上方：留出「头顶到特效」的呼吸距离，太近会撞头梁，太远会飘出取景框
  const THINK_Y = HEAD_Y + HEAD_R + 0.13
  thinkGroup.position.set(0, THINK_Y, 0)

  const thinkMat = glowMat() // 独立材质：亮度要跟姿态走，不能和眼睛/核心抢
  const thinkRings: THREE.Mesh[] = []
  /** 每层轨道的倾角（绕 X）。数据点要沿**同一倾角**的平面运行，
   *  否则点会脱离环面、读起来像「散落的飘点」而不是「沿轨道转的数据」。 */
  const thinkRingTilts: number[] = []
  const thinkRingSpecs: [number, number][] = [
    [0.185, 0.0095],
    [0.128, 0.0075],
  ]
  for (const [r, tube] of thinkRingSpecs) {
    const rg = mesh(G(new THREE.TorusGeometry(r, tube, 8, 48)), thinkMat)
    // 上层环向前倾、下层向后倾 ⇒ 读起来是「两条交叉轨道」而不是「两个平躺呼啦圈」
    const tilt = Math.PI / 2 + 0.42 * (thinkRings.length === 0 ? 1 : -1)
    rg.rotation.x = tilt
    thinkGroup.add(rg)
    thinkRings.push(rg)
    thinkRingTilts.push(tilt)
  }
  /* 数据点：给轨道一点「正在计算」的信息量。
   * 结构：每颗点 = 一个空 Group（负责定位到轨道上）+ 实心核 + 外层晕，
   *   - 核用高亮自发光（小、亮、实在），晕用半透明加色（大、柔、扩散）
   *   - 只有核的球在浅背景上太容易被曝光吃掉，加晕后才有「光点」的读感。
   *
   * ⚠️ 每颗点**各建独立材质** —— 它们要各自错相呼吸；
   *    共用一份的话每帧多次 emissiveIntensity 写入会互相覆盖（跟眼睛/核心那次同一个坑）。
   *
   * 轨道贴合：以环的**局部 XY 平面**取点，再整体套上该环的 rotation.x，
   *  这样点必然落在环上（而不是额外维护一套坐标公式）。
   */
  /* 数据点专属材质：必须比通用 glow 更「白」。
   * ⚠️ 坑：M.glow 的 color 是 accent 混白 30%、emissive 是纯 accent，
   *    在浅灰白背景上自发光后仍是淡蓝 —— 对比度极低，肉眼几乎看不见
   *    （实测第一版 4 颗点完全糊在背景里）。且 toneMapped:false 让它跳过
   *    色调映射，亮度上限被 emissive 色本身锁死。
   *    解法：核用「白得接近纯白」的颜色 + accent 做 emissive，肉眼才抓得住。
   */
  const dotMat = (isHalo: boolean) => {
    const m = new THREE.MeshStandardMaterial({
      color: new THREE.Color(0xffffff),
      emissive: accent.clone().lerp(new THREE.Color(0xffffff), 0.45),
      emissiveIntensity: isHalo ? 2.2 : 3.4,
      roughness: 0.3,
      metalness: 0,
      toneMapped: false,
      transparent: isHalo,
      opacity: isHalo ? 0.42 : 1,
      depthWrite: !isHalo,
    })
    if (isHalo) m.blending = THREE.AdditiveBlending
    owned.push(m)
    return m
  }
  const thinkDots: THREE.Group[] = []
  const thinkDotCores: THREE.Mesh[] = []
  const thinkDotHalos: THREE.Mesh[] = []
  for (let i = 0; i < 5; i++) {
    const holder = new THREE.Group()
    const core = mesh(ball(0.032, 12), dotMat(false))
    holder.add(core)
    // 外层晕：半透明加色球，把光点「撑开」一圈
    const halo = mesh(ball(0.07, 12), dotMat(true))
    holder.add(halo)
    thinkGroup.add(holder)
    thinkDots.push(holder)
    thinkDotCores.push(core)
    thinkDotHalos.push(halo)
  }

  /* ---------- 职业道具挂点 ----------
   * 挂点是个空 Group，由调用方（RobotAvatar → robot-props）按职业往里塞几何件。
   * 为什么不在本文件里写 12 套道具：那会让「形象本体」和「行业装扮」耦合死，
   * 加一个职业就要改核心建模文件。挂点把两者解耦：本体只暴露位置，装什么由配置决定。
   * 两个挂点分别给「右手」「左手」，挂在手臂 pivot 下 ⇒ 挥手时道具跟着手走。
   *
   * 位置纪律：手（拳）在 pivot 局部是 (0, -0.212, 0)、半径 0.07。
   * 挂点取手心偏前一点 (0, -0.212, 0.055)，道具的「握持原点」就在手心。
   * 曾写在 (0, -0.26, 0.04)：比手低了近 5cm，道具整个垂在手下、和手脱节
   * （教师教鞭看起来像浮在手边一根棍，实测截图发现）。
   */
  const propMountR = new THREE.Group()
  armR.add(propMountR)
  propMountR.position.set(0, -0.212, 0.055)
  const propMountL = new THREE.Group()
  armL.add(propMountL)
  propMountL.position.set(0, -0.212, 0.055)

  /* ---------- 度量（取景依据，不许再猜包围盒） ----------
   * ⚠️ 量之前必须把「头顶思考特效」摘出去。
   *    Box3.setFromObject 会遍历**所有**子节点，不看 visible ——
   *    思考全息悬在头顶上方 0.18，若被算进去，height 会被凭空拉高，
   *    全身取景就会整体缩小、机器人被推远（正是「按包围盒猜」那个老坑的变体）。
   */
  thinkGroup.removeFromParent()
  root.updateMatrixWorld(true)
  const box = new THREE.Box3().setFromObject(root)
  const metrics: RobotMetrics = {
    height: Math.max(box.max.y - box.min.y, 0.001),
    base: box.min.y,
    headBottom: HEAD_Y - HEAD_R,
    headTop: HEAD_Y + HEAD_R,
    halfWidth: Math.max(box.max.x - box.min.x, box.max.z - box.min.z) / 2,
    // 思考全息最高点：手动推公式而不是再量一次包围盒。
    // 最外层的点是「外层环半径 × 1.02 + 核半径」，再叠上 thinkGroup 的挂点高度。
    // 用公式的原因：此刻 thinkGroup 还没被 update 驱动过，量包围盒拿到的是初始位姿，
    // 而数据点会沿倾斜轨道跑到比初始位置更高的地方 —— 会低估。
    thinkTop: 0,
  }
  // 外层环上最高的点：环在局部 XY 平面取点后套 rotation.x 倾角，
  // y 分量 = sin(a)·rad·cos(tilt) 最大也就是 rad（倾角不缩放半径），
  // 再算上环管粗细与数据点的核半径。
  {
    const outerR = thinkRingSpecs[0][0]
    const outerTube = thinkRingSpecs[0][1]
    metrics.thinkTop = THINK_Y + outerR * 1.02 + outerTube + 0.032
  }
  root.add(thinkGroup) // 量完挂回去

  /* ---------- 每帧驱动 ---------- */
  let blinkClock = 0
  /** 思考全息的淡入淡出进度（0..1）。声明在 update 外，跨帧累积。 */
  let thinkK = 0

  const update = (t: number, dt: number, pose: RobotPose) => {
    const cfg = POSES[pose] ?? POSES.idle

    // 悬浮呼吸
    root.position.y = Math.sin(t * cfg.bobSpd) * cfg.bobAmp

    // 上半身轻摆（腿不动 ⇒ 读起来是「站着晃」，不是整体平移）
    /* 前倾：waiting 用身体前倾强化「探出去等」的姿态；
     * 用 torso.rotation.x 而不是 root —— root 转了腿会跟着倒，读起来像要摔倒。 */
    const lean = cfg.reachOut ? 0.09 : cfg.readDown ? 0.05 : 0
    torso.rotation.x = lean
    torso.rotation.z = Math.sin(t * 0.62) * 0.018
    torso.rotation.y = Math.sin(t * 0.45) * 0.05

    // 手臂
    const waveK = cfg.wave ? Math.sin(t * 7.5) * 0.22 : 0
    if (cfg.handsWork) {
      /* 双臂收在身前「操作」：z 轴内收（贴向中轴）+ x 轴前伸（把手摆到身前），
       * 再加一个高频小幅抖动 —— 抖动是「正在处理」的关键信号，
       * 只摆姿势不抖会读成「手放在那里发呆」。左右相位错开，避免机械同步。 */
      const jit = (p: number) => Math.sin(t * 9.5 + p) * 0.055 + Math.sin(t * 15.3 + p) * 0.022
      armL.rotation.z = -(0.55) + jit(0)
      armR.rotation.z = 0.55 + jit(1.7)
      armL.rotation.x = -0.62 + jit(0.9)
      armR.rotation.x = -0.62 + jit(2.6)
      armL.rotation.y = 0.18
      armR.rotation.y = -0.18
    } else if (cfg.readDown) {
      /* 双手抬到面前捧住资料：z 内收更多（几乎并拢）+ x 大幅前伸上抬，
       * 让手落在「头前下方」的阅读位。比 working 稳，不抖 —— 读东西不该抖。 */
      const hold = Math.sin(t * 1.15) * 0.018
      armL.rotation.z = -0.38
      armR.rotation.z = 0.38
      armL.rotation.x = -1.16 + hold
      armR.rotation.x = -1.16 - hold
      armL.rotation.y = 0.3
      armR.rotation.y = -0.3
    } else if (cfg.reachOut) {
      /* 右手前伸递出、左手垂放：一伸一收的对比让「等待」有方向感 ——
       * 双手都伸会像拥抱，都放会像发呆。前伸幅度用慢速正弦微调，
       * 像「手在轻轻试探着往前」而不是僵在半空。 */
      const reach = Math.sin(t * 0.9) * 0.09
      armR.rotation.z = 0.32
      armR.rotation.x = -1.38 + reach
      armR.rotation.y = -0.22
      armL.rotation.z = -cfg.armSpread - Math.sin(t * 1.0) * 0.025
      armL.rotation.x = Math.sin(t * 1.0) * 0.04
    } else if (cfg.armsUp) {
      // 双臂上举，带一点不同步，避免像两根杆子
      armL.rotation.z = -(2.0 + Math.sin(t * 3.1) * 0.1)
      armR.rotation.z = 2.0 + Math.sin(t * 3.1 + 0.5) * 0.1
      armL.rotation.x = -0.12
      armR.rotation.x = -0.12
    } else if (cfg.wave) {
      armR.rotation.z = 2.25 + waveK
      armR.rotation.x = -0.18
      armL.rotation.z = -cfg.armSpread
      armL.rotation.x = Math.sin(t * 1.1) * 0.05
    } else {
      // 待机时手臂微微前后荡，比完全静止有生气
      armL.rotation.z = -cfg.armSpread - Math.sin(t * 1.05) * 0.03
      armR.rotation.z = cfg.armSpread + Math.sin(t * 1.05 + 0.4) * 0.03
      armL.rotation.x = Math.sin(t * 1.05) * 0.06
      armR.rotation.x = Math.sin(t * 1.05 + 0.4) * 0.06
    }

    // 头：摇头 / 缓慢环视 / 固定歪头
    if (cfg.shake) head.rotation.y = Math.sin(t * 6.5) * 0.36
    else head.rotation.y = Math.sin(t * 0.53) * cfg.headYaw
    head.rotation.z = cfg.headTilt + Math.sin(t * 0.41) * 0.022
    /* 低头：reading 要真的「看手里」，x 轴前倾必须够大（0.2 rad 以下基本看不出低头）。
     * working 用一半幅度（瞟一眼手），reading 给足。 */
    const downBase = cfg.readDown ? Math.sin(t * 0.7) * 0.05 : 0
    const lookDown = cfg.readDown ? 0.3 : cfg.handsWork ? 0.16 : 0
    head.rotation.x = lookDown + downBase + Math.sin(t * 0.37) * 0.03

    // 眨眼：前 0.16s 走一个「合 → 开」的三角包络
    blinkClock += dt
    const ph = blinkClock % cfg.blinkEvery
    let k = 1
    if (ph < 0.16) k = 0.1 + 0.9 * Math.abs(1 - (ph / 0.16) * 2)
    if (cfg.squint) k *= cfg.squint
    eyes[0].scale.y = k
    eyes[1].scale.y = k

    // 眼睛亮度呼吸（配 squint 用，思考时明显变暗）
    eyeMat.emissiveIntensity = cfg.glow * (0.9 + Math.sin(t * 3.1) * 0.1)

    /* ---------- 能量核心 · 耳机灯环的呼吸 ----------
     * 三处发光件是三条独立通道（eyeMat / coreRings / podMat），节奏各不相同：
     *   眼睛       = 「我在看着你」：跟眨眼、squint 走（上面已驱动）；
     *   能量核心   = 引擎转速：thinking 慢而深、talking/happy 快而亮；
     *   耳机灯环   = 信号灯：跟姿态亮度，但相位错开，避免整机一起闪。
     * 都只依赖 cfg.glow / cfg.bobSpd 这两个已有的姿态参数 ⇒
     * 以后改姿态表，新部件自动跟着变，不用再来动 update。
     */
    // 核心：转速由 bobSpd 派生（姿态越快 ⇒ 核心越快）
    const coreSpd = 1.6 + cfg.bobSpd * 0.9
    const coreK = 0.82 + Math.sin(t * coreSpd) * 0.18
    for (let i = 0; i < coreRings.length; i++) {
      // 两层环反相：外环亮时内环暗，读起来是「能量在环之间流动」
      const phase = i === 0 ? 1 : -1
      const k = 1 + phase * (coreK - 1)
      const ring = coreRings[i]
      ring.scale.setScalar(1 + (k - 1) * 0.5)
      // 两环反向自转，慢速，纯装饰但让「核心」有机械感
      ring.rotation.z = t * (0.22 + i * 0.1) * (i % 2 === 0 ? 1 : -1)
      ;(ring.material as THREE.MeshStandardMaterial).emissiveIntensity = cfg.glow * 1.6 * k
    }
    // 耳罩灯环：慢一档、相位错开，像「呼吸灯」而不是「跟着眨眼狂闪」
    const podK = 0.86 + Math.sin(t * 1.35 + 1.1) * 0.14
    podMat.emissiveIntensity = cfg.glow * 1.5 * podK

    /* ---------- 思考全息：只在 thinking 亮起 ----------
     * 进入 / 退出都要有过渡，不能硬切（硬切看起来像贴图闪烁）。
     * 用一个 0→1 的 thinkK 做淡入淡出，同时驱动可见性、缩放、亮度。
     * 目标值由姿态表决定：只有 thinking 是 1，其余 0。
     */
    const thinkTarget = pose === 'thinking' ? 1 : 0
    // dt 可能为 0（静态实例切换姿态时），这时直接取目标值，避免永远淡不到
    thinkK += dt > 0 ? (thinkTarget - thinkK) * Math.min(dt * 6, 1) : thinkTarget - thinkK
    if (thinkK < 0.01) {
      thinkGroup.visible = false
    } else {
      thinkGroup.visible = true
      thinkGroup.scale.setScalar(0.6 + thinkK * 0.4)
      thinkGroup.position.y = THINK_Y + (1 - thinkK) * 0.06 // 淡入时从上方落下一点
      // 两层环反向自转 + 各自轻微缩放呼吸 ⇒ 「轨道在转、能量在涨」
      for (let i = 0; i < thinkRings.length; i++) {
        thinkRings[i].rotation.z = t * (0.9 + i * 0.5) * (i % 2 === 0 ? 1 : -1)
        thinkRings[i].scale.setScalar(1 + Math.sin(t * 2.4 + i * 1.7) * 0.06)
      }
      thinkGroup.rotation.y = t * 0.6
      thinkGroup.rotation.z = Math.sin(t * 0.7) * 0.12
      /* 数据点沿轨道运行：
       *  - 前 3 颗走外层环、后 2 颗走内层环（半径/倾角都取自该环）
       *  - 位置先在环的局部平面里算 (cos, sin, 0)，再套 rotation.x 变换到世界
       *    ⇒ 点永远贴在环管上，不会飘出环面
       */
      for (let i = 0; i < thinkDots.length; i++) {
        const ri = i < 3 ? 0 : 1
        const rad = thinkRingSpecs[ri][0] * 1.02
        const tilt = thinkRingTilts[ri]
        const a = t * (1.5 + i * 0.35) + (i * Math.PI * 2) / thinkDots.length
        const lx = Math.cos(a) * rad
        const ly = Math.sin(a) * rad
        thinkDots[i].position.set(lx, ly * Math.cos(tilt), ly * Math.sin(tilt))
        // 点的亮度错相呼吸：像「数据在逐个到位」
        const coreMat = thinkDotCores[i].material as THREE.MeshStandardMaterial
        const haloMat = thinkDotHalos[i].material as THREE.MeshStandardMaterial
        const pulse = 0.8 + Math.sin(t * 3.4 + i * 2.1) * 0.35
        coreMat.emissiveIntensity = thinkK * (3.4 * pulse)
        haloMat.emissiveIntensity = thinkK * (2.2 * pulse)
        haloMat.opacity = thinkK * 0.42 * pulse
      }
      // 环的亮度：跟 thinkK 联动的呼吸（思考越「深」，全息越亮）
      thinkMat.emissiveIntensity = thinkK * (2.4 + Math.sin(t * 2.2) * 0.6)
    }
  }

  return { group: root, metrics, owned, update, propMounts: { right: propMountR, left: propMountL } }
}
