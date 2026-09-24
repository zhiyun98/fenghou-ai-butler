/* ============================================================
 * 职业道具（几何件）
 * ------------------------------------------------------------
 * 为什么单独一个文件
 *   `robot-astronaut.ts` 是「形象本体」——比例、面罩、耳机、核心都在那儿，
 *   它不应该知道「会计要拿算盘」这种事。所以本体只暴露左右两个挂点
 *   （`rig.propMounts`），道具在这里按职业装配，两边解耦：
 *   加一个新职业 = 加一条配置 + 一个 case，不碰核心建模文件。
 *
 * 授权
 *   全部用通用符号的简化几何（书 / 算盘 / 病历夹 / 扳手 / 键盘 …），
 *   不含任何真实机构徽标或受保护纹样。本项目要商用，这条是硬约束。
 *
 * 尺度纪律
 *   道具挂在手掌前方（挂点局部原点已在手前），所以尺寸以「手」为参照：
 *   手球半径 0.07 ⇒ 道具主力尺寸落在 0.06–0.16 之间才不会喧宾夺主。
 *   道具一律**不跟 accent 走**（纸白 / 深灰 / 金属三色为主），
 *   否则每个职业都会花里胡哨 —— 职业色由 accent 在金属件与眼睛上体现。
 * ============================================================ */

import * as THREE from 'three'

/** 建道具时用的上下文：几何/网格工厂 + 材质 + 回收篮子。 */
export interface PropContext {
  /** 登记几何体（卸载时统一 dispose） */
  G: <T extends THREE.BufferGeometry>(geo: T) => T
  mesh: (geo: THREE.BufferGeometry, mat: THREE.Material, pos?: [number, number, number]) => THREE.Mesh
  ball: (r: number, seg?: number) => THREE.BufferGeometry
  /** 纸 / 白页 */
  paper: THREE.Material
  /** 深色主体（书脊、设备壳） */
  dark: THREE.Material
  /** 金属件 */
  metal: THREE.Material
  /** 点缀色（跟 accent 走，只用于小面积） */
  accentMat: THREE.Material
}

/** 每个 rig 各建一份道具材质（跨实例共享材质会串色），随 rig 一起回收。 */
export function buildPropMaterials(accent: THREE.Color) {
  const paper = new THREE.MeshPhysicalMaterial({
    color: 0xf7f4ec,
    roughness: 0.72,
    metalness: 0,
    clearcoat: 0.25,
    clearcoatRoughness: 0.5,
    envMapIntensity: 0.8,
  })
  const dark = new THREE.MeshStandardMaterial({
    color: 0x3a4356,
    roughness: 0.55,
    metalness: 0.2,
    envMapIntensity: 0.95,
  })
  const metal = new THREE.MeshPhysicalMaterial({
    color: 0xb9c2cf,
    roughness: 0.28,
    metalness: 0.78,
    clearcoat: 0.5,
    clearcoatRoughness: 0.2,
    envMapIntensity: 1.4,
  })
  const accentMat = new THREE.MeshPhysicalMaterial({
    color: accent.clone(),
    roughness: 0.32,
    metalness: 0.4,
    clearcoat: 0.6,
    clearcoatRoughness: 0.2,
    envMapIntensity: 1.3,
  })
  return { paper, dark, metal, accentMat }
}

/** 一个职业的道具：右手 / 左手各一件（可缺）。 */
type PropSpec = { right?: (c: PropContext) => THREE.Group; left?: (c: PropContext) => THREE.Group }

/* ---------------- 小工具：常用形状 ---------------- */

/** 合起的书：封面 + 露出一点的纸白页。sx 给左右手镜像用。 */
function book(c: PropContext, w: number, h: number, thick: number, tilt: number): THREE.Group {
  const g = new THREE.Group()
  const cover = c.mesh(c.G(new THREE.BoxGeometry(w, h, thick)), c.dark)
  g.add(cover)
  const pages = c.mesh(c.G(new THREE.BoxGeometry(w * 0.92, h * 0.92, thick * 0.8)), c.paper, [0, 0, thick * 0.12])
  g.add(pages)
  g.rotation.z = tilt
  return g
}

