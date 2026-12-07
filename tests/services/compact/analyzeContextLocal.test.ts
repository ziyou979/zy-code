/**
 * analyzeContextUsageLocal 纯本地上下文分布分析测试：
 * 验证在点击状态栏上下文胶囊时只执行本地快速估算，不触发 countMessagesTokensWithAPI 网络调用。
 */
import { afterAll, describe, expect, mock, test } from 'bun:test'
import {
  createTestAssistantMessage,
  createTestUserMessage,
} from '../../_helpers/messageFixtures.js'

const tokenEstimationPath = '../../../src/services/tokenEstimation.js'
const apiPath = '../../../src/services/api/api.js'

const realTe = await import(tokenEstimationPath)
const realApi = await import(apiPath)

let apiCountCalls = 0

mock.module(tokenEstimationPath, () => ({
  ...realTe,
  countMessagesTokensWithAPI: async () => {
    apiCountCalls++
    return 999
  },
}))

mock.module(apiPath, () => ({
  ...realApi,
  toolToAPISchema: async (tool: { name: string }) => ({
    name: tool.name,
    description: `${tool.name} description`,
  }),
}))

const { analyzeContextUsageLocal } = await import('../../../src/services/compact/analyzeContext.js')

afterAll(() => {
  mock.module(tokenEstimationPath, () => ({ ...realTe }))
  mock.module(apiPath, () => ({ ...realApi }))
})

describe('analyzeContextUsageLocal', () => {
  test('仅做本地估算且不触发网络 countMessagesTokensWithAPI 调用', async () => {
    apiCountCalls = 0
    const userMsg = createTestUserMessage('请帮我总结一下当前状态栏改造方案')
    const asstMsg = createTestAssistantMessage([{ type: 'text', text: '好的，已完成设计' }], {
      uuid: 'local-1',
      messageId: 'local-m1',
    })

    const tools = [{ name: 'Read' }, { name: 'Edit' }] as unknown as Parameters<
      typeof analyzeContextUsageLocal
    >[0]['tools']

    const result = await analyzeContextUsageLocal({
      messages: [userMsg, asstMsg],
      model: 'claude-sonnet-4-5',
      getToolPermissionContext: async () => ({}) as never,
      tools,
      agentDefinitions: { activeAgents: [], allAgents: [] },
    })

    expect(apiCountCalls).toBe(0)
    expect(result.maxTokens).toBeGreaterThan(0)
    expect(result.estimatedTotalTokens).toBeGreaterThan(0)
    expect(result.categories.some((c) => c.id === 'systemTools' && c.tokens > 0)).toBe(true)
    expect(result.categories.some((c) => c.id === 'messages' && c.tokens > 0)).toBe(true)
  })
})
