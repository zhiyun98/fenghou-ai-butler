# 0004 · 界面约束清单（CSS / 滚动 / 视图骨架）

> 从 `MEMORY.md` 拆出的**可查手册**。这些都是踩过的坑，改界面前先扫一遍。
> 目标：不要在已经付过学费的地方再付一次。

## 一、视图骨架

`.workspace-view` 是侧边栏各视图的公共外壳：

- 页头**只允许一处渲染** ⇒ `.panel-head` 要 `display:none`（否则标题出现两次）。
- 内边距**只由 `.view-body` 给 28px**，别在别处再加，否则叠加成双倍留白。
- `.view-body > .overlay` 必须 `pointer-events: none`，否则会吃掉整页点击。

## 二、🔴 装饰层不许向「可滚动容器」外溢出

给 `overflow: auto / scroll` 的容器加 `::before` / `::after`（或 `transform` 放大、位移）时，
**绝不能用负 `inset` 外扩**。

**原因**：绝对定位装饰层的溢出会计入祖先的 `scrollWidth / scrollHeight` ⇒
**内容明明装得下，却凭空出现滚动条**。

**实测**（`.newchat::before` 极光背景，`inset: -10%`）：
| | 数值 |
|---|---|
| 内容实高 / 容器高 | 377px / 619px（本该无滚动）|
| 横向 | `scrollW 1081 / clientW 983` —— 差 98 = 983×10% |
| 纵向 | `scrollH 681 / clientH 619` —— 差 62 = 619×10% |

连锁反应：先出横向滚动条 → 横向条吃掉 16px 高度（635→619）→ **连带触发纵向滚动条**。

**修法**：`inset: 0`。柔和感本来就由 `background-size: 180%` + 位移动画提供，不需要真的溢出。

**例外**：祖先为 `position: fixed` 时安全 —— fixed 不参与文档滚动区域
（如 `.robot-launcher::after` 的 `inset:-4px` 实测 html/body `scrollH == clientH`）。

要在视觉上超出容器，**必须外层再套一个 `overflow: hidden` 的定位容器**，
不能让装饰层直接溢出。

## 三、🔴 新视图的面板要自己承担滚动

祖先 `.workspace-view` 是 `overflow: hidden`。面板自己不滚，**超出视口的内容会被直接裁掉、
用户够不到**（实测底部 68px 丢失，最后一张卡片永远看不见）。

```css
.my-view-panel {
  min-height: 0;        /* ⚠️ 不能省：flex 子项默认 min-height:auto 会撑着不收缩 */
  overflow-y: auto;
  overflow-x: hidden;
}
```

**排查法**：沿祖先链打印 `overflowY` + `scrollHeight/clientHeight`，一眼看清「谁在滚」。
参考实现见 `app/main.cjs` 的 `--shot` 分支里的 `chain` 探针。

判断修好了没：溢出量 `> 0` 时，必须 `overflowY !== 'visible'` 且 `scrollHeight > clientHeight`
（即**面板自己可滚**），而不是把溢出丢给不可滚的祖先。

## 四、🔴 多子项容器用 flex 不用 grid

`display: grid` 默认 `align-content: stretch`，会把子项**拉高撑满剩余空间** ——
免责条、提示条这类矮元素会被拉成一大块空白。

```css
.my-panel { display: flex; flex-direction: column; gap: 14px; }
.my-panel > * { flex: none; }
```

## 五、样式类名隔离

新视图的样式**用独立前缀**（如 `rp-*` / `role-profile-*`），
**别复用 `.tool-row` / `.ability-*` / `.behavior-row`** ——
这些类名会被冒烟的「工具授权区行数」断言统计进去，导致无关的断言失败。

已有前缀约定：
| 前缀 | 归属 |
|---|---|
| `.inbox-*` / `.appr-*` | 收件箱 |
| `.rp-*` / `.role-profile-*` | 行业速览 |
| `.behavior-row` | 窗口行为开关 |
| `.task-allow-tools` | 「允许调用工具」开关 |
| `.dock-*` | 用户菜单 |

## 六、验证方式

```bash
# 必须先把源码构建进 dist，冒烟跑的是产物
npm run build
node scripts/launch.mjs --smoke "--shot=<目录>"
```

产物截图（7 张）：
`01-light` / `01b-abilities` / `02-conv-menu` / `02-dark-dock` / `03-dark` /
`04-profile-light` / `05-profile-dark`

**两个坑**：
1. 切主题**不能复用 `pickTheme`**（它点的是设置面板里的 `.seg-item`，切到新视图时面板是关着的）
   ⇒ 会得到「两张截图一模一样」。改用
   `document.documentElement.setAttribute('data-theme', 'dark')`。
2. **独立 electron 脚本拿不到主进程注册的 IPC handler** ⇒ 新视图的截图/探针必须
   **内嵌进冒烟流程**（`app/main.cjs` 的 `--shot` 分支），别写独立脚本（会卡在「正在读取」）。

诊断脚本：
- `scripts/diag-scroll.cjs` —— 扫侧边栏全部视图的滚动溢出；`DIAG_VIEW=current` 看当前视图明细。
- `scripts/diag-btn.cjs` —— 列出 `scrollWidth` 超标的按钮及其子节点。
- `scripts/shot-dev.cjs` —— dev 态截图（`OPEN_PANEL=0` 可关掉机器人面板）。
