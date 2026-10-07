import type { ReactNode } from 'react'

/* ============================================================
 * 「这次要做什么」—— 输入框上方的一排能力胶囊
 *
 * 形态换过三次，记一下为什么最后停在这里：
 *   ① 最初是五张**大卡片**横在输入框上方，默认四张标着「未配置」，
 *      把首屏最贵的位置占了，而绝大多数人打开这一页只是想打字。
 *   ② 改成输入框动作行里的一个**下拉**：噪音没了，但能力**看不见了** ——
 *      用户不知道这个产品还能生成图片和视频，入口等于没有。
 *   ③ 现在：一排**小胶囊**。找回了「一眼看到有哪些能力」，
 *      又没有找回卡片那种体量。选中态实底，未配置的只是淡一点、虚一点，
 *      **不写「未配置」三个字** —— 那四个字才是原来看起来乱的原因。
 *
 * 🔴 三条行为与卡片版、下拉版**完全一致**，换皮不换骨：
 *   ① 未配置的能力**照样可点**，点了打开设置面板（不静默失败）；
 *   ② 已配置的点一下即切换，并把起始文案填进输入框；
 *   ③ 已填的草稿**不被覆盖**（那段逻辑在 App.pickMode 里，与本组件无关）。
 *
 * ⚠️ 不用 portal。上一版的下拉是浮层，必须渲染到 body 才不会撑开
 *   `.newchat` 的滚动区；胶囊行是**普通文档流**，跟着输入框一起排，
 *   没有这个问题 —— 少一个 portal 就少一类坑。
 * ============================================================ */

export interface AbilityChip {
  key: string
  label: string
  hint: string
  icon: ReactNode
  /** 该能力是否已在设置里配置好（未配置仍可点，点了去设置） */
  ready: boolean
}

export interface AbilityChipsProps {
  options: AbilityChip[]
  /** 当前选中的能力 key */
  mode: string
  onPick: (key: string) => void
}

export function AbilityChips({ options, mode, onPick }: AbilityChipsProps) {
  return (
    <div className="nc-abilities" role="tablist" aria-label="这次要做什么">
      {options.map((o) => {
        const on = o.key === mode
        return (
          <button
            key={o.key}
            type="button"
            role="tab"
            aria-selected={on}
            className={`nc-chip ${on ? 'on' : ''} ${o.ready ? '' : 'off'}`}
            /* 未配置时把「点一下会发生什么」写进悬停提示 ——
               角标省掉了，这句提示就是唯一的说明，不能也省。 */
            title={o.ready ? o.hint : '该能力尚未配置，点一下去设置里启用'}
            onClick={() => onPick(o.key)}
          >
            <span className="nc-chip-icon">{o.icon}</span>
            <span className="nc-chip-label">{o.label}</span>
          </button>
        )
      })}
    </div>
  )
}

export default AbilityChips
