import { afterEach, beforeEach, describe, expect, test } from 'bun:test'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { getSessionModel, setSessionModel } from '../../../src/bootstrap/runtime/runtimeContext.js'
import {
  getAuthProfileForModelFromSettings,
  getModelCandidatesForTier,
  normalizeModelTierValue,
  pinModelCandidate,
  selectActiveCandidate,
} from '../../../src/services/model/model.js'
import {
  clearAllModelChainSticky,
  getStickyForTier,
  setStickyForTier,
} from '../../../src/services/model/modelChainState.js'
import {
  classifyAuthChainSwitchableError,
  clearAuthChainFailureCounts,
  getAuthChainFailureCounts,
  noteAuthChainSuccess,
  tryAdvanceAuthChainOnError,
} from '../../../src/services/model/modelChainFailover.js'
import type { SettingsJson } from '../../../src/services/settings/types.js'
import { resetSettingsCache } from '../../../src/services/settings/settingsCache.js'
import { CannotRetryError } from '../../../src/services/api/withRetry.js'
import { LLMError } from '../../../src/types/llm.js'
import { getProviderForModelFromSettings } from '../../../src/services/model/model.js'

describe('model candidates / multi-auth', () => {
  let configDir: string
  let prevConfigDir: string | undefined

  beforeEach(() => {
    configDir = mkdtempSync(join(tmpdir(), 'zy-model-chain-'))
    prevConfigDir = process.env.ZY_CONFIG_DIR
    process.env.ZY_CONFIG_DIR = configDir
    clearAuthChainFailureCounts()
    clearAllModelChainSticky(null)
  })

  afterEach(() => {
    clearAuthChainFailureCounts()
    resetSettingsCache()
    if (prevConfigDir === undefined) {
      delete process.env.ZY_CONFIG_DIR
    } else {
      process.env.ZY_CONFIG_DIR = prevConfigDir
    }
    rmSync(configDir, { recursive: true, force: true })
  })

  test('normalizeModelTierValue 兼容字符串与对象', () => {
    expect(normalizeModelTierValue('m1', 'dashscope')).toEqual([
      { model: 'm1', provider: 'dashscope', candidateIndex: 0 },
    ])
    expect(normalizeModelTierValue({ provider: 'xai', model: 'grok-4.3' }, 'generic')).toEqual([
      { model: 'grok-4.3', provider: 'xai', candidateIndex: 0 },
    ])
  })

  test('normalizeModelTierValue 保留数组顺序', () => {
    const list = normalizeModelTierValue(
      [
        { provider: 'xai', model: 'grok-4.3' },
        { provider: 'dashscope', model: 'qwen3.6-plus' },
      ],
      'generic',
    )
    expect(list.map((c) => c.model)).toEqual(['grok-4.3', 'qwen3.6-plus'])
    expect(list[0]?.provider).toBe('xai')
    expect(list[1]?.provider).toBe('dashscope')
  })

  test('provider 可引用 auth.json 中的多个 generic 命名连接', () => {
    writeFileSync(
      join(configDir, 'auth.json'),
      JSON.stringify({
        'generic-primary': { provider: 'generic', baseUrl: 'https://one.example/v1' },
        'generic-backup': { provider: 'generic', baseUrl: 'https://two.example/v1' },
      }),
    )
    const list = normalizeModelTierValue([
      { provider: 'generic-primary', model: 'model-a' },
      { provider: 'generic-backup', model: 'model-b' },
    ])

    expect(list.map((candidate) => candidate.provider)).toEqual(['generic', 'generic'])
    expect(list.map((candidate) => candidate.authProfile)).toEqual([
      'generic-primary',
      'generic-backup',
    ])
  })

  test('相同模型使用 sticky 区分不同 generic 连接', () => {
    writeFileSync(
      join(configDir, 'auth.json'),
      JSON.stringify({
        'generic-primary': { provider: 'generic', baseUrl: 'https://one.example/v1' },
        'generic-backup': { provider: 'generic', baseUrl: 'https://two.example/v1' },
      }),
    )
    const settings: SettingsJson = {
      provider: 'generic',
      models: {
        standard: [
          { provider: 'generic-primary', model: 'shared-model' },
          { provider: 'generic-backup', model: 'shared-model' },
        ],
      },
    }
    const candidates = getModelCandidatesForTier('standard', settings, 'generic')
    pinModelCandidate('standard', candidates[1]!, settings)

    expect(getAuthProfileForModelFromSettings(settings, 'shared-model', 'generic')).toBe(
      'generic-backup',
    )
  })

  test('getModelCandidatesForTier 读取顶层数组', () => {
    const settings: SettingsJson = {
      provider: 'generic',
      models: {
        standard: [
          { provider: 'xai', model: 'grok-4.3' },
          { provider: 'dashscope', model: 'qwen3.6-plus' },
        ],
      },
    }
    const candidates = getModelCandidatesForTier('standard', settings, 'generic')
    expect(candidates).toHaveLength(2)
    expect(candidates[0]?.model).toBe('grok-4.3')
  })

  test('selectActiveCandidate 默认取 index 0，sticky 后取粘住项', () => {
    const settings: SettingsJson = {
      provider: 'generic',
      mainLoopModel: 'standard',
      models: {
        standard: [
          { provider: 'xai', model: 'grok-4.3' },
          { provider: 'dashscope', model: 'qwen3.6-plus' },
        ],
      },
    }
    const candidates = getModelCandidatesForTier('standard', settings, 'generic')
    expect(selectActiveCandidate(candidates, 'standard', settings)?.model).toBe('grok-4.3')

    setStickyForTier(
      'standard',
      { index: 1, provider: 'dashscope', model: 'qwen3.6-plus', reason: 'auth_failed' },
      settings,
    )
    expect(selectActiveCandidate(candidates, 'standard', settings)?.model).toBe('qwen3.6-plus')
    expect(getProviderForModelFromSettings(settings, 'qwen3.6-plus', 'generic')).toBe('dashscope')
  })

  test('models 配置重排后按候选身份保留用户选择', () => {
    const oldSettings: SettingsJson = {
      provider: 'generic',
      models: {
        standard: [
          { provider: 'deepseek', model: 'deepseek-v4-flash' },
          { provider: 'nim', model: 'nemotron' },
        ],
      },
    }
    const oldCandidates = getModelCandidatesForTier('standard', oldSettings, 'generic')
    pinModelCandidate('standard', oldCandidates[1]!, oldSettings)

    const newSettings: SettingsJson = {
      ...oldSettings,
      models: {
        standard: [
          { provider: 'nim', model: 'nemotron' },
          { provider: 'deepseek', model: 'deepseek-v4-flash' },
          { provider: 'xai', model: 'grok' },
        ],
      },
    }
    const newCandidates = getModelCandidatesForTier('standard', newSettings, 'generic')

    expect(selectActiveCandidate(newCandidates, 'standard', newSettings)).toMatchObject({
      model: 'nemotron',
      provider: 'nim',
      candidateIndex: 0,
    })
    expect(getStickyForTier('standard', newSettings)).toMatchObject({
      model: 'nemotron',
      provider: 'nim',
      index: 0,
    })
  })

  test('models 配置移除原候选后只清理失效档位', () => {
    const oldSettings: SettingsJson = {
      provider: 'generic',
      models: {
        standard: [
          { provider: 'deepseek', model: 'deepseek-v4-flash' },
          { provider: 'nim', model: 'nemotron' },
        ],
      },
    }
    const oldCandidates = getModelCandidatesForTier('standard', oldSettings, 'generic')
    pinModelCandidate('standard', oldCandidates[1]!, oldSettings)

    const newSettings: SettingsJson = {
      ...oldSettings,
      models: { standard: [{ provider: 'deepseek', model: 'deepseek-v4-flash' }] },
    }
    const newCandidates = getModelCandidatesForTier('standard', newSettings, 'generic')

    expect(selectActiveCandidate(newCandidates, 'standard', newSettings)?.model).toBe(
      'deepseek-v4-flash',
    )
    expect(getStickyForTier('standard', newSettings)).toBeNull()
  })

  test('pinModelCandidate 允许 /model 主动切换到备选 provider', () => {
    const settings: SettingsJson = {
      provider: 'generic',
      models: {
        standard: [
          { provider: 'xai', model: 'grok-4.5' },
          { provider: 'deepseek', model: 'deepseek-v4-flash' },
        ],
      },
    }
    const candidates = getModelCandidatesForTier('standard', settings, 'generic')

    pinModelCandidate('standard', candidates[1]!, settings)

    const selected = selectActiveCandidate(candidates, 'standard', settings)
    expect(selected?.model).toBe('deepseek-v4-flash')
    expect(selected?.provider).toBe('deepseek')
    expect(selected?.candidateIndex).toBe(1)
    expect(getProviderForModelFromSettings(settings, null, 'generic')).toBe('deepseek')
  })

  test('classifyAuthChainSwitchableError 仅识别重试耗尽后的 401/429', () => {
    expect(classifyAuthChainSwitchableError(new LLMError('nope', 401))).toBeNull()
    expect(classifyAuthChainSwitchableError(new LLMError('slow', 429))).toBeNull()
    expect(classifyAuthChainSwitchableError(new LLMError('overload', 529))).toBeNull()

    const wrapped = new CannotRetryError(new LLMError('x', 401), {
      model: 'm',
      thinkingConfig: { type: 'disabled' },
    })
    expect(classifyAuthChainSwitchableError(wrapped)).toBe('auth_failed')

    const rateLimited = new CannotRetryError(new LLMError('slow', 429), {
      model: 'm',
      thinkingConfig: { type: 'disabled' },
    })
    expect(classifyAuthChainSwitchableError(rateLimited)).toBe('rate_limit_exhausted')
  })

  test('无法精确定位当前 provider/model 时不推进候选链', () => {
    const settings: SettingsJson = {
      provider: 'generic',
      mainLoopModel: 'standard',
      models: {
        standard: [
          { provider: 'xai', model: 'grok-a' },
          { provider: 'dashscope', model: 'qwen-b' },
        ],
      },
      modelFailover: { enabled: true, maxConsecutiveFailures: 1 },
    }
    const err = new CannotRetryError(new LLMError('bad key', 401), {
      model: 'unknown-model',
      thinkingConfig: { type: 'disabled' },
    })

    expect(tryAdvanceAuthChainOnError('unknown-model', err, settings)).toBeNull()
    expect(getStickyForTier('standard', settings)).toBeNull()
  })

  test('tryAdvanceAuthChainOnError 达到阈值后推进', () => {
    const settings: SettingsJson = {
      provider: 'generic',
      mainLoopModel: 'standard',
      models: {
        standard: [
          { provider: 'xai', model: 'grok-a' },
          { provider: 'dashscope', model: 'qwen-b' },
        ],
      },
      modelFailover: { enabled: true, maxConsecutiveFailures: 2 },
    }

    const err = new CannotRetryError(new LLMError('bad key', 401), {
      model: 'grok-a',
      thinkingConfig: { type: 'disabled' },
    })

    // 第 1 次未达阈值
    expect(tryAdvanceAuthChainOnError('grok-a', err, settings)).toBeNull()
    // 第 2 次推进
    const advanced = tryAdvanceAuthChainOnError('grok-a', err, settings)
    expect(advanced?.next.model).toBe('qwen-b')
    expect(advanced?.reason).toBe('auth_failed')
    expect(advanced?.toIndex).toBe(1)
  })

  test('会话降级按绑定档位切换同名模型连接，保留共享默认候选', () => {
    const previous = getSessionModel()
    const settings: SettingsJson = {
      provider: 'generic',
      mainLoopModel: 'standard',
      models: {
        advanced: [
          { provider: 'xai', model: 'shared-model' },
          { provider: 'dashscope', model: 'shared-model' },
        ],
      },
      modelFailover: { enabled: true, maxConsecutiveFailures: 1 },
    }
    try {
      setSessionModel({ model: 'shared-model', provider: 'xai', tier: 'advanced' })
      const err = new CannotRetryError(new LLMError('bad key', 401), {
        model: 'shared-model',
        thinkingConfig: { type: 'disabled' },
      })
      const proposal = tryAdvanceAuthChainOnError('shared-model', err, settings, true)
      expect(proposal?.commit()).toMatchObject({ model: 'shared-model', provider: 'dashscope' })
      expect(getStickyForTier('advanced', settings)).toBeNull()
    } finally {
      setSessionModel(previous)
    }
  })

  test('共用取消控制器的 worker 分开累计失败，只有成功任务清除自己的计数', () => {
    const settings: SettingsJson = {
      models: {
        standard: [
          { model: 'same', provider: 'xai' },
          { model: 'same', provider: 'dashscope' },
        ],
      },
      modelFailover: { enabled: true, maxConsecutiveFailures: 2 },
    }
    const controller = new AbortController()
    const route = { model: 'same', provider: 'xai' as const, tier: 'standard' as const }
    const first = { counts: getAuthChainFailureCounts('session', controller, 'first'), route }
    const second = { counts: getAuthChainFailureCounts('session', controller, 'second'), route }
    const error = new CannotRetryError(new LLMError('rate limit', 429), {
      model: route.model,
      thinkingConfig: { type: 'disabled' },
    })
    expect(tryAdvanceAuthChainOnError(route.model, error, settings, false, first)).toBeNull()
    expect(tryAdvanceAuthChainOnError(route.model, error, settings, false, second)).toBeNull()
    noteAuthChainSuccess(route.model, settings, false, second)
    expect(
      tryAdvanceAuthChainOnError(route.model, error, settings, false, first)?.commit(),
    ).toMatchObject({ model: route.model, provider: 'dashscope' })
    expect(tryAdvanceAuthChainOnError(route.model, error, settings, false, second)).toBeNull()
    expect(getStickyForTier('standard', settings)).toBeNull()
  })

  test('会话级 failover 跳过被 availableModels 禁用的候选并切到后续可用候选', () => {
    writeFileSync(
      join(configDir, 'settings.json'),
      JSON.stringify({ availableModels: ['model-a', 'model-c'] }),
    )
    resetSettingsCache()
    const settings: SettingsJson = {
      models: {
        standard: [
          { model: 'model-a', provider: 'xai' },
          { model: 'model-b', provider: 'dashscope' },
          { model: 'model-c', provider: 'deepseek' },
        ],
      },
      modelFailover: { enabled: true, maxConsecutiveFailures: 1 },
    }
    const route = { model: 'model-a', provider: 'xai' as const, tier: 'standard' as const }
    const failure = { counts: getAuthChainFailureCounts('session-skip'), route }
    const error = new CannotRetryError(new LLMError('bad key', 401), {
      model: route.model,
      thinkingConfig: { type: 'disabled' },
    })
    const proposal = tryAdvanceAuthChainOnError(route.model, error, settings, true, failure)
    expect(proposal?.toIndex).toBe(2)
    expect(proposal?.commit()).toMatchObject({ model: 'model-c', provider: 'deepseek' })
  })
})
