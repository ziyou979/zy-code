// transcript 写路径：record* / flush 与文件写入原子助手。
// 文件写入原子助手 appendEntryToFile / readFileTailSync。

import type { UUID } from 'node:crypto'
import { closeSync, fstatSync, openSync, readSync } from 'node:fs'
import { dirname } from 'node:path'
import { getSessionId } from '../../bootstrap/runtime/runtimeContext.js'
import type { AgentId } from '../../types/ids.js'
import type { AttributionSnapshotMessage } from '../../types/logs.js'
import type { Message } from '../../types/message.js'
import type { QueueOperationMessage } from '../../types/messageQueueTypes.js'
import type { FileHistorySnapshot } from '../file-persistence/fileHistory.js'
import { getFsImplementation } from '../infra/fsOperations.js'
import { LITE_READ_BUF_SIZE } from './sessionStoragePortable.js'
import { jsonStringify } from '../infra/slowOperations.js'
import type { ContentReplacementRecord } from '../mcp/toolResultStorage.js'
import { cleanMessagesForLogging, getSessionMessages } from './logLoading.js'
import { getTranscriptPath } from './paths.js'
import { isChainParticipant } from './predicates.js'
import { getProject } from './project.js'

export type TeamInfo = {
  teamName?: string
  agentName?: string
}

// 在传递给 insertMessageChain 之前过滤已记录的消息。
// 如果不这样做，压缩后 messagesToKeep（与压缩前消息相同的 UUID）
// 被 appendEntry 去重跳过，但仍会推进 insertMessageChain 中的 parentUuid
// 游标，导致新消息从压缩前的 UUID 链接而非压缩后的摘要 — 使 compact boundary 成为孤儿。
//
// `startingParentUuidHint`：由 useLogMessages 使用，传递前一个增量切片的父级，
// 避免 O(n) 扫描重新发现它。
//
// 跳过跟踪：已记录的消息仅在它们形成前缀（出现在任何新消息之前）时
// 才作为父级跟踪。这处理了两种情况：
//  - 增长数组调用者（QueryEngine、queryHelpers、localMainSessionTask、
//    trajectory）：已记录消息总是前缀 → 被跟踪 → 新消息的
//    父链正确。
//  - 压缩（useLogMessages）：新的 CB/摘要先出现，然后是已记录的
//    messagesToKeep → 不是前缀 → 不跟踪 → CB 获得 parentUuid=null
//    （正确：在 compact boundary 处截断 --continue 链）。
// 串行化 recordTranscript 与 removeTranscriptMessage，消除 insertMessageChain 内
// await getBranch() 异步窗口期 messageSet 尚未更新导致的并发去重失效与断链。
let transcriptOpChain: Promise<unknown> = Promise.resolve()

function enqueueTranscriptOp<T>(op: () => Promise<T>): Promise<T> {
  const next = transcriptOpChain.then(op, op)
  transcriptOpChain = next.catch(() => {})
  return next
}

/**
 * 等待所有已排队的 transcript 写入/tombstone 操作完成，
 * 以便压缩写侧读取 getSessionMessages 时拿到最新的已落盘 UUID 集合。
 */
export async function waitForPendingTranscriptOps(): Promise<void> {
  await transcriptOpChain
}

