# 0005 · 3D 机器人形象约束

> 从 `MEMORY.md` 拆出的**可查手册**。改 `RobotAvatar` / `robot-astronaut` 前先扫一遍。
> 每条背后都对应一次真实的调试（多数是靠截图或冒烟抓出来的）。

## 一、形象本体：程序化建模，不是外部模型

`src/robot-astronaut.ts`（~810 行）用 three 几何体拼出的 **白色圆润宇航员**
（大头盔 + 深色玻璃面屏 + 发光竖瞳 + 耳罩 + 耳尖天线）。

> ⚠️ **不要接任何第三方 .glb / 不要自己重捏形象** —— 用户明确否决过两轮
> （「太丑的 SVG」、「谁让你自己搭了」）。现在这版是**定稿**。
> 接入点是**材质与 `POSES` 表**，不是几何体重写。

若将来确要接真 GLB：生产是 `file://` + CSP `connect-src 'self'` ⇒ **必须内联 base64**，不能 fetch。
来源首选 **3dassets.dev**（484+ CC0 模型，`GET /api/v1/assets?q=...`，全 `cc0-1.0` 可商用）。

已弃用但仍在库：`robot-model.ts`（618 KB 内联 GLB）、`assets/robot-expressive.glb`
（three 官方 RobotExpressive，旧方案的黄色工业机器人）。
⚠️ 产物因此从 3.0 MB 降到 2.16 MB。

## 二、🔴 绝不允许因为 3D 形象把整个应用拖下水

**2026-09-24 实锤的白屏事故。**

`new THREE.WebGLRenderer()` **没有包 try**。无独显 / 远程桌面 / GPU 被禁时它抛
`Error creating WebGL context`，异常在 **React 渲染期**冒出去 ⇒ **整棵树被卸载**。

用户看到的不是「机器人画不出来」，而是**整个应用白屏**。
冒烟证据：`rendered_nodes=0`、`#root` 为空、**40+ 条断言连坐变红**
（`dom_rendered` / `sidebar_menu=[]` / `newchat` / `abilities` / `theme`… 全挂），
看起来像所有功能同时坏掉，实际只有一个地方出错。

**现在的修法**（别改回去）：
- `getSharedRenderer()` 捕获构造异常 ⇒ 返回 `null`，并记 `webglUnavailable`
  （避免每次渲染重试刷屏）。
- `renderView()` 拿到 `null` 直接跳过。
- 组件拿不到 renderer ⇒ 只留一块**撑好尺寸的空白画布**，不进主循环；
  上层 `RobotFigure` 显示静态兜底。

**机器人是装饰，绝不能因为它把主界面拖下水。**

**排查关键**：以前渲染进程的错误**看不见**，只能靠「元素找不到」反推。
自检模式现挂了 `console-message` + `render-process-gone`，
一跑就直接打出 `THREE.WebGLRenderer: Error creating WebGL context` —— 秒定位。

**回归防护**：冒烟新增 `no_uncaught_renderer_error` 断言。
⚠️ 该断言**过滤三类可降级噪音**（否则被驱动日志刷红，实测踩了三轮）：
| 噪音 | 来源 |
|---|---|
| `WebGL context` | 拿不到上下文（已兜住）|
| `frame-ancestors` | CSP 走 `<meta>` 被忽略，Electron 固定提示，改不掉 |
| `Program Info Log` / `warning X\d+` | GLSL 编译器精度提示，**显卡驱动吐的** |

## 三、共享 WebGL 上下文（全站只允许一个）

每个实例各建 `WebGLRenderer` 会撞 **Chromium ~16 个上限**，
超出后**最老的上下文被丢弃 ⇒ 先渲染的那几个变空白**（实测 17 个实例时第一个空白）。

现方案：模块级**共享离屏渲染器** + 各实例只显示自己的 2D canvas，主循环 `drawImage` 过去。
白赚：环境贴图只生成一次。

