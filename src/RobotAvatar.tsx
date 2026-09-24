/* ============================================================
 * 小助手形象（3D 引擎）
 * ------------------------------------------------------------
 * 真 3D 的「宇航员机器人」，站在一圈全息光环上 —— 不是被裁进圆圈里的头像。
 *
 * 形象本体见 `robot-astronaut.ts`（程序化建模，白瓷外壳 + 玻璃面屏 + 发光竖瞳 +
 * 猫耳）。本文件只负责三件事：**渲染 / 取景 / 生命周期**。
 *
 * ---------- 必须知道的架构约束（踩过坑，别改回去） ----------
 * 🔴 全站只允许存在 **一个** WebGL 上下文。
 *   每个实例各建一个 WebGLRenderer 的写法在小页面上看不出问题，但风候里
 *   形象会出现在很多地方（悬浮形象 / 头部头像 / 欢迎区 / 设置列表），
 *   Chromium 的 WebGL 上下文上限约 16 个，超出后**最老的上下文被丢弃**，
 *   表现为「先渲染出来的那几个变成空白」——2026-09-24 实测踩到（17 个实例，
 *   第一个空白）。所以这里用共享离屏渲染器 + 各实例只显示 2D canvas 的方案：
 *   主循环里把渲染结果 drawImage 到各实例自己的 canvas 上。
 *   顺带白赚一个好处：环境贴图（PMREM）只生成一次，所有实例共用。
 *   ⚠️ 共享渲染器必须开 preserveDrawingBuffer —— 否则渲染结果在同帧 compositing
 *   之后就被清了，drawImage 读到的是空白。
 *   ⚠️ 取图必须写 `(0, SHARED_MAX - px, px, px)`：WebGL viewport 原点在左下角、
 *   2D drawImage 原点在左上角，读 (0,0) 会拿到空白。
 *   ⚠️ 每个实例的材质 / 几何体必须各自建：跨实例共享材质会让一个角色改色
 *   把其它角色一起改掉（rig.owned 就是为此回收用的）。
 *
 * 取景一律走 rig.metrics（自建模，尺寸是准的），不要再回去按包围盒猜头部位置。
 * ============================================================ */

import { useEffect, useRef } from 'react'
import * as THREE from 'three'
import { RoomEnvironment } from 'three/examples/jsm/environments/RoomEnvironment.js'
import { buildAstronaut, type RobotPose, type RobotFocus } from './robot-astronaut'
import { buildProp, buildPropMaterials, hasProp } from './robot-props'

export type { RobotPose, RobotFocus }

interface Props {
  /** 渲染边长（正方形，CSS 像素） */
  size?: number
  pose?: RobotPose
  /** 主题色：机器人身上的金属件 + 眼睛辉光都跟着它走 */
  accent?: string
  focus?: RobotFocus
  /** 静态场景（小图标）可以只渲染一帧，省掉每秒 60 次重绘 */
  animated?: boolean
  /** 展示角度（度）。模型正面朝着相机，0 = 正脸。 */
  yawDeg?: number
  /** 脚下的全息光环（全身像默认开；头像没有脚，自然不画） */
  ring?: boolean
  /** 悬浮呼吸：整只形象缓慢上下浮动，比死站着有生命感 */
  float?: boolean
  /** 职业 id（robot-professions 的 id）。给了就往手上装配对应道具。 */
  professionId?: string
  /** 调试：在「头部下沿 / 头顶 / 脚底」各放一个穿透可见的标记球 */
  debugMarks?: boolean
}

/* ============================================================
 * 一、共享渲染上下文（全站唯一）
 * ============================================================ */

/** 离屏画布边长（设备像素）。覆盖「最大实例 × 最高 DPR」即可。 */
const SHARED_MAX = 1024

let sharedRenderer: THREE.WebGLRenderer | null = null
let sharedEnv: THREE.Texture | null = null
/** 已判定拿不到 WebGL —— 记住它，别每次渲染都重试一遍（会刷爆控制台） */
let webglUnavailable = false

