/**
 * 精简状态栏聚合胶囊与交互元数据单元测试：
 * - 多厂商 Token 拆账（Anthropic / OpenAI / Google / 旧会话回退）
 * - totalSteps 累计、恢复与重置
 * - 币种费用汇总
 * - 精简胶囊与经典模式点击动作映射
 */
import { beforeEach, describe, expect, test } from 'bun:test'
import {
  getTotalSteps,
  setCostStateForRestore,
} from '../../../src/bootstrap/runtime/runtimeContext.js'
import {
  collectContextSummary,
  collectSessionStatsSummary,
  collectTokenUsageSummary,
  renderCompactStatusbarRows,
  renderStatusbarSegments,
  type StatusbarContext,
} from '../../../src/components/statusbar/renderSegments.js'
import {
  DEFAULT_MODULES,
  type ModuleConfig,
} from '../../../src/components/statusbar/statusbarModuleDefaults.js'
import { CIRCLE_FILLED, CIRCLE_UPPER_RIGHT, RADIO_OFF } from '../../../src/constants/figures.js'
import {
  addToTotalSessionCost,
  reconstructCostStateFromMessages,
  resetCostState,
} from '../../../src/services/cost/costTracker.js'
import { createCompactBoundaryMessage } from '../../../src/services/messages/constructors.js'
import {
  createTestAssistantMessage,
  createTestUserMessage,
} from '../../_helpers/messageFixtures.js'

function baseCtx(overrides?: Partial<StatusbarContext>): StatusbarContext {
  return {
    messages: [],
    mainLoopModel: 'claude-sonnet-4-5' as never,
    effortValue: undefined,
    thinkingEnabled: false,
    branch: 'main',
    gitClean: true,
    memoryRss: 256 * 1024 * 1024,
    tokensPerSecond: 117,
    avgTTFTMs: 6000,
    ...overrides,
  }
}

