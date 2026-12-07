import { expect, spyOn, test } from 'bun:test'
import { randomUUID } from 'node:crypto'
import { act } from 'react'
import {
  getSessionId,
  getSessionProjectDir,
  regenerateSessionId,
  switchSession,
} from '../../src/bootstrap/runtime/runtimeContext.js'
import { useLspPluginRecommendation } from '../../src/hooks/useLspPluginRecommendation.js'
import Ink from '../../src/ink/ink.js'
import * as lspRecommendation from '../../src/services/plugins/lspRecommendation.js'
import { restoreSessionStateFromLog } from '../../src/services/session-storage/sessionRestore.js'
import { AppStateProvider, useAppStateStore } from '../../src/state/AppState.js'
import { type AppStateStore, getDefaultAppState } from '../../src/state/AppStateStore.js'
import { asSessionId } from '../../src/types/ids.js'
import { createTerminalStreams } from '../_helpers/terminalStreams.js'

test('切换会话会弃用旧扫描，关闭推荐后新建会话才重新允许展示', async () => {
  const reactEnvironment = globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT?: boolean }
  const previousReactEnvironment = reactEnvironment.IS_REACT_ACT_ENVIRONMENT
  const initialSession = getSessionId()
  const initialProject = getSessionProjectDir()
  const oldScan = Promise.withResolvers<lspRecommendation.LspPluginRecommendation[]>()
  const newMatch = {
    pluginId: 'python@fixture',
    pluginName: 'Python',
    marketplaceName: 'fixture',
    isOfficial: false,
    extensions: ['.py'],
    command: 'python-lsp',
  }
  const matcher = spyOn(lspRecommendation, 'getMatchingLspPlugins').mockImplementation((file) =>
    file === 'old.ts' ? oldScan.promise : Promise.resolve([newMatch]),
  )
  const { stdout, stdin } = createTerminalStreams()
  const ink = new Ink({ stdout, stderr: stdout, stdin, exitOnCtrlC: false, patchConsole: false })
  let store: AppStateStore | undefined
  let result: ReturnType<typeof useLspPluginRecommendation> | undefined

  function Probe() {
    store = useAppStateStore()
    result = useLspPluginRecommendation()
    return null
  }

  const track = (file: string) => {
    store!.setState((previous) => ({
      ...previous,
      fileHistory: { ...previous.fileHistory, trackedFiles: new Set([file]) },
    }))
  }

  try {
    reactEnvironment.IS_REACT_ACT_ENVIRONMENT = true
    const initialState = getDefaultAppState()
    initialState.fileHistory.trackedFiles.add('old.ts')
    await act(async () =>
      ink.render(
        <AppStateProvider initialState={initialState}>
          <Probe />
        </AppStateProvider>,
      ),
    )
    expect(matcher).toHaveBeenCalledWith('old.ts')
    expect(result?.recommendation).toBeNull()

    await act(async () => {
      restoreSessionStateFromLog({}, store!.setState)
      expect(store!.getState().fileHistory.trackedFiles.size).toBe(0)
      switchSession(asSessionId(randomUUID()))
      track('new.py')
      oldScan.resolve([{ ...newMatch, pluginId: 'old@fixture' }])
    })
    expect(result?.recommendation?.pluginId).toBe(newMatch.pluginId)
    expect(result?.recommendation).toBe(store!.getState().lspRecommendation.current)

    await act(async () => result!.handleResponse('no'))
    await act(async () => track('ignored.py'))
    expect(result?.recommendation).toBeNull()
    expect(store!.getState().lspRecommendation.current).toBeNull()
    expect(matcher).not.toHaveBeenCalledWith('ignored.py')

    await act(async () => {
      expect(regenerateSessionId()).not.toBe(initialSession)
      track('new.py')
    })
    expect(result?.recommendation?.pluginId).toBe(newMatch.pluginId)
    expect(matcher.mock.calls.filter(([file]) => file === 'new.py')).toHaveLength(2)
  } finally {
    await act(async () => ink.unmount())
    reactEnvironment.IS_REACT_ACT_ENVIRONMENT = previousReactEnvironment
    matcher.mockRestore()
    switchSession(initialSession, initialProject)
  }
})