/**
 * 🔴 拿 WebGL 上下文**必须**包在 try 里。
 *
 * 无独显 / 远程桌面 / 旧驱动 / GPU 被禁时，`new THREE.WebGLRenderer()` 会直接抛
 * `Error creating WebGL context`。这个异常如果在 React 渲染期冒出去，会**卸载整棵树**
 * —— 用户看到的不是「机器人画不出来」，而是整个应用白屏（实测：冒烟里 #root 为空、
 * 40+ 条断言连坐失败）。
 *
 * 所以这里失败就返回 null，让调用方走静态兜底（RobotMascot / 留白）。
 * 机器人是装饰，绝不能因为它把主界面拖下水。
 */
function getSharedRenderer(): THREE.WebGLRenderer | null {
  if (sharedRenderer) return sharedRenderer
  if (webglUnavailable) return null
  let renderer: THREE.WebGLRenderer
  try {
    renderer = new THREE.WebGLRenderer({
      alpha: true,
      antialias: true,
      powerPreference: 'low-power',
      // 必须开：渲染结果要在同一帧里 drawImage 出去，
      // 否则 drawingBuffer 在 compositing 后已被清空，读到空白。
      preserveDrawingBuffer: true,
    })
  } catch (err) {
    webglUnavailable = true
    console.warn('[RobotAvatar] 无法创建 WebGL 上下文，3D 形象降级为静态兜底', err)
    return null
  }
  renderer.setPixelRatio(1)
  renderer.setSize(SHARED_MAX, SHARED_MAX, false)
  // 白瓷材质需要电影级色调映射，否则高光死白、没有体积
  renderer.toneMapping = THREE.ACESFilmicToneMapping
  renderer.toneMappingExposure = 1.1
  try {
    const pmrem = new THREE.PMREMGenerator(renderer)
    sharedEnv = pmrem.fromScene(new RoomEnvironment(), 0.04).texture
    pmrem.dispose()
  } catch (err) {
    console.warn('[RobotAvatar] 环境贴图生成失败，退回纯灯光照明', err)
  }
  sharedRenderer = renderer
  return renderer
}

interface View {
  scene: THREE.Scene
  camera: THREE.PerspectiveCamera
  cssSize: number
  dpr: number
  /** 实例自己的 2D 画布（不是 WebGL 画布） */
  ctx: CanvasRenderingContext2D
  canvas: HTMLCanvasElement
  /** 每帧回调（只有 animated 的实例会被主循环调用） */
  frame: ((t: number, dt: number) => void) | null
  ready: boolean
}

const liveViews = new Set<View>()
let rafId = 0
let clockStart = 0
let lastTs = 0

function renderView(view: View) {
  const renderer = getSharedRenderer()
  // 拿不到 WebGL 就静默跳过：2D 画布保持空白，不抛异常、不影响任何别的东西
  if (!renderer) return
  const px = Math.max(1, Math.round(Math.min(view.cssSize * view.dpr, SHARED_MAX)))
  renderer.setViewport(0, 0, px, px)
  renderer.render(view.scene, view.camera)
  const { ctx, canvas } = view
  ctx.clearRect(0, 0, canvas.width, canvas.height)
  // ⚠️ 取图偏移不能省：WebGL 的 viewport 原点在**左下角**，2D 画布 drawImage
  // 的原点在**左上角**。渲染落在 (0,0) 就等于落在画布底部的
  // [SHARED_MAX-px, SHARED_MAX] 这段，必须按这个 y 去取，否则读到的是空白。
  ctx.drawImage(renderer.domElement, 0, SHARED_MAX - px, px, px, 0, 0, px, px)
}

function ensureLoop() {
  if (rafId || !liveViews.size) return
  const loop = (ts: number) => {
    rafId = 0
    if (!clockStart) {
      clockStart = ts
      lastTs = ts
    }
    const t = (ts - clockStart) / 1000
    // 掉帧时钳住 dt，避免动画一次性跳过去（切后台再回来尤其明显）
    const dt = Math.min((ts - lastTs) / 1000, 0.1)
    lastTs = ts
    for (const view of liveViews) {
      if (!view.ready) continue
      view.frame?.(t, dt)
      renderView(view)
    }
    if (liveViews.size) rafId = requestAnimationFrame(loop)
    else {
      clockStart = 0
      lastTs = 0
    }
  }
  rafId = requestAnimationFrame(loop)
}

