import { expect, test } from 'bun:test'
import { createModelRouteTrace } from '../../../src/services/model/modelRouteDiagnostics.js'

test('并行任务的路由轨迹保留父调用和尝试编号，且只记连接标识', () => {
  const entries: unknown[] = []
  const common = { sessionId: 'session', chainId: 'chain', depth: 1, turn: 1 }
  const traceWorker = (agentId: string) =>
    createModelRouteTrace({ ...common, agentId, parentToolCallId: `call-${agentId}` }, (entry) =>
      entries.push(entry),
    )
  const first = traceWorker('one')
  const second = traceWorker('two')
  const from = { model: 'same-model', authProfile: 'primary', label: 'private-label' }
  const to = { model: 'same-model', authProfile: 'backup' }
  first(1)({ event: 'auth_failover_proposed', from, to, reason: 'rate_limit_exhausted' })
  second(1)({ event: 'attempt_finished', outcome: 'completed', requestId: 'request-two' })
  first(1)({
    event: 'auth_failover_resolved',
    from,
    to,
    reason: 'rate_limit_exhausted',
    outcome: 'committed',
  })
  first(2)({ event: 'route_resolved', route: to })
  expect(entries).toMatchObject([
    { agentId: 'one', parentToolCallId: 'call-one', attempt: 1, event: 'auth_failover_proposed' },
    { agentId: 'two', parentToolCallId: 'call-two', attempt: 1, requestId: 'request-two' },
    { agentId: 'one', attempt: 1, outcome: 'committed' },
    { agentId: 'one', attempt: 2, route: to },
  ])
  expect(JSON.stringify(entries)).not.toContain('private-label')
})