三个硬约束：
- ⚠️ 共享渲染器**必须 `preserveDrawingBuffer: true`** ——
  否则同帧 compositing 后 drawingBuffer 已被清空，读到空白。
- ⚠️ 取图必须 `drawImage(src, 0, SHARED_MAX - px, px, px, ...)` ——
  **WebGL viewport 原点在左下角、2D drawImage 原点在左上角**，
  读 `(0,0)` 会得到画布底部那一段（即空图）。
- ⚠️ 每个实例的**材质 / 几何体必须各自建**（`rig.owned` 负责回收）：
  跨实例共享材质会让一个角色改色把其它角色一起改掉。

## 四、材质三段层次

一身奶白会像塑料玩具。三个材质铺到不同结构面：

| 材质 | 色值 | 质感 | 用在哪 |
|---|---|---|---|
| `shell` | 奶白 | MeshPhysical + clearcoat | 大块外壳 |
| `steel` | `0x5c6b82` 深蓝灰 | MeshPhysical clearcoat 0.5 | 膝关节·臂环·**手**·背包·头盔后脑 |
| `panelDark` | `0x39465c` | MeshStandard rough 0.72 | 背包接缝 |

- 手用 `steel` 才有手套感。
- 头盔后脑包片：`SphereGeometry(HEAD_R+0.002, 30, 22, Math.PI, Math.PI)`。
- ❌ **不要做两侧腰线**（深色竖块贴腰侧）—— 看起来像两块浮着的深色方片，已删。
  改用下腹 `belly` 深色块（`ball(TORSO_R*0.9)` 再 `scale(0.99, 0.3, 0.89)`）。

## 五、姿态：10 个，分两区

**情绪态 7**：`idle` / `thinking` / `talking` / `greeting` / `happy` / `celebrate` / `deny`

**工作态 3**（用户要的「Agent 干活时的动作」）：

| 姿态 | 动作 | 关键参数 |
|---|---|---|
| `working` | 双手内收身前 + **高频小幅抖动** | `handsWork: true`，`sin(9.5t)+sin(15.3t)` 叠加、左右错相 |
| `reading` | 双手抬到面前捧住，**头前倾 0.3 rad**，不抖 | `readDown: true` |
| `waiting` | **右手前伸递出**，左手垂放，躯干前倾 0.09 | `reachOut: true` |

设计红线（写下来防退化）：
- **抖动是「正在处理」的关键信号** —— 只摆姿势不抖会读成「手放在那里发呆」。
- **低头**：`x` 轴前倾必须够大（< 0.2 rad 基本看不出来）。working 给 0.16、reading 给 0.3。
- **前倾用 `torso.rotation.x` 而不是 `root`** —— root 转了腿会跟着倒，读起来像要摔。
- **waiting 只伸一只手** —— 双手都伸像拥抱、都放像发呆。

## 六、🔴 取景（`reframe`）—— 特效能不能被看见取决于取景框

`thinkGroup` 悬在 `HEAD_Y + HEAD_R + 0.13`。原来的取景：
```ts
const hi = topWithEars              // 胸像：只到耳尖，特效完全在框外
const span = height + floatAmp * 2  // 全身：height 是「摘掉特效」量的，也不含特效
```
⇒ **特效永远贴到画框上沿甚至被裁**；「thinking 胸像」整张看不到任何特效。
最初误判成「渲染坏了 / 材质太暗」，**其实根因是取景**。

**修法**：
1. `RobotMetrics` 加 `thinkTop`。
   ⚠️ **不能再量一次 `Box3`** —— 此刻 `thinkGroup` 还没被 update 驱动过，
   量到的是初始位姿，而数据点会沿倾斜轨道跑到更高处，会低估。**用公式推**：
   ```ts
   metrics.thinkTop = THINK_Y + outerR * 1.02 + outerTube + 0.032
   ```
   ⚠️ 也**不能**把 `thinkTop` 算进常规 `height` —— idle/happy 不显特效时，
   算进去会让所有姿态的形象被无端缩小推远。**两条线分开走。**