/** 地面柔光贴图（径向渐变），模块级只画一次。 */
let glowTexture: THREE.CanvasTexture | null = null
function getGlowTexture(): THREE.CanvasTexture {
  if (glowTexture) return glowTexture
  const s = 128
  const canvas = document.createElement('canvas')
  canvas.width = s
  canvas.height = s
  const ctx = canvas.getContext('2d')!
  const grd = ctx.createRadialGradient(s / 2, s / 2, 0, s / 2, s / 2, s / 2)
  grd.addColorStop(0, 'rgba(255,255,255,0.90)')
  grd.addColorStop(0.42, 'rgba(255,255,255,0.28)')
  grd.addColorStop(1, 'rgba(255,255,255,0)')
  ctx.fillStyle = grd
  ctx.fillRect(0, 0, s, s)
  glowTexture = new THREE.CanvasTexture(canvas)
  glowTexture.colorSpace = THREE.SRGBColorSpace
  return glowTexture
}

/* ============================================================
 * 二、组件
 * ============================================================ */

export function RobotAvatar({
  size = 34,
  pose = 'idle',
  accent = '#3b82f6',
  focus = 'full',
  animated = true,
  yawDeg = 0,
  ring = focus === 'full',
  float = true,
  professionId = '',
  debugMarks = false,
}: Props) {
  const hostRef = useRef<HTMLDivElement | null>(null)
  const poseRef = useRef<RobotPose>(pose)
  const apiRef = useRef<{ setPose: (p: RobotPose) => void; renderOnce: () => void } | null>(null)

  // 外部状态一变就切表情；初始化还没完成时由下面用 poseRef.current 兜底
  useEffect(() => {
    poseRef.current = pose
    const api = apiRef.current
    if (!api) return
    api.setPose(pose)
    // 静态实例不会进主循环，切了状态要自己补一帧
    if (!animated) api.renderOnce()
  }, [pose, animated])

  useEffect(() => {
    const host = hostRef.current
    if (!host) return

    const dpr = Math.min(window.devicePixelRatio || 1, 2)
    const canvas = document.createElement('canvas')
    canvas.width = Math.round(size * dpr)
    canvas.height = Math.round(size * dpr)
    canvas.style.width = '100%'
    canvas.style.height = '100%'
    canvas.style.display = 'block'
    const ctx = canvas.getContext('2d')
    if (!ctx) return
    host.appendChild(canvas)

    // 无 WebGL 时到此为止：画布留着（尺寸已撑好，不塌版），但不建场景、不进主循环。
    // 上层 RobotFigure 会据此显示静态兜底形象。
    const renderer = getSharedRenderer()
    if (!renderer) {
      return () => {
        canvas.remove()
      }
    }

    const scene = new THREE.Scene()
    scene.environment = sharedEnv

    // accent 可能是 CSS 变量（如 var(--accent)），three 解析不了，做一层兜底
    const accentColor = new THREE.Color(/^#|^rgb|^hsl/i.test(accent) ? accent : '#3b82f6')

    // 半球光铺底；主光出体积；顶部补一盏压头盔高光；轮廓光用主题色把角色从背景里勾出来
    scene.add(new THREE.HemisphereLight(0xffffff, 0x4b5568, 1.15))
    const keyLight = new THREE.DirectionalLight(0xffffff, 2.2)
    keyLight.position.set(2.6, 4.4, 4.2)
    scene.add(keyLight)
    const topLight = new THREE.DirectionalLight(0xffffff, 0.85)
    topLight.position.set(-0.6, 6, 1.4)
    scene.add(topLight)
    const rimLight = new THREE.DirectionalLight(accentColor, 2.0)
    rimLight.position.set(-3.0, 2.2, -3.2)
    scene.add(rimLight)
    const fillLight = new THREE.DirectionalLight(0xffffff, 0.7)
    fillLight.position.set(-2.2, 1.2, 3.8)
    scene.add(fillLight)

    const camera = new THREE.PerspectiveCamera(30, 1, 0.01, 100)

    // 悬浮动画作用的根节点（形象 + 底座光环一起浮，才不会脱节）
    const pivot = new THREE.Group()
    scene.add(pivot)

    /** 本实例自己 new 出来的资源，卸载时回收 */
    const owned: (THREE.Material | THREE.BufferGeometry)[] = []
    const glowTex = getGlowTexture()
    let holo: THREE.Group | null = null
    let floorShadow: THREE.Mesh | null = null
    let rig: ReturnType<typeof buildAstronaut> | null = null
    let floatAmp = 0

    const view: View = {
      scene,
      camera,
      cssSize: size,
      dpr,
      ctx,
      canvas,
      frame: null,
      ready: false,
    }

    // 形象是本地拼装的（不加载任何外部资产），随时可以建，没有异步等待
    rig = buildAstronaut(`#${accentColor.getHexString()}`)
    const { metrics } = rig
    owned.push(...rig.owned)

    /* ---------- 职业道具 ----------
     * 道具材质独立建（不能跨实例共享，否则一个角色染色会串到别的角色），
     * 建成后 push 进 owned，卸载时跟本体一起回收。
     * buildProp 往 rig.propMounts 里塞几何件；几何体通过 ctx.G 登记进 owned。
     * 道具挂在手臂 pivot 下 ⇒ 挥手/抬手时道具跟着手走，不需要额外联动。
     */
    if (professionId && hasProp(professionId)) {
      const pm = buildPropMaterials(accentColor)
      owned.push(pm.paper, pm.dark, pm.metal, pm.accentMat)
      // 道具统一整体放大：按「手球半径 0.07」设计的尺寸在 130px 全身像上
      // 只有十几个像素，完全读不出是什么（实测截图确认）。
      // 这里用一个挂点级缩放一次到位，比逐件改尺寸更好维护。
      rig.propMounts.right.scale.setScalar(1.55)
      rig.propMounts.left.scale.setScalar(1.55)
      buildProp(professionId, rig.propMounts.right, rig.propMounts.left, {
        G: (geo) => {
          owned.push(geo)
          return geo
        },
        mesh: (geo, mat, pos) => {
          const m = new THREE.Mesh(geo, mat)
          if (pos) m.position.set(pos[0], pos[1], pos[2])
          return m
        },
        ball: (r, seg = 12) => {
          const geo = new THREE.SphereGeometry(r, seg, Math.round(seg * 0.7))
          owned.push(geo)
          return geo
        },
        paper: pm.paper,
        dark: pm.dark,
        metal: pm.metal,
        accentMat: pm.accentMat,
      })
    }

    rig.group.rotation.y = (yawDeg * Math.PI) / 180
    pivot.add(rig.group)

    const { base, height, headBottom, headTop } = metrics
    const topWithEars = base + height

    if (debugMarks) {
      // 穿透可见的参考球：红=头部下沿，橙=最高点（耳尖），蓝=脚底
      const r = Math.max(height * 0.045, 0.008)
      const mk = (y: number, color: number) => {
        const m = new THREE.Mesh(new THREE.SphereGeometry(r, 14, 14), new THREE.MeshBasicMaterial({ color, depthTest: false }))
        m.position.set(0, y, 0)
        m.renderOrder = 999
        scene.add(m)
        owned.push(m.geometry, m.material as THREE.Material)
      }
      mk(headBottom, 0xff2d55)
      mk(topWithEars, 0xff9500)
      mk(base, 0x2f6bff)
    }

    /* ---------- 全息底座：让形象「站」在光上，而不是飘在虚空 ---------- */
    const showRing = ring && focus === 'full'
    const ringR = Math.min(Math.max(metrics.halfWidth * 1.05, height * 0.24), height * 0.34)
    if (showRing) {
      holo = new THREE.Group()
      // 地面柔光（普通混合：浅色主题上也不会被冲掉）
      const glowGeo = new THREE.PlaneGeometry(ringR * 3.2, ringR * 3.2)
      const glowMat = new THREE.MeshBasicMaterial({
        map: glowTex,
        color: accentColor,
        transparent: true,
        opacity: 0.42,
        depthWrite: false,
        side: THREE.DoubleSide,
      })
      const glow = new THREE.Mesh(glowGeo, glowMat)
      glow.rotation.x = -Math.PI / 2
      glow.position.y = 0.002
      holo.add(glow)
      owned.push(glowGeo, glowMat)

      // 主环 + 外细环：科技感的来源
      const ringGeo = new THREE.RingGeometry(ringR * 0.9, ringR, 72)
      const ringMat = new THREE.MeshBasicMaterial({
        color: accentColor,
        transparent: true,
        opacity: 0.78,
        depthWrite: false,
        side: THREE.DoubleSide,
      })
      const mainRing = new THREE.Mesh(ringGeo, ringMat)
      mainRing.rotation.x = -Math.PI / 2
      mainRing.position.y = 0.006
      holo.add(mainRing)
      owned.push(ringGeo, ringMat)

      const thinGeo = new THREE.RingGeometry(ringR * 1.22, ringR * 1.26, 72)
      const thinMat = new THREE.MeshBasicMaterial({ color: accentColor, transparent: true, opacity: 0.34, depthWrite: false, side: THREE.DoubleSide })
      const thinRing = new THREE.Mesh(thinGeo, thinMat)
      thinRing.rotation.x = -Math.PI / 2
      thinRing.position.y = 0.006
      holo.add(thinRing)
      owned.push(thinGeo, thinMat)

      holo.position.y = base
      holo.userData.mainRing = mainRing
      holo.userData.thinRing = thinRing
      pivot.add(holo)

      // 脚下软阴影不进 pivot：阴影要留在地面，跟着浮会像脱了地
      const shGeo = new THREE.PlaneGeometry(ringR * 2.0, ringR * 2.0)
      const shMat = new THREE.MeshBasicMaterial({
        map: glowTex,
        color: 0x0b1220,
        transparent: true,
        opacity: 0.18,
        depthWrite: false,
        side: THREE.DoubleSide,
      })
      floorShadow = new THREE.Mesh(shGeo, shMat)
      floorShadow.rotation.x = -Math.PI / 2
      floorShadow.position.y = base + 0.004
      floorShadow.renderOrder = -1
      scene.add(floorShadow)
      owned.push(shGeo, shMat)
    }

    floatAmp = float && focus === 'full' ? height * 0.018 : 0

    // 身后一层极淡的主题色雾霭：白瓷外壳落在浅色背景上容易糊成一片，
    // 有这层反差才能把轮廓托出来。没有硬边（径向渐变），不会又被看成一个「圈」。
    if (focus === 'full') {
      const hazeGeo = new THREE.PlaneGeometry(height * 1.75, height * 1.75)
      const hazeMat = new THREE.MeshBasicMaterial({
        map: glowTex,
        color: accentColor,
        transparent: true,
        opacity: 0.18,
        depthWrite: false,
        depthTest: false,
      })
      const haze = new THREE.Mesh(hazeGeo, hazeMat)
      haze.position.set(0, base + height * 0.5, -height * 0.62)
      haze.renderOrder = -2
      scene.add(haze)
      owned.push(hazeGeo, hazeMat)
    }

    // 由 fov 反推相机距离：视野高度 = 2 · 距离 · tan(fov/2)
    const halfTan = Math.tan(((camera.fov * Math.PI) / 180) / 2)
    /* 取景要跟着姿态走。
     * ⚠️ 关键：thinking 时头顶多出一组全息（最高到 metrics.thinkTop），
     *    不把它算进取景框，特效就会顶出画面 / 被裁掉 ——
     *    「thinking 胸像」曾整个看不到特效，根因就在这（hi 只到耳尖）。
     * 但也不能无脑按 thinkTop 取景：idle/happy 时不显示特效，
     *    那样会让形象凭空缩小。所以按姿态分别取景，切姿态时重算相机。
     */
    const reframe = (p: RobotPose) => {
      const withThink = p === 'thinking'
      if (focus === 'bust') {
        // 胸像 = 「头部下沿再往下一点」到「耳尖（或思考特效顶端）」居中。
        // 用 ears 的最高点而不是头顶，否则耳朵会被切掉。
        const lo = headBottom - height * 0.04
        const hi = withThink ? metrics.thinkTop : topWithEars
        const target = (lo + hi) / 2
        const viewH = (hi - lo) * 1.22
        camera.position.set(0, target, viewH / 2 / halfTan)
        camera.lookAt(0, target, 0)
      } else {
        // 全身：连底座光环一起收进画面，再给悬浮留一点上下余量
        const top = withThink ? Math.max(base + height, metrics.thinkTop) : base + height
        const span = top - base + floatAmp * 2
        const centerY = base + span * 0.52
        const viewH = span * 1.4
        // 机位略高于中心 ⇒ 轻微俯视，像产品展示，不是仰视
        camera.position.set(0, centerY + viewH * 0.05, viewH / 2 / halfTan)
        camera.lookAt(0, centerY, 0)
      }
    }
    reframe(poseRef.current)

    view.ready = true

    const setPose = (next: RobotPose) => {
      poseRef.current = next
      // 取景要跟姿态走：thinking 头顶多一组全息，取景框得让开位置
      reframe(next)
      // 静态实例不进主循环，先按新状态摆好姿态，等 renderOnce 出图
      rig!.update(0, 0, next)
    }
    apiRef.current = { setPose, renderOnce: () => view.ready && renderView(view) }

    setPose(poseRef.current)

    if (import.meta.env.DEV) {
      const f = (n: number) => n.toFixed(2)
      console.info(
        `[RobotAvatar] size=${size} h=${f(height)} head=${f(headBottom)}~${f(headTop)} cam=${camera.position.toArray().map(f).join(',')} focus=${focus} ring=${showRing}`,
      )
    }

    if (animated) {
      // 悬浮：整体缓慢上下浮 + 光环呼吸，像反重力
      view.frame = (t, dt) => {
        rig!.update(t, dt, poseRef.current)
        if (floatAmp > 0) {
          // 悬浮量叠加在 rig 自己的呼吸之上，所以只取一个慢包络
          const bob = Math.sin(t * 0.85) * floatAmp
          pivot.position.y = bob
          const k = (bob + floatAmp) / (floatAmp * 2) // 0..1
          if (holo) {
            holo.scale.setScalar(1 - k * 0.05)
            const mr = holo.userData.mainRing as THREE.Mesh | undefined
            const tr = holo.userData.thinRing as THREE.Mesh | undefined
            if (mr) (mr.material as THREE.MeshBasicMaterial).opacity = 0.68 + Math.sin(t * 1.5) * 0.14
            if (tr) (tr.material as THREE.MeshBasicMaterial).opacity = 0.26 + Math.sin(t * 1.5 + 0.6) * 0.12
          }
          if (floorShadow) {
            floorShadow.scale.setScalar(1 - k * 0.12)
            ;(floorShadow.material as THREE.MeshBasicMaterial).opacity = 0.22 - k * 0.09
          }
        }
      }
      liveViews.add(view)
      ensureLoop()
    } else {
      renderView(view)
    }

    return () => {
      liveViews.delete(view)
      apiRef.current = null
      owned.forEach((r) => r.dispose())
      rig = null
      renderer.setViewport(0, 0, SHARED_MAX, SHARED_MAX)
      canvas.remove()
    }
  }, [size, accent, focus, animated, yawDeg, ring, float, professionId, debugMarks])

  return (
    <div
      className={`robot-avatar3d${ring && focus === 'full' ? ' has-ring' : ''}`}
      ref={hostRef}
      style={{ width: size, height: size }}
      aria-hidden="true"
    />
  )
}