export async function recordTranscript(
  messages: Message[],
  teamInfo?: TeamInfo,
  startingParentUuidHint?: UUID,
  allMessages?: readonly Message[],
): Promise<UUID | null> {
  return enqueueTranscriptOp(async () => {
    const cleanedMessages = cleanMessagesForLogging(messages, allMessages)
    const sessionId = getSessionId() as UUID
    const messageSet = await getSessionMessages(sessionId)
    const newMessages: typeof cleanedMessages = []
    let startingParentUuid: UUID | undefined =
      startingParentUuidHint && messageSet.has(startingParentUuidHint)
        ? startingParentUuidHint
        : undefined
    let seenNewMessage = false
    for (const m of cleanedMessages) {
      if (messageSet.has(m.uuid as UUID)) {
        // 仅跟踪形成前缀的跳过消息。压缩后，
        // messagesToKeep 出现在新的 CB/摘要之后，因此跳过它们。
        if (!seenNewMessage && isChainParticipant(m)) {
          startingParentUuid = m.uuid as UUID
        }
      } else {
        newMessages.push(m)
        seenNewMessage = true
      }
    }
    if (startingParentUuid === undefined && allMessages && newMessages.length > 0) {
      // startingParentUuidHint 缺失或不在磁盘 messageSet 中（例如流式 fallback 刚被 tombstone 移除、
      // compact 后首条流式消息在 .then() 之前到达、或 --resume 首屏 ignore=true 末尾有未落盘哨兵）：
      // 从 allMessages 中新消息之前查找最后一条已在 messageSet 中的链参与者，杜绝写入悬挂或空 parentUuid。
      const firstNewUuid = newMessages[0]!.uuid
      for (const m of allMessages) {
        if (m.uuid === firstNewUuid) {
          break
        }
        if (messageSet.has(m.uuid as UUID) && isChainParticipant(m)) {
          startingParentUuid = m.uuid as UUID
        }
      }
    }
    if (newMessages.length > 0) {
      await getProject().insertMessageChain(
        newMessages,
        false,
        undefined,
        startingParentUuid,
        teamInfo,
      )
    }
    // 返回最后实际记录的链参与者的 UUID，或在没有新链参与者被记录时
    // 返回前缀跟踪的 UUID。这让调用者（useLogMessages）即使在切片
    // 全部已记录（回退、/resume 场景，其中每条消息都已在 messageSet 中）
    // 时也能维护正确的父链。progress 被跳过 — 它被写入 JSONL
    // 但没有任何东西链接到它（参见 isChainParticipant）。
    const lastRecorded = newMessages.findLast(isChainParticipant)
    return (lastRecorded?.uuid as UUID | undefined) ?? startingParentUuid ?? null
  })
}

export async function recordSidechainTranscript(
  messages: Message[],
  agentId?: string,
  startingParentUuid?: UUID | null,
) {
  await getProject().insertMessageChain(
    cleanMessagesForLogging(messages),
    true,
    agentId,
    startingParentUuid,
  )
}

export async function recordQueueOperation(queueOp: QueueOperationMessage) {
  await getProject().insertQueueOperation(queueOp)
}

/**
 * 通过 UUID 从 transcript 中删除一条消息。
 * 当收到孤立消息的 tombstone 时使用。
 */
export async function removeTranscriptMessage(targetUuid: UUID): Promise<void> {
  await enqueueTranscriptOp(() => getProject().removeMessageByUuid(targetUuid))
}

export async function recordFileHistorySnapshot(
  messageId: UUID,
  snapshot: FileHistorySnapshot,
  isSnapshotUpdate: boolean,
) {
  await getProject().insertFileHistorySnapshot(messageId, snapshot, isSnapshotUpdate)
}

export async function recordAttributionSnapshot(snapshot: AttributionSnapshotMessage) {
  await getProject().insertAttributionSnapshot(snapshot)
}

export async function recordContentReplacement(
  replacements: ContentReplacementRecord[],
  agentId?: AgentId,
) {
  await getProject().insertContentReplacement(replacements, agentId)
}

/**
 * 在 switchSession/regenerateSessionId 之后重置 session 文件指针。
 * 新文件在首条 user/assistant 消息时懒创建。
 */
export async function resetSessionFilePointer() {
  getProject().resetSessionFile()
}

