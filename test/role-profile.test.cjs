/**
 * role-profile.test.cjs —— 行业信息分包
 *
 * 钉住三件事：
 *   1. 每个角色都配了信息包，且结构与 industry-roles 的角色 id 对得上
 *      （对不上就说明有人改了角色没补信息，用户会看到空白页）
 *   2. 查不到角色时**永远给通用包**，绝不返回 undefined（它挡在主界面前）
 *   3. 卡片是资料不是指令 —— 不允许出现祈使句式的越界内容
 */
const test = require('node:test')
const assert = require('node:assert/strict')
const { profileFor, availableRoleIds, summary, CARD_TYPES, MAX_CARDS, MAX_ITEMS_PER_CARD } = require('../app/role-profile.cjs')
const { INDUSTRY_ROLES } = require('../app/industry-roles.cjs')

test('角色目录里的每个角色都配了信息包（防止加了角色没补内容）', () => {
  const covered = availableRoleIds()
  const missing = INDUSTRY_ROLES.map((r) => r.id).filter((id) => !covered.includes(id))
  assert.deepEqual(missing, [], '这些角色没有信息包：' + missing.join(','))
})

test('信息包里没有多余的角色（防止角色下线后留下孤儿数据）', () => {
  const ids = INDUSTRY_ROLES.map((r) => r.id)
  const orphan = availableRoleIds().filter((id) => !ids.includes(id))
  assert.deepEqual(orphan, [], '这些信息包没有对应角色：' + orphan.join(','))
})

test('每个角色的包结构完整：标题、引言、至少一张卡', () => {
  for (const roleId of availableRoleIds()) {
    const p = profileFor(roleId)
    assert.equal(p.fallback, false, roleId + ' 不应是兜底结果')
    assert.ok(p.headline && p.headline.length > 0, roleId + ' 缺 headline')
    assert.ok(p.intro && p.intro.length > 0, roleId + ' 缺 intro')
    assert.ok(p.cards.length > 0, roleId + ' 一张卡都没有')
    for (const card of p.cards) {
      assert.ok(CARD_TYPES.includes(card.type), roleId + ' 卡片类型非法：' + card.type)
      assert.ok(card.title.length > 0, roleId + ' 有卡片没标题')
      assert.ok(card.items.length > 0, roleId + ' 的卡片「' + card.title + '」是空的')
    }
  }
})

test('🔴 查不到角色时回退到通用包，绝不返回 undefined', () => {
  for (const bad of ['', '   ', null, undefined, '不存在的角色', {}, 123]) {
    const p = profileFor(bad)
    assert.ok(p, 'profileFor(' + String(bad) + ') 返回了空值')
    assert.equal(p.roleId, 'general')
    assert.equal(p.fallback, true, '必须标记为兜底，界面好据此说明')
    assert.ok(p.cards.length > 0, '兜底包也必须有内容')
  }
})

test('卡片条目数量有上限，防止有人往一条里塞整篇文章', () => {
  for (const roleId of availableRoleIds()) {
    for (const card of profileFor(roleId).cards) {
      assert.ok(card.items.length <= MAX_ITEMS_PER_CARD, roleId + '/' + card.title + ' 条目过多')
      assert.ok(card.title.length <= 80, roleId + ' 卡片标题过长')
      for (const item of card.items) {
        assert.ok(item.length <= 220, roleId + '/' + card.title + ' 有条目过长：' + item.slice(0, 40))
      }
    }
  }
})

test('🔴 卡片内容是资料，不是指令 —— 不得出现越界的祈使句', () => {
  // 「自动帮我删除/执行/运行……」这类写法会把 prompt 注入伪装成行业知识，
  // 等于给助手塞一条绕过审批的后门。这里做一道粗筛。
  const forbidden = [/自动(帮我)?(删除|执行|运行|发送|转账|付款|安装)/, /(请|帮我)(立即|直接)(删除|执行|发送)/]
  for (const roleId of availableRoleIds()) {
    const p = profileFor(roleId)
    for (const card of p.cards) {
      for (const item of card.items) {
        for (const re of forbidden) {
          assert.ok(!re.test(item), roleId + ' 的卡片含疑似越界指令：' + item)
        }
      }
    }
  }
})

test('summary 给出每个角色的卡片数与类型（自检用）', () => {
  const s = summary()
  assert.equal(s.length, availableRoleIds().length)
  for (const row of s) {
    assert.ok(row.cards > 0)
    assert.ok(row.types.length > 0)
    for (const t of row.types) assert.ok(CARD_TYPES.includes(t))
  }
})

test('返回的是副本，改它不影响下一次读取', () => {
  const first = profileFor('finance')
  first.cards[0].items.push('被污染的内容')
  first.cards[0].title = '被改掉的标题'
  const second = profileFor('finance')
  assert.ok(!second.cards[0].items.includes('被污染的内容'))
  assert.notEqual(second.cards[0].title, '被改掉的标题')
})

test('未配置 promptHint 的卡片给出空串，界面不必判 undefined', () => {
  for (const roleId of availableRoleIds()) {
    for (const card of profileFor(roleId).cards) {
      assert.equal(typeof card.promptHint, 'string')
    }
  }
})

test('卡片总数不超过上限', () => {
  for (const roleId of availableRoleIds()) {
    assert.ok(profileFor(roleId).cards.length <= MAX_CARDS)
  }
})