/** 写字板 / 病历夹：深色或纸白的板 + 顶部夹子。 */
function clipboard(c: PropContext, w: number, h: number, boardMat: THREE.Material, clipMat: THREE.Material): THREE.Group {
  const g = new THREE.Group()
  g.add(c.mesh(c.G(new THREE.BoxGeometry(w, h, 0.018)), boardMat))
  const sheet = c.mesh(c.G(new THREE.BoxGeometry(w * 0.88, h * 0.88, 0.01)), c.paper, [0, -0.004, 0.011])
  g.add(sheet)
  const clip = c.mesh(c.G(new THREE.BoxGeometry(w * 0.38, 0.016, 0.024)), clipMat, [0, h * 0.46, 0.011])
  g.add(clip)
  return g
}

/* ---------------- 12 个职业的道具 ---------------- */

const PROPS: Record<string, PropSpec> = {
  /* -------- 教育 -------- */
  student: {
    right: (c) => book(c, 0.09, 0.13, 0.032, 0.22),
    left: (c) => {
      const g = new THREE.Group()
      const shaft = c.mesh(c.G(new THREE.CylinderGeometry(0.008, 0.008, 0.15, 8)), c.dark, [0, -0.02, 0])
      g.add(shaft)
      g.add(c.mesh(c.G(new THREE.ConeGeometry(0.009, 0.022, 8)), c.paper, [0, 0.066, 0]))
      g.rotation.z = -0.35
      return g
    },
  },
  teacher: {
    // 教鞭：细长杆 + 点缀色端头，指向斜上方
    right: (c) => {
      const g = new THREE.Group()
      const rod = c.mesh(c.G(new THREE.CylinderGeometry(0.006, 0.008, 0.32, 10)), c.metal, [0, 0.06, 0])
      g.add(rod)
      g.add(c.mesh(c.ball(0.013, 12), c.accentMat, [0, 0.225, 0]))
      g.rotation.z = -0.28
      return g
    },
  },
  researcher: {
    left: (c) => clipboard(c, 0.13, 0.16, c.dark, c.metal),
  },

  /* -------- 商务 -------- */
  accountant: {
    // 算盘：框 + 4 杆 × 3 珠
    right: (c) => {
      const g = new THREE.Group()
      g.add(c.mesh(c.G(new THREE.BoxGeometry(0.16, 0.1, 0.022)), c.dark))
      for (let r = 0; r < 4; r++) {
        const y = 0.032 - r * 0.021
        const rod = c.mesh(c.G(new THREE.CylinderGeometry(0.004, 0.004, 0.13, 6)), c.metal, [0, y, 0.014])
        rod.rotation.z = Math.PI / 2
        g.add(rod)
        for (let b = 0; b < 3; b++) {
          const bead = c.mesh(c.ball(0.011, 10), c.accentMat, [-0.036 + b * 0.036, y, 0.021])
          bead.scale.set(1, 1, 0.7)
          g.add(bead)
        }
      }
      g.rotation.z = 0.12
      return g
    },
  },
  analyst: {
    // 图表板：底板上三根递增柱 + 一条趋势线
    left: (c) => {
      const g = new THREE.Group()
      g.add(c.mesh(c.G(new THREE.BoxGeometry(0.15, 0.11, 0.018)), c.dark))
      const hs = [0.03, 0.055, 0.08]
      for (let i = 0; i < 3; i++) {
        g.add(c.mesh(
          c.G(new THREE.BoxGeometry(0.026, hs[i], 0.012)),
          i === 2 ? c.accentMat : c.metal,
          [-0.042 + i * 0.042, -0.04 + hs[i] / 2, 0.014],
        ))
      }
      return g
    },
  },
  manager: {
    // 文件夹
    left: (c) => {
      const g = new THREE.Group()
      const folder = c.mesh(c.G(new THREE.BoxGeometry(0.14, 0.17, 0.022)), c.dark)
      g.add(folder)
      const label = c.mesh(c.G(new THREE.BoxGeometry(0.06, 0.026, 0.008)), c.paper, [0, 0.05, 0.014])
      g.add(label)
      return g
    },
  },

  /* -------- 公共服务 -------- */
  police: {
    left: (c) => clipboard(c, 0.125, 0.155, c.dark, c.metal),
  },
  doctor: {
    // 病历夹 + 十字标记；右手一支笔
    left: (c) => {
      const g = clipboard(c, 0.12, 0.15, c.paper, c.metal)
      g.add(c.mesh(c.G(new THREE.BoxGeometry(0.05, 0.014, 0.008)), c.accentMat, [0, 0.02, 0.02]))
      g.add(c.mesh(c.G(new THREE.BoxGeometry(0.014, 0.05, 0.008)), c.accentMat, [0, 0.02, 0.02]))
      return g
    },
    right: (c) => {
      const g = new THREE.Group()
      const pen = c.mesh(c.G(new THREE.CylinderGeometry(0.008, 0.008, 0.12, 8)), c.metal)
      g.add(pen)
      g.rotation.z = 0.5
      return g
    },
  },
  lawyer: {
    // 法典：厚书 + 点缀色书脊 + 纸白腰封
    right: (c) => {
      const g = new THREE.Group()
      g.add(c.mesh(c.G(new THREE.BoxGeometry(0.1, 0.14, 0.045)), c.dark))
      g.add(c.mesh(c.G(new THREE.BoxGeometry(0.016, 0.144, 0.05)), c.accentMat, [-0.052, 0, 0]))
      g.add(c.mesh(c.G(new THREE.BoxGeometry(0.086, 0.014, 0.05)), c.paper, [0, 0.038, 0]))
      return g
    },
  },

  /* -------- 技术 -------- */
  engineer: {
    // 扳手：手柄 + C 形开口头
    right: (c) => {
      const g = new THREE.Group()
      g.add(c.mesh(c.G(new THREE.BoxGeometry(0.028, 0.19, 0.016)), c.metal))
      const head = c.mesh(c.G(new THREE.TorusGeometry(0.034, 0.014, 8, 20, Math.PI * 1.45)), c.metal, [0, 0.108, 0])
      head.rotation.z = Math.PI * 0.28
      g.add(head)
      g.rotation.z = 0.3
      return g
    },
  },
  developer: {
    // 键盘：双手托持 ⇒ 挂在左手挂点，横向拉长跨到右手一侧
    left: (c) => {
      const g = new THREE.Group()
      g.add(c.mesh(c.G(new THREE.BoxGeometry(0.24, 0.03, 0.095)), c.dark, [0.07, 0, 0.045]))
      for (let r = 0; r < 3; r++) {
        for (let col = 0; col < 8; col++) {
          g.add(c.mesh(
            c.G(new THREE.BoxGeometry(0.019, 0.008, 0.019)),
            c.metal,
            [-0.012 + col * 0.022, 0.019, 0.02 + r * 0.022],
          ))
        }
      }
      // 一颗点缀色键帽（回车位），键盘不全是灰
      g.add(c.mesh(c.G(new THREE.BoxGeometry(0.04, 0.008, 0.019)), c.accentMat, [0.13, 0.019, 0.064]))
      return g
    },
  },
  scientist: {
    // 试剂瓶：锥形瓶身 + 液面 + 细颈
    left: (c) => {
      const g = new THREE.Group()
      g.add(c.mesh(c.G(new THREE.CylinderGeometry(0.05, 0.062, 0.1, 18)), c.paper, [0, -0.01, 0]))
      g.add(c.mesh(c.G(new THREE.CylinderGeometry(0.048, 0.058, 0.05, 18)), c.accentMat, [0, -0.035, 0]))
      g.add(c.mesh(c.G(new THREE.CylinderGeometry(0.02, 0.024, 0.05, 14)), c.paper, [0, 0.065, 0]))
      return g
    },
  },
}

/** 该职业是否有几何道具（没有的只靠配色 / 人格区分）。 */
export function hasProp(id: string): boolean {
  return PROPS[id] !== undefined
}

/**
 * 按职业装配道具到左右手挂点。
 * @returns 是否真的装了东西
 */
export function buildProp(id: string, right: THREE.Group, left: THREE.Group, ctx: PropContext): boolean {
  const spec = PROPS[id]
  if (!spec) return false
  if (spec.right) right.add(spec.right(ctx))
  if (spec.left) left.add(spec.left(ctx))
  return true
}