/**
 * 在 --continue/--resume（非 fork）之后采纳现有的 session 文件。
 * 在 switchSession + resetSessionFilePointer + restoreSessionMetadata 之后调用：
 * getTranscriptPath() 现在从切换后的 sessionId 派生恢复文件的路径，
 * 缓存保存最终 metadata（--name 标题、恢复的 mode/tag/agent）。
 *
 * 在此处设置 sessionFile — 而非等待首条用户消息时的
 * materializeSessionFile — 使退出清理处理器的 reAppendSessionMetadata
 * 可以运行（当 sessionFile 为 null 时它会中止）。没有这个，
 * `-c -n foo` + 在消息之前退出会丢失标题：内存缓存正确但从未写入。
 * 恢复的文件已存在于磁盘（我们从中加载），因此不会像新 --name
 * session 那样创建孤儿。
 *
 * skipTitleRefresh：restoreSessionMetadata 在微秒前从相同的磁盘读取填充了
 * 缓存，因此此处从尾部刷新是无操作 — 除非使用了 --name，
 * 那样会用过时的磁盘值覆盖新鲜的 CLI 标题。此次写入后，
 * 磁盘 == 缓存，后续调用（压缩、退出清理）正常吸收 SDK 写入。
 */
export function adoptResumedSessionFile(): void {
  const project = getProject()
  project.sessionFile = getTranscriptPath()
  project.reAppendSessionMetadata(true)
}

/**
 * 将 context-collapse 提交 entry 追加到 transcript。每次提交一个 entry，
 * 按提交顺序。恢复时将它们收集到有序数组中，
 * 交给 restoreFromEntries() 重建提交日志。
 */
export async function recordContextCollapseCommit(commit: {
  collapseId: string
  summaryUuid: string
  summaryContent: string
  summary: string
  firstArchivedUuid: string
  lastArchivedUuid: string
}): Promise<void> {
  const sessionId = getSessionId() as UUID
  if (!sessionId) {
    return
  }
  await getProject().appendEntry({
    type: 'marble-origami-commit',
    sessionId,
    ...commit,
  })
}

/**
 * 快照 staged 队列 + spawn 状态。在每个 ctx-agent spawn 解析后写入
 * （当 staged 内容可能已变化时）。恢复时后者优先 —
 * 加载器仅保留最新的快照 entry。
 */
export async function recordContextCollapseSnapshot(snapshot: {
  staged: Array<{
    startUuid: string
    endUuid: string
    summary: string
    risk: number
    stagedAt: number
  }>
  armed: boolean
  lastSpawnTokens: number
}): Promise<void> {
  const sessionId = getSessionId() as UUID
  if (!sessionId) {
    return
  }
  await getProject().appendEntry({
    type: 'marble-origami-snapshot',
    sessionId,
    ...snapshot,
  })
}

export async function flushSessionStorage(): Promise<void> {
  await getProject().flush()
}

/**
 * 向 session 文件追加一个 entry。如果父目录缺失则创建。
 */
/* eslint-disable custom-rules/no-sync-fs -- sync callers (exit cleanup, materialize) */
export function appendEntryToFile(fullPath: string, entry: Record<string, unknown>): void {
  const fs = getFsImplementation()
  const line = `${jsonStringify(entry)}\n`
  try {
    fs.appendFileSync(fullPath, line, { mode: 0o600 })
  } catch {
    fs.mkdirSync(dirname(fullPath), { mode: 0o700 })
    fs.appendFileSync(fullPath, line, { mode: 0o600 })
  }
}

/**
 * 用于 reAppendSessionMetadata 外部写入检查的同步尾部读取。
 * 对已打开的 fd 执行 fstat（无额外路径查找）；读取与
 * readLiteMetadata 扫描相同的 LITE_READ_BUF_SIZE 窗口。
 * 任何错误时返回空字符串，使调用者回退到无条件行为。
 */
export function readFileTailSync(fullPath: string): string {
  let fd: number | undefined
  try {
    fd = openSync(fullPath, 'r')
    const st = fstatSync(fd)
    const tailOffset = Math.max(0, st.size - LITE_READ_BUF_SIZE)
    const buf = Buffer.allocUnsafe(Math.min(LITE_READ_BUF_SIZE, st.size - tailOffset))
    const bytesRead = readSync(fd, buf, 0, buf.length, tailOffset)
    return buf.toString('utf8', 0, bytesRead)
  } catch {
    return ''
  } finally {
    if (fd !== undefined) {
      try {
        closeSync(fd)
      } catch {
        // closeSync 可能抛出；吞掉以保持返回 '' 的契约
      }
    }
  }
}
