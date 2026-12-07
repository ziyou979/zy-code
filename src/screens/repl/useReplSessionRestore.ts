// 会话恢复（--continue / --resume / teleport / fork）。
// 抽自 screens/REPL.tsx 1403-1665。
//
// 初始化时一次性运行，与主查询循环解耦。
// 返回 resume callback 供 getToolUseContext 传给 query engine。
// 同时包含 initialMessages mount effect（props 传入的消息恢复 readFileState）。

import { feature } from 'bun:bundle'
import type { UUID } from 'node:crypto'
import { dirname } from 'node:path'
import type React from 'react'
import { useCallback, useEffect } from 'react'
import { setCostStateForRestore } from '../../bootstrap/runtime/runtimeContext.js'
import { switchSession } from '../../bootstrap/runtime/runtimeContext.js'
import { getOriginalCwd, getSessionId } from '../../bootstrap/runtime/runtimeContext.js'
import {
  getRestorableSessionCosts,
  resetCostState,
  saveCurrentSessionCosts,
} from '../../services/cost/costTracker.js'
import { useMainLoopModel } from '../../hooks/useMainLoopModel.js'
import { initializeSessionModel } from '../../services/model/sessionModel.js'
import { resolveInitialEffortSetting } from '../../services/effort/effort.js'
import {
  type AnalyticsMetadata_I_VERIFIED_THIS_IS_NOT_CODE_OR_FILEPATHS,
  logEvent,
} from '../../services/analytics/index.js'
import {
  clearSessionMetadata,
  restoreSessionMetadata,
  cacheSessionTitle,
  getCurrentSessionTitle,
  saveAiGeneratedTitle,
  saveWorktreeState,
} from '../../services/session-storage/sessionMetadata.js'
import {
  adoptResumedSessionFile,
  resetSessionFilePointer,
} from '../../services/session-storage/transcript.js'
import { useAppStateStore, useSetAppState } from '../../state/AppState.js'
import type { ReplStoreInstance } from '../../state/replStore.js'
import type { AgentDefinition } from '../../tools/AgentTool/loadAgentsDir.js'
import type { ResumeEntrypoint } from '../../commands/types.js'
import { asSessionId } from '../../types/ids.js'
import type { LogOption } from '../../types/logs.js'
import type { Message as MessageType } from '../../types/message.js'
import { updateSessionName } from '../../services/session/concurrentSessions.js'
import { deserializeMessages } from '../../services/session-storage/conversationRecovery.js'
import { copyFileHistoryForResume } from '../../services/file-persistence/fileHistory.js'
import { executeSessionEndHooks } from '../../services/hooks/executors/lifecycle.js'
import { getSessionEndHookTimeoutMs } from '../../services/hooks/config.js'
import { createSystemMessage } from '../../services/messages/constructors.js'
import { copyPlanForFork, copyPlanForResume } from '../../services/plans/plans.js'
import {
  computeStandaloneAgentContext,
  exitRestoredWorktree,
  restoreAgentFromSession,
  restoreSessionStateFromLog,
  restoreWorktreeForResume,
} from '../../services/session-storage/sessionRestore.js'
import { processSessionStartHooks } from '../../services/session-storage/sessionStart.js'
import { generateSessionTitle } from '../../services/session-storage/sessionTitle.js'
import { reconstructContentReplacementState } from '../../services/mcp/toolResultStorage.js'
import { getCurrentWorktreeSession } from '../../services/worktree/worktree.js'

// ── 公共类型 ──────────────────────────────────────────────

export type UseReplSessionRestoreParams = {
  initialMessages: MessageType[] | undefined
  initialMainThreadAgentDefinition: AgentDefinition | undefined
  replStore: ReplStoreInstance
  // REPL 局部状态 / callback
  setInputValue: (value: string) => void
  setToolJSX: (jsx: null) => void
  setAbortController: React.Dispatch<React.SetStateAction<AbortController | null>>
  mainThreadAgentDefinition: AgentDefinition | undefined
  setMainThreadAgentDefinition: React.Dispatch<React.SetStateAction<AgentDefinition | undefined>>
  resetLoadingState: () => void
  restoreReadFileState: (messages: MessageType[], cwd: string) => void
  forceRenderTitle: React.Dispatch<React.SetStateAction<number>>
}

