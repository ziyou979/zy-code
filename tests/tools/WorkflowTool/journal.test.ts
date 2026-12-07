import { describe, expect, test } from 'bun:test'
import { computeAgentKey } from '../../../src/tools/WorkflowTool/runtime/journal.js'
import { createAgentFunction } from '../../../src/tools/WorkflowTool/runtime/agentApi.js'
import { createMutableBudget } from '../../../src/tools/WorkflowTool/runtime/budget.js'
import { WorkflowSemaphore } from '../../../src/tools/WorkflowTool/runtime/concurrency.js'
import type { ToolUseContext } from '../../../src/tools/tool.js'

describe('WorkflowJournal', () => {
  test('子任务在结果写入完成后才向父任务返回', async () => {
    const signal = new AbortController().signal
    const persisted = Promise.withResolvers<void>()
    const writing = Promise.withResolvers<void>()
    const steps: string[] = []
    const agent = createAgentFunction({
      toolUseContext: {} as ToolUseContext,
      semaphore: new WorkflowSemaphore(signal),
      budget: createMutableBudget(null),
      progressCtx: { taskId: 'workflow', setAppState: () => {}, outputFile: '' },
      abortSignal: signal,
      journal: {
        async appendStarted() {
          steps.push('started')
        },
        async appendResult() {
          steps.push('writing')
          writing.resolve()
          await persisted.promise
        },
      },
      async executeAgent() {
        steps.push('executed')
        return 'done'
      },
    })
    const result = agent('fixture').then((value) => {
      steps.push('returned')
      return value
    })
    await writing.promise
    expect(steps).toEqual(['started', 'executed', 'writing'])
    persisted.resolve()
    expect(await result).toBe('done')
    expect(steps.at(-1)).toBe('returned')
  })

  describe('computeAgentKey', () => {
    test('相同输入产生相同 key', () => {
      const key1 = computeAgentKey('hello', { model: 'opus' }, '')
      const key2 = computeAgentKey('hello', { model: 'opus' }, '')
      expect(key1).toBe(key2)
    })

    test('不同 prompt 产生不同 key', () => {
      const key1 = computeAgentKey('hello', undefined, '')
      const key2 = computeAgentKey('world', undefined, '')
      expect(key1).not.toBe(key2)
    })

    test('不同 prevKey 产生不同 key（链式盐）', () => {
      const key1 = computeAgentKey('hello', undefined, 'salt_a')
      const key2 = computeAgentKey('hello', undefined, 'salt_b')
      expect(key1).not.toBe(key2)
    })

    test('白名单外的 opts 字段不影响 key', () => {
      const key1 = computeAgentKey('hello', { label: 'a', phase: 'p1' }, '')
      const key2 = computeAgentKey('hello', { label: 'b', phase: 'p2' }, '')
      expect(key1).toBe(key2)
    })

    test('白名单内字段变化会改变 key', () => {
      const key1 = computeAgentKey('hello', { model: 'opus' }, '')
      const key2 = computeAgentKey('hello', { model: 'sonnet' }, '')
      expect(key1).not.toBe(key2)
    })

    test('schema 变化会改变 key', () => {
      const key1 = computeAgentKey('hello', { schema: { type: 'object' } }, '')
      const key2 = computeAgentKey('hello', { schema: { type: 'array' } }, '')
      expect(key1).not.toBe(key2)
    })

    test('key 以 v2: 前缀开头', () => {
      const key = computeAgentKey('prompt', undefined, '')
      expect(key.startsWith('v2:')).toBe(true)
    })

    test('opts 字段顺序不影响 key（稳定序列化）', () => {
      const key1 = computeAgentKey('p', { model: 'x', agentType: 'y' }, '')
      const key2 = computeAgentKey('p', { agentType: 'y', model: 'x' }, '')
      expect(key1).toBe(key2)
    })
  })
})