describe('renderCompactStatusbar', () => {
  beforeEach(() => {
    resetCostState()
  })

  test('Anthropic 与 OpenAI 混合入账时未缓存输入与总用量严格守恒', () => {
    // Anthropic：inputTokens=40（不含缓存），cacheRead=307465，cacheCreation=37952，output=10492
    addToTotalSessionCost(
      1.25,
      {
        inputTokens: 40,
        outputTokens: 10_492,
        cacheReadInputTokens: 307_465,
        cacheCreationInputTokens: 37_952,
      },
      'claude-sonnet-4-5',
      'CNY',
    )

    const summary = collectTokenUsageSummary()
    expect(summary.uncachedInput).toBe(40)
    expect(summary.cacheRead).toBe(307_465)
    expect(summary.cacheCreation).toBe(37_952)
    expect(summary.output).toBe(10_492)
    expect(summary.totalTokens).toBe(355_949)
    expect(summary.cacheHitRate).toBe(89)
    expect(summary.costsByCurrency[0]).toMatchObject({ currency: 'CNY', amount: 1.25 })

    // 追加一笔 OpenAI 口径：inputTokens=1000 已含 800 cached，未缓存应为 200
    addToTotalSessionCost(
      0.5,
      {
        inputTokens: 1000,
        outputTokens: 50,
        cacheReadInputTokens: 800,
        cacheCreationInputTokens: 0,
        extras: { inputIncludesCache: 1 },
      },
      'gpt-4o',
      'USD',
    )

    const mixed = collectTokenUsageSummary()
    expect(mixed.uncachedInput).toBe(240)
    expect(mixed.cacheRead).toBe(308_265)
    expect(mixed.cacheCreation).toBe(37_952)
    expect(mixed.output).toBe(10_542)
    expect(mixed.totalTokens).toBe(240 + 308_265 + 37_952 + 10_542)
    expect(mixed.costsByCurrency).toHaveLength(2)
    expect(getTotalSteps()).toBe(2)
  })

  test('旧会话恢复无 totalUncachedInputTokens 时按总输入安全回退，reconstruct 可恢复步数', () => {
    const a1 = createTestAssistantMessage([{ type: 'text', text: 'step 1' }], {
      uuid: 'u1',
      messageId: 'm1',
    })
    a1.message.usage = {
      inputTokens: 1000,
      outputTokens: 100,
      cacheReadInputTokens: 700,
      cacheCreationInputTokens: 0,
      extras: { inputIncludesCache: 1 },
    }
    const a2 = createTestAssistantMessage([{ type: 'text', text: 'step 2' }], {
      uuid: 'u2',
      messageId: 'm2',
    })
    a2.message.usage = {
      inputTokens: 50,
      outputTokens: 20,
      cacheReadInputTokens: 400,
      cacheCreationInputTokens: 100,
    }

    const reconstructed = reconstructCostStateFromMessages([a1, a2])
    expect(reconstructed).toBeDefined()
    expect(reconstructed?.totalSteps).toBe(2)
    expect(reconstructed?.totalUncachedInputTokens).toBe(350)

    setCostStateForRestore(reconstructed!)
    const restoredSummary = collectTokenUsageSummary()
    expect(restoredSummary.uncachedInput).toBe(350)
    expect(restoredSummary.totalTokens).toBe(350 + 1100 + 100 + 120)

    // resetCostState 应清零步数与拆账字段
    resetCostState()
    expect(getTotalSteps()).toBe(0)
    expect(collectTokenUsageSummary().totalTokens).toBe(0)
  })

  test('renderCompactStatusbarRows 输出可点击环境行与 3 个聚合胶囊并遵循显隐配置', () => {
    addToTotalSessionCost(
      0.8,
      {
        inputTokens: 40,
        outputTokens: 10_492,
        cacheReadInputTokens: 307_465,
        cacheCreationInputTokens: 37_952,
      },
      'claude-sonnet-4-5',
      'CNY',
    )

    const userMsg = createTestUserMessage('hello')
    const asstMsg = createTestAssistantMessage([{ type: 'text', text: 'hi' }], {
      uuid: 'ctx-1',
      messageId: 'ctx-m1',
    })
    asstMsg.message.usage = {
      inputTokens: 8000,
      outputTokens: 200,
      cacheCreationInputTokens: 0,
      cacheReadInputTokens: 0,
    }

    const ctx = baseCtx({ messages: [userMsg, asstMsg] })
    // 宽屏优先单行展示所有段（模型 · 目录 · 3 个聚合胶囊）
    const wideRows = renderCompactStatusbarRows(DEFAULT_MODULES, ctx, 140)
    expect(wideRows).toHaveLength(1)
    const allSegs = wideRows.flat()

    const modelSeg = allSegs.find((s) => s.id === 'model')
    expect(modelSeg?.action).toEqual({ kind: 'model' })
    expect(modelSeg?.text).not.toContain('主线程')
    expect(modelSeg?.text).not.toContain('Main thread')
    expect(modelSeg?.text).not.toContain('▾')
    expect(allSegs.some((s) => s.id === 'directory' && s.action === undefined)).toBe(true)

    const pills = allSegs.filter((s) => s.action?.kind === 'popover')
    expect(pills).toHaveLength(3)
    expect(pills.map((p) => p.action)).toEqual([
      { kind: 'popover', popoverId: 'session' },
      { kind: 'popover', popoverId: 'tokens' },
      { kind: 'popover', popoverId: 'context' },
    ])
    expect(pills[2]!.text).toMatch(new RegExp(`^${CIRCLE_UPPER_RIGHT} \\d+%$`))

    // 窄屏放不下时自动折成两行
    const narrowRows = renderCompactStatusbarRows(DEFAULT_MODULES, ctx, 52)
    expect(narrowRows).toHaveLength(2)

    // 查看子代理线程时保留子代理名称前缀
    const agentRows = renderCompactStatusbarRows(DEFAULT_MODULES, ctx, 140, {
      ...ctx,
      isAgentThread: true,
      threadLabel: '子代理任务',
      mainLoopModel: 'claude-sonnet-4-5' as never,
    })
    expect(agentRows.flat().find((s) => s.id === 'model')?.text).toContain('子代理任务 ·')

    const sessionSummary = collectSessionStatsSummary(ctx)
    expect(sessionSummary.turns).toBe(1)
    expect(sessionSummary.steps).toBe(1)

    // 隐藏 tokens/cache/cost 模块时，Token 胶囊自动隐去
    const withoutTokens: ModuleConfig[] = DEFAULT_MODULES.map((m) =>
      m.id === 'tokens' || m.id === 'cache' || m.id === 'cost' ? { ...m, visible: false } : m,
    )
    const filtered = renderCompactStatusbarRows(withoutTokens, ctx, 140)
    expect(
      filtered
        .flat()
        .filter((p) => p.action?.kind === 'popover')
        .map((p) => p.id),
    ).toEqual(['pill-session', 'pill-context'])
  })

  test('上下文进度环图标按用量比例映射且经典模式模块保留点击动作', () => {
    const emptyCtx = collectContextSummary(baseCtx({ messages: [] }))
    expect(emptyCtx?.ringGlyph).toBe(RADIO_OFF)
    expect(emptyCtx?.usedPct).toBe(0)

    const heavy = createTestAssistantMessage([{ type: 'text', text: 'heavy' }], {
      uuid: 'h-1',
      messageId: 'h-m1',
    })
    heavy.message.usage = {
      inputTokens: 185_000,
      outputTokens: 500,
      cacheCreationInputTokens: 0,
      cacheReadInputTokens: 0,
    }
    const boundary = createCompactBoundaryMessage('manual', 1000)
    expect(boundary.type).toBe('system')

    const highCtx = collectContextSummary(baseCtx({ messages: [heavy] }))
    expect(highCtx?.usedPct).toBeGreaterThanOrEqual(86)
    expect(highCtx?.ringGlyph).toBe(CIRCLE_FILLED)
    expect(highCtx?.colorToken).toBe('error')

    addToTotalSessionCost(
      0.5,
      { inputTokens: 100, outputTokens: 20, cacheReadInputTokens: 0, cacheCreationInputTokens: 0 },
      'claude-sonnet-4-5',
      'CNY',
    )
    const classicSegs = renderStatusbarSegments(DEFAULT_MODULES, baseCtx({ messages: [heavy] }))
    expect(classicSegs.find((s) => s.id === 'model')?.action).toEqual({ kind: 'model' })
    expect(classicSegs.find((s) => s.id === 'context')?.action).toEqual({
      kind: 'popover',
      popoverId: 'context',
    })
    expect(classicSegs.find((s) => s.id === 'tokens')?.action).toEqual({
      kind: 'popover',
      popoverId: 'tokens',
    })
    expect(classicSegs.find((s) => s.id === 'speed')?.action).toEqual({
      kind: 'popover',
      popoverId: 'session',
    })
  })
})