export type ResumeFunction = (
  sessionId: UUID,
  log: LogOption,
  entrypoint: ResumeEntrypoint,
) => Promise<void>

// ── 主 hook ──────────────────────────────────────────────

export function useReplSessionRestore({
  initialMessages,
  initialMainThreadAgentDefinition,
  replStore,
  setInputValue,
  setToolJSX,
  setAbortController,
  mainThreadAgentDefinition,
  setMainThreadAgentDefinition,
  resetLoadingState,
  restoreReadFileState,
  forceRenderTitle,
}: UseReplSessionRestoreParams): ResumeFunction {
  const setAppState = useSetAppState()
  const store = useAppStateStore()
  const mainLoopModel = useMainLoopModel()
  const agentDefinitions = store.getState().agentDefinitions

  const resume: ResumeFunction = useCallback(
    async (sessionId, log, entrypoint) => {
      const resumeStart = performance.now()
      try {
        const messages = deserializeMessages(log.messages)

        if (feature('COORDINATOR_MODE')) {
          /* eslint-disable @typescript-eslint/no-require-imports */
          const coordinatorModule =
            require('../../coordinator/coordinatorMode.js') as typeof import('../../coordinator/coordinatorMode.js')
          /* eslint-enable @typescript-eslint/no-require-imports */
          const warning = coordinatorModule.matchSessionMode(log.mode)
          if (warning) {
            /* eslint-disable @typescript-eslint/no-require-imports */
            const { getAgentDefinitionsWithOverrides, getActiveAgentsFromList } =
              require('../../tools/AgentTool/loadAgentsDir.js') as typeof import('../../tools/AgentTool/loadAgentsDir.js')
            /* eslint-enable @typescript-eslint/no-require-imports */
            getAgentDefinitionsWithOverrides.cache.clear?.()
            const freshAgentDefs = await getAgentDefinitionsWithOverrides(getOriginalCwd())
            setAppState((prev) => ({
              ...prev,
              agentDefinitions: {
                ...freshAgentDefs,
                allAgents: freshAgentDefs.allAgents,
                activeAgents: getActiveAgentsFromList(freshAgentDefs.allAgents),
              },
            }))
            messages.push(createSystemMessage(warning, 'warn'))
          }
        }

        const sessionEndTimeoutMs = getSessionEndHookTimeoutMs()
        await executeSessionEndHooks('resume', {
          getAppState: () => store.getState(),
          setAppState,
          signal: AbortSignal.timeout(sessionEndTimeoutMs),
          timeoutMs: sessionEndTimeoutMs,
        })

        const hookMessages = await processSessionStartHooks('resume', {
          sessionId,
          agentType: mainThreadAgentDefinition?.agentType,
          model: mainLoopModel,
        })
        messages.push(...hookMessages)

        if (entrypoint === 'fork') {
          void copyPlanForFork(log, asSessionId(sessionId))
        } else {
          void copyPlanForResume(log, asSessionId(sessionId))
        }

        restoreSessionStateFromLog(log, setAppState)
        if (log.fileHistorySnapshots) {
          void copyFileHistoryForResume(log)
        }

        const { agentDefinition: restoredAgent } = restoreAgentFromSession(
          log.agentSetting,
          initialMainThreadAgentDefinition,
          agentDefinitions,
        )
        setMainThreadAgentDefinition(restoredAgent)
        setAppState((prev) => ({ ...prev, agent: restoredAgent?.agentType }))
        setAppState((prev) => ({
          ...prev,
          standaloneAgentContext: computeStandaloneAgentContext(log.agentName, log.agentColor),
        }))
        void updateSessionName(log.agentName)

        restoreReadFileState(messages, log.projectPath ?? getOriginalCwd())
        resetLoadingState()
        setAbortController(null)
        replStore.setConversationId(sessionId)

        saveCurrentSessionCosts()
        switchSession(asSessionId(sessionId), log.fullPath ? dirname(log.fullPath) : null)
        // 原子操作：switchSession 后读取目标会话 sidecar/配置，reset 后立即 restore
        const targetSessionCosts = getRestorableSessionCosts(sessionId, messages)
        resetCostState()
        if (targetSessionCosts) {
          setCostStateForRestore(targetSessionCosts)
        }
        const { renameRecordingForSession } = await import('../../services/shell/asciicast.js')
        await renameRecordingForSession()
        await resetSessionFilePointer()

        clearSessionMetadata()
        restoreSessionMetadata(log)
        const modelState = initializeSessionModel(resolveInitialEffortSetting(), {
          transcriptPath: log.fullPath,
          useStartupDefaults: true,
          agentModel: restoredAgent?.model,
        })
        setAppState((prev) => ({ ...prev, ...modelState }))
        if (getCurrentSessionTitle(getSessionId())) {
          replStore.mutable.titleGenerationAttempted = true
        } else {
          replStore.mutable.titleGenerationAttempted = false
          const sid = getSessionId()
          if (sid && log.messages.length > 0) {
            const text = log.firstPrompt || ''
            if (text) {
              void generateSessionTitle(text, AbortSignal.timeout(15_000)).then((title) => {
                if (title) {
                  saveAiGeneratedTitle(sid as UUID, title)
                  cacheSessionTitle(title)
                  forceRenderTitle((n) => n + 1)
                }
              })
            }
          }
        }

        if (entrypoint !== 'fork') {
          exitRestoredWorktree()
          restoreWorktreeForResume(log.worktreeSession)
          adoptResumedSessionFile()
        } else {
          const ws = getCurrentWorktreeSession()
          if (ws) {
            saveWorktreeState(ws)
          }
        }

        if (feature('COORDINATOR_MODE')) {
          /* eslint-disable @typescript-eslint/no-require-imports */
          const { saveMode } = require('../../services/session-storage/sessionMetadata.js')
          const { isCoordinatorMode } =
            require('../../coordinator/coordinatorMode.js') as typeof import('../../coordinator/coordinatorMode.js')
          /* eslint-enable @typescript-eslint/no-require-imports */
          saveMode(isCoordinatorMode() ? 'coordinator' : 'normal')
        }

        if (replStore.mutable.contentReplacementState && entrypoint !== 'fork') {
          replStore.mutable.contentReplacementState = reconstructContentReplacementState(
            messages,
            log.contentReplacements ?? [],
          )
        }

        replStore.setMessages(() => messages)
        setToolJSX(null)
        setInputValue('')
        logEvent('zy_session_resumed', {
          entrypoint: entrypoint as AnalyticsMetadata_I_VERIFIED_THIS_IS_NOT_CODE_OR_FILEPATHS,
          success: true,
          resume_duration_ms: Math.round(performance.now() - resumeStart),
        })
      } catch (error) {
        logEvent('zy_session_resumed', {
          entrypoint: entrypoint as AnalyticsMetadata_I_VERIFIED_THIS_IS_NOT_CODE_OR_FILEPATHS,
          success: false,
        })
        throw error
      }
    },
    [
      resetLoadingState,
      setAppState,
      setToolJSX,
      initialMainThreadAgentDefinition,
      replStore,
      agentDefinitions,
      store.getState,
      setInputValue,
      mainThreadAgentDefinition?.agentType,
      mainLoopModel,
      setAbortController,
      restoreReadFileState,
      setMainThreadAgentDefinition,
      forceRenderTitle,
    ],
  )

  // 挂载时从 initialMessages 中恢复 readFileState + remote agent tasks
  useEffect(() => {
    if (initialMessages && initialMessages.length > 0) {
      restoreReadFileState(initialMessages, getOriginalCwd())
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [initialMessages?.length, store.getState, setAppState, restoreReadFileState, initialMessages])

  return resume
}
