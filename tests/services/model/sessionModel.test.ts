import { expect, test } from 'bun:test'
import { randomUUID } from 'node:crypto'
import { readFile, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { Command } from '@commander-js/extra-typings'
import { applyModelOptions } from '../../../src/cli/options/modelOptions.js'
import {
  getMainLoopModelOverride,
  getSessionId,
  getSessionModel,
  getSessionProjectDir,
  getStartupModelDefaults,
  setMainLoopModelOverride,
  setSessionModel,
  setStartupModelDefaults,
  switchSession,
} from '../../../src/bootstrap/runtime/runtimeContext.js'
import {
  getAuthProfileForModel,
  getMainLoopModel,
  getProviderForModel,
  normalizeModelStringForAPI,
  resolveSkillModelOptions,
} from '../../../src/services/model/model.js'
import {
  initializeSessionModel,
  selectSessionModel,
} from '../../../src/services/model/sessionModel.js'
import { resolveAgentModelRoute } from '../../../src/services/model/agent.js'
import { resolveModelRequestContext } from '../../../src/services/model/modelRequestContext.js'
import { scopeModelRequest } from '../../../src/services/model/modelRouteScope.js'
import { parseSkillFrontmatterFields } from '../../../src/skills/loadSkillsDir.js'
import {
  readSessionSidecar,
  updateSessionSidecar,
} from '../../../src/services/session-storage/sessionSidecar.js'
import { resetSettingsCache } from '../../../src/services/settings/settingsCache.js'
import { getDefaultAppState } from '../../../src/state/AppStateStore.js'
import { onChangeAppState } from '../../../src/state/onChangeAppState.js'
import { createStore } from '../../../src/state/store.js'
import { asSessionId } from '../../../src/types/ids.js'
import { createTestDataDirectory } from '../../_helpers/testDataDirectory.js'

test('并发同名模型请求使用各自的命名连接与协议，结束后恢复会话路由', async () => {
  const previous = getSessionModel()
  const data = await createTestDataDirectory('zy-agent-route')
  await data.setup()
  try {
    await writeFile(
      join(data.root, 'settings.json'),
      JSON.stringify({
        models: {
          standard: { model: 'same-model', provider: 'main' },
          advanced: { model: 'same-model', provider: 'worker' },
        },
      }),
    )
    await writeFile(
      join(data.root, 'auth.json'),
      JSON.stringify({
        main: { provider: 'generic', apiFormat: 'anthropic', baseUrl: 'http://localhost:10001' },
        worker: {
          provider: 'generic',
          apiFormat: 'openai-chat',
          baseUrl: 'http://localhost:10002',
        },
      }),
    )
    resetSettingsCache()
    const parent = { model: 'same-model', provider: 'generic' as const, authProfile: 'main' }
    setSessionModel(parent)
    const worker = resolveAgentModelRoute(undefined, parent.model, 'advanced', parent)
    expect(worker).toMatchObject({ ...parent, authProfile: 'worker', tier: 'advanced' })
    const parsedSkill = parseSkillFrontmatterFields(
      { model: 'advanced', description: 'Skill with tier model' },
      '',
      'tier-skill',
    )
    expect(parsedSkill.model).toBe('advanced')
    expect(
      parseSkillFrontmatterFields({ model: 'inherit', description: 'Inherit' }, '', 'inherit-skill')
        .model,
    ).toBeUndefined()
    expect(resolveSkillModelOptions(parsedSkill.model!)).toEqual({
      mainLoopModel: parent.model,
      modelRoute: worker,
    })
    expect(resolveAgentModelRoute('inherit', parent.model, undefined, parent)).toBe(parent)

    async function readRoute(route: typeof worker) {
      const routes = []
      async function* request() {
        await Promise.resolve()
        yield resolveModelRequestContext(parent.model)
        yield resolveModelRequestContext()
      }
      for await (const step of scopeModelRequest(
        route,
        request(),
        route && normalizeModelStringForAPI(route.model),
      )) {
        routes.push(step)
      }
      return routes
    }
    const [parentRoutes, workerRoutes] = await Promise.all([
      readRoute(parent),
      readRoute(worker && { ...worker, model: `${worker.model}[1m]` }),
    ])
    expect(parentRoutes.map(({ authProfile, apiFormat }) => [authProfile, apiFormat])).toEqual([
      ['main', 'anthropic'],
      ['main', 'anthropic'],
    ])
    expect(workerRoutes.map(({ authProfile, apiFormat }) => [authProfile, apiFormat])).toEqual([
      ['worker', 'openai-chat'],
      ['worker', 'openai-chat'],
    ])
    expect(getAuthProfileForModel(parent.model)).toBe('main')
    setSessionModel({ ...worker!, model: 'same-model[1m]' })
    expect(resolveModelRequestContext('same-model')).toMatchObject({
      provider: 'generic',
      authProfile: 'worker',
      apiFormat: 'openai-chat',
    })
  } finally {
    setSessionModel(previous)
    await data.cleanup()
    resetSettingsCache()
  }
})

test.each([
  ['low', 'light'],
  ['medium', 'balanced'],
  ['high', 'thorough'],
  ['max', 'extreme'],
])('命令行思考档位 %s 转换为会话档位 %s', (cliEffort, sessionEffort) => {
  const command = applyModelOptions(new Command()).parse(['--effort', cliEffort], { from: 'user' })
  expect(command.opts().effort).toBe(sessionEffort)
})

test('会话分别保存模型和连接，共享默认只影响新会话', async () => {
  const original = getSessionId()
  const projectDir = getSessionProjectDir()
  const originalModel = getSessionModel()
  const originalOverride = getMainLoopModelOverride()
  const data = await createTestDataDirectory('zy-session-model')
  await data.setup()
  try {
    setMainLoopModelOverride(undefined)
    const settings = join(data.root, 'settings.json')
    const setDefault = async (model: string) => {
      await writeFile(
        settings,
        JSON.stringify({ models: { standard: { provider: 'anthropic', model } } }),
      )
      resetSettingsCache()
    }
    await setDefault('first-model')
    const first = asSessionId(randomUUID())
    const second = asSessionId(randomUUID())
    const firstPath = join(data.root, `${first}.jsonl`)
    const secondPath = join(data.root, `${second}.jsonl`)
    await writeFile(firstPath, '')
    await writeFile(secondPath, '')
    switchSession(first, data.root)
    const firstStore = createStore(
      { ...getDefaultAppState(), ...initializeSessionModel(undefined) },
      onChangeAppState,
    )
    const firstSelection = {
      model: 'first-model',
      provider: 'anthropic' as const,
      authProfile: 'first-route',
    }
    firstStore.setState((prev) =>
      selectSessionModel(prev, firstSelection.model, 'light', firstSelection),
    )
    switchSession(second, data.root)
    const secondStore = createStore(
      { ...getDefaultAppState(), ...initializeSessionModel(undefined) },
      onChangeAppState,
    )
    const secondSelection = {
      model: 'second-model',
      provider: 'generic' as const,
      authProfile: 'second-route',
    }
    secondStore.setState((prev) =>
      selectSessionModel(prev, secondSelection.model, 'thorough', secondSelection),
    )
    expect(JSON.parse(await readFile(settings, 'utf8')).models.standard.model).toBe('first-model')
    expect(readSessionSidecar(firstPath)?.sessionModel).toMatchObject({
      ...firstSelection,
      effort: 'light',
    })

    await setDefault('new-default')
    expect(getMainLoopModel()).toBe('second-model')
    expect(getProviderForModel('second-model')).toBe('generic')
    expect(getAuthProfileForModel('second-model')).toBe('second-route')
    switchSession(first, data.root)
    expect(initializeSessionModel(undefined, { transcriptPath: firstPath }).effortValue).toBe(
      'light',
    )
    expect(getMainLoopModel()).toBe('first-model')
    switchSession(second, data.root)
    expect(initializeSessionModel(undefined, { transcriptPath: secondPath }).effortValue).toBe(
      'thorough',
    )
    expect(getMainLoopModel()).toBe('second-model')
    switchSession(asSessionId(randomUUID()), data.root)
    expect(initializeSessionModel(undefined).sessionModel?.model).toBe('new-default')
  } finally {
    switchSession(original, projectDir)
    setSessionModel(originalModel)
    setMainLoopModelOverride(originalOverride)
    await data.cleanup()
    resetSettingsCache()
  }
})

test('恢复及清屏按各自入口处理启动参数、旧 agent 和会话记录', async () => {
  const originalModel = getSessionModel()
  const originalOverride = getMainLoopModelOverride()
  const originalStartup = getStartupModelDefaults()
  const data = await createTestDataDirectory('zy-session-resume-model')
  await data.setup()
  try {
    await writeFile(
      join(data.root, 'settings.json'),
      JSON.stringify({ models: { standard: { provider: 'anthropic', model: 'default-model' } } }),
    )
    resetSettingsCache()
    const transcriptPath = join(data.root, `${randomUUID()}.jsonl`)
    await writeFile(transcriptPath, '')
    const resume = { transcriptPath, useStartupDefaults: true, agentModel: 'legacy-agent-model' }

    setStartupModelDefaults({})
    setMainLoopModelOverride('stale-override')
    const legacy = initializeSessionModel('balanced', resume)
    expect(legacy.sessionModel?.model).toBe('legacy-agent-model')
    expect(legacy.effortValue).toBe('balanced')
    expect(
      initializeSessionModel(undefined, { useStartupDefaults: true }).sessionModel?.model,
    ).toBe('default-model')

    updateSessionSidecar(transcriptPath, {
      sessionModel: { model: 'saved-model', provider: 'openai', effort: 'light' },
    })
    setStartupModelDefaults({ model: 'launch-model', effort: 'thorough' })
    expect(initializeSessionModel(undefined, resume).sessionModel?.model).toBe('saved-model')
    expect(initializeSessionModel(undefined, { ...resume, effortOverride: true }).effortValue).toBe(
      'thorough',
    )
    const explicit = initializeSessionModel('thorough', {
      ...resume,
      modelOverride: 'launch-model',
      effortOverride: true,
    })
    expect(explicit.sessionModel?.model).toBe('launch-model')
    expect(explicit.effortValue).toBe('thorough')
    expect(initializeSessionModel(undefined, { useStartupDefaults: true })).toEqual(explicit)
  } finally {
    setSessionModel(originalModel)
    setMainLoopModelOverride(originalOverride)
    setStartupModelDefaults(originalStartup)
    await data.cleanup()
    resetSettingsCache()
  }
})

test('白名单禁止旧会话模型后，恢复和运行时查询使用相同的回退连接', async () => {
  const originalModel = getSessionModel()
  const originalOverride = getMainLoopModelOverride()
  const data = await createTestDataDirectory('zy-session-model-allowlist')
  await data.setup()
  try {
    setMainLoopModelOverride(undefined)
    await writeFile(
      join(data.root, 'settings.json'),
      JSON.stringify({
        availableModels: ['allowed-model'],
        models: { standard: { provider: 'anthropic', model: 'allowed-model' } },
      }),
    )
    resetSettingsCache()
    const transcriptPath = join(data.root, `${randomUUID()}.jsonl`)
    await writeFile(transcriptPath, '')
    const denied = {
      model: 'denied-model',
      provider: 'openai' as const,
      authProfile: 'denied-route',
    }
    updateSessionSidecar(transcriptPath, { sessionModel: denied })
    // 白名单也可能在已有会话期间更新。
    setSessionModel(denied)
    expect(getMainLoopModel()).toBe('allowed-model')
    expect(getProviderForModel()).toBe('anthropic')
    expect(getAuthProfileForModel()).toBeUndefined()
    const state = initializeSessionModel('balanced', { transcriptPath })
    expect(state.mainLoopModelForSession).toBe('allowed-model')
    expect(state.sessionModel?.model).toBe('allowed-model')
    expect(state.effortValue).toBe('balanced')
    expect(getProviderForModel()).toBe('anthropic')
  } finally {
    setSessionModel(originalModel)
    setMainLoopModelOverride(originalOverride)
    await data.cleanup()
    resetSettingsCache()
  }
})

test('对象型 settings.model 保留显式连接，且被白名单禁用时自动回退到允许档位', async () => {
  const originalModel = getSessionModel()
  const originalOverride = getMainLoopModelOverride()
  const data = await createTestDataDirectory('zy-session-model-ref-allowlist')
  await data.setup()
  try {
    setMainLoopModelOverride(undefined)
    await writeFile(
      join(data.root, 'auth.json'),
      JSON.stringify({
        main: { provider: 'generic', apiFormat: 'anthropic', baseUrl: 'http://localhost:10001' },
        worker: {
          provider: 'generic',
          apiFormat: 'openai-chat',
          baseUrl: 'http://localhost:10002',
        },
      }),
    )
    await writeFile(
      join(data.root, 'settings.json'),
      JSON.stringify({
        model: { model: 'same-model', provider: 'worker' },
        models: { standard: { model: 'same-model', provider: 'main' } },
      }),
    )
    resetSettingsCache()
    expect(initializeSessionModel(undefined).sessionModel).toMatchObject({
      model: 'same-model',
      provider: 'generic',
      authProfile: 'worker',
    })

    await writeFile(
      join(data.root, 'settings.json'),
      JSON.stringify({
        availableModels: ['allowed-model'],
        model: { model: 'denied-model', provider: 'worker' },
        models: { standard: { model: 'allowed-model', provider: 'main' } },
      }),
    )
    resetSettingsCache()
    const fallbackState = initializeSessionModel(undefined)
    expect(fallbackState.sessionModel).toMatchObject({
      model: 'allowed-model',
      provider: 'generic',
      authProfile: 'main',
    })
    expect(fallbackState.mainLoopModelForSession).toBe('allowed-model')
  } finally {
    setSessionModel(originalModel)
    setMainLoopModelOverride(originalOverride)
    await data.cleanup()
    resetSettingsCache()
  }
})
