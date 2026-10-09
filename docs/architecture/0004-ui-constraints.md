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

## 六、🔴 同特异性规则会被「后写的」**整段盖掉**（不报任何错）

CSS 里两条选择器**特异性相同**时，**后写的赢，而且是整条规则赢** ——
不是「冲突的属性各取所需」，是**前一条里没被后一条重写的属性也一并作废**。

**实测**（`.newchat-box` 输入框）：

| | 选择器 | 特异性 | 位置 |
|---|---|---|---|
| 早 | `.newchat-box` | 0,1,0 | 第 1387 行 |
| 晚 | `.composer-box` | 0,1,0 | 第 1705 行 |

后者在后 ⇒ 前者的 `align-items / padding / border-radius / box-shadow / max-width`
**全部失效**，`align-items` 变成 `.composer-box` 的 `flex-end`，
textarea 于是缩回固有宽度、贴到右边 —— 界面上看是
**「这么大一个输入框，只有右边一小条能打字」**。

这个 bug **活了三轮**，因为：

1. 不报错、不进控制台、TypeScript 也查不出（CSS 不属于它的管辖）；
2. 「改了样式但界面没变」很容易被解释成「缓存」「没重启」「改错文件」——
   于是每次都去改**别的地方**；
3. 🔴 **根因是当时没有任何断言量「宽度」**。防回归断言漏掉的维度，
   就是 bug 能长期潜伏的维度。

**修法**：把选择器提到 0,2,0 —— `.composer-box.newchat-box`（两个类名写在同一个元素上）。
里面那根 textarea 同理：`.composer-box textarea` 是 **0,1,1**，
会压掉 `.newchat-textarea` 的 0,1,0，所以写成
`.composer-box.newchat-box textarea.newchat-textarea`。

**现在的守卫**：冒烟量 `.newchat-box` 与其 textarea 的 `getBoundingClientRect().width` 之比，
断言 `newchat_textarea_full_width`（`>= 90%`）。反证过：把选择器退回 0,1,0，
`ta_ratio` 从 95 掉到 **21**，这条立刻红。

**通用教训**：改一个元素的样式「看起来没生效」时，**先去数特异性**，
别先怀疑缓存。两条同特异性的规则写在不同地方，是这类 bug 的温床。

### 同源的三次变体（2026-10-09 一次改动里连踩三次，一起记）

同一个坑有几种长得不一样的形态，别只认第一种：

1. **规则挂在「不存在的元素」上**。我把 `.composer-box.newchat-box .newchat-context { margin-left:auto }`
   写在样式表里，可那个包裹层已经被我删掉了 —— 规则不报错、不生效，
   几何**一个像素都没变**，表现和「被覆盖」一模一样。
   ⇒ 症状是「改了没反应」时，**先确认目标元素真的在 DOM 里**，再怀疑特异性。
2. **简写把你要的属性又设回去了**。反证时给 `.cc-wrap` 加 `flex-basis:100%`，
   可同一条规则里**写在后头的** `flex: 0 1 auto` 是简写 ⇒ 把 basis 重置回 `auto`，
   桩完全没生效（第二次踩，第一次是 `margin-left` 被 `margin: … auto …` 抵消）。
   ⇒ 改 flex 相关属性时，**别把简写和长写混在同一条规则里**；要覆盖简写就写在它后面。
3. **左右都是 `auto` ⇒ 元素被居中，不是被推到一边**。
   `.cc-wrap` 的基准是 `margin: 7px auto 0`。在 flex 行里补一句 `margin-left:auto`
   并**不会**把它推到右边 —— 左右同时 auto 会把剩余空间**对半分**，效果是居中。
   ⇒ 想「推出左空白、贴右」，必须 `margin-left:auto` **且** `margin-right:0`。

### 还有一条不属于 CSS、但症状一模一样：目标元素被换掉了

移动 JSX 块时（例如把 `ComposerContext` 从独立一行搬进动作行），
**样式会跟着元素走，但选择器不会**。搬完要做的第一件事是
`grep` 一遍旧选择器还在不在、新位置有没有对应的规则。

## 七、验证方式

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