2. `RobotAvatar` 抽 `reframe(pose)`：`pose === 'thinking'` 时取景上限用 `thinkTop`，
   其余用 `topWithEars`。`setPose` 里调 `reframe(next)` ⇒ 切姿态即重算相机。

**验证**：像素探针 `scripts/probe-think.cjs`（读 canvas 找最亮像素坐标）——
修前最亮像素在 `(89, 11)`（贴顶边、被裁），修后降到 `(91, 38)`（完整入画）。

## 七、🔴 全息数据点的颜色与位置

**颜色**：`M.glow` 的 `color = accent.lerp(white, 0.3)`、`emissive = accent` ——
accent 是淡蓝，**在浅灰白背景上自发光后仍是淡蓝**，对比度极低，4 颗点肉眼完全看不见。
⇒ 数据点**专建材质**：`color` 用**纯白**、`emissive = accent.lerp(white, 0.45)`。
每颗点 = 空 Group（定位）+ 白核（半径 0.032）+ 加色半透明晕（半径 0.07）。

**位置**：先在环的**局部 XY 平面**取 `(cos·r, sin·r, 0)`，
再套该环的 `rotation.x` 倾角变换到世界 —— 点必然落在环管上。
❌ 走独立的水平圆 + y 抖动会让点飘出环面，读起来像「散落的飘点」（已修）。

## 八、职业化：走配置不走图

- `robot-professions.ts`：**12 个职业**，换点缀色 + 人格提示词。
- `robot-props.ts`：道具挂点 `rig.propMounts.{left, right}`。
- 与 `PERSONAS`（职能人格）**正交**：人格决定「怎么说话」，职业决定「长什么样」。
- ⚠️ 道具只用**通用符号**（书本 / 算盘 / 听诊器），
  **不用任何真实机构徽标或制服纹样**（商用红线）。

## 九、取景与投放

- 取景一律走 `robot-astronaut.ts` 导出的 `RobotMetrics`（**自建模，尺寸是准的**）。
  ⚠️ **不要再回去按包围盒 / 骨骼猜头部位置** ——
  旧 GLB 方案踩过：`Head` 骨骼在**脖子**处、包围盒上界被耳尖顶高，胸像取景会怼到胸口。
- **形象不是圆圈里的缩略图**：有全息底座（主环 + 细环 + 柔光 + 脚下软阴影）、
  悬浮呼吸（光环跟着呼吸缩放）、身后淡主题色雾霭。
  ⚠️ **阴影不进 pivot**（跟着悬浮会像脱地）。
- `focus='full'` 全身 / `'bust'` 胸像。
- 投放点：悬浮启动器(116) / 面板头(40 胸像) / 欢迎区(168 全身) / 消息头像(30 胸像，静态)。
- ⚠️ `.robot-launcher` 尺寸必须与 `RobotCompanion.tsx` 的 `LAUNCHER_W/LAUNCHER_H` 一致，
  且**装饰层不得外扩**（`inset: 0`，别写 `130%` / 负 inset）——
  绝对定位装饰的溢出会算进 `button.scrollWidth`，触发冒烟的 `no_button_overflow` 断言。

## 十、调参入口

- `src/preview-mascot.tsx` —— `preview-mascot.html?theme=dark&accent=#xxx`，
  配合 `scripts/shot-dev.cjs` 截图肉眼核对。
- `scripts/probe-think.cjs` —— 像素级探针，判断特效是否入画。
- `scripts/shot-think.cjs` —— 按 label 定位 tile 并截图。
  ⚠️ `capturePage(rect)` 在本机 Electron 版本上**忽略 rect**，截出来仍是全页 ——
  定位信息可用但裁剪无效，需要换思路。
