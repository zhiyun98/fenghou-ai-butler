/** 多智能体编排最小核心：并行执行成员，保留逐成员结果，允许统一取消。 */
async function runAgentTeam({ members, input, signal, runMember }) {
  if (!Array.isArray(members) || members.length < 2) throw new Error('联合会话至少需要两个智能体')
  if (members.length > 8) throw new Error('单次联合会话最多允许八个智能体')
  if (typeof runMember !== 'function') throw new Error('缺少智能体执行器')
  const settled = await Promise.allSettled(members.map((member) => runMember({ member, input, signal })))
  return settled.map((result, index) => result.status === 'fulfilled'
    ? { agentId: members[index].id, ok: true, output: result.value }
    : { agentId: members[index].id, ok: false, error: String(result.reason && result.reason.message || result.reason) })
}

module.exports = { runAgentTeam }
