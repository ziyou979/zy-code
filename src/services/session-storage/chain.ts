// 对话链构建：从 transcript JSONL 重建 user/assistant/attachment/system 链。
// 处理 compact boundary、孤立并行 tool_result 恢复、抓首条 prompt 等。

import type { UUID } from 'node:crypto'
import { logEvent } from '../analytics/index.js'
import { builtInCommandNames } from '../../commands/index.js'
import { COMMAND_NAME_TAG } from '../../constants/xml.js'
import type { TokenUsage } from '../../types/llm.js'
import type { AttributionSnapshotMessage } from '../../types/logs.js'
import {
  type FileHistorySnapshotMessage,
  type SerializedMessage,
  type TranscriptMessage,
} from '../../types/logs.js'
import type { Message, SystemCompactBoundaryMessage } from '../../types/message.js'
import type { FileHistorySnapshot } from '../file-persistence/fileHistory.js'
import { logError } from '../infra/log.js'
import { extractTag, isCompactBoundaryMessage } from '../messages/predicates.js'
import { isTranscriptUserRoot } from './predicates.js'

const SKIP_FIRST_PROMPT_PATTERN = /^(?:\s*<[a-z][\w-]*[\s>]|\[Request interrupted by user[^\]]*\])/

export function extractFirstPrompt(transcript: TranscriptMessage[]): string {
  const textContent = getFirstMeaningfulUserMessageTextContent(transcript)
  if (textContent) {
    let result = textContent.replace(/\n/g, ' ').trim()

    // 存储一个合理长度的版本用于显示时截断
    // 实际截断将在显示时根据终端宽度应用
    if (result.length > 200) {
      result = `${result.slice(0, 200).trim()}…`
    }

    return result
  }

  return 'No prompt'
}

/**
 * 获取最后一条已处理的用户消息（即在任何非用户消息出现之前）。
 * 用于确定 session 是否有有效的用户交互。
 */
export function getFirstMeaningfulUserMessageTextContent<T extends Message>(
  transcript: T[],
): string | undefined {
  for (const msg of transcript) {
    if (msg.type !== 'user' || msg.isMeta) {
      continue
    }
    // 跳过压缩摘要消息 - 它们不应被视为首条 prompt
    if ('isCompactSummary' in msg && msg.isCompactSummary) {
      continue
    }

    const content = msg.message?.content
    if (!content) {
      continue
    }

    // 收集所有文本值。content 恒为 UserContentBlock[](加载边界已归一),遍历所有
    // 文本块,以免遗漏隐藏在 <ide_selection>/<ide_opened_file> 块后面的真实 prompt。
    const texts: string[] = []
    for (const block of content) {
      if (block.type === 'text' && block.text) {
        texts.push(block.text)
      }
    }

    for (const textContent of texts) {
      if (!textContent) {
        continue
      }

      const commandNameTag = extractTag(textContent, COMMAND_NAME_TAG)
      if (commandNameTag) {
        const commandName = commandNameTag.replace(/^\//, '')

        // 如果是内置命令，它不太可能提供有意义的上下文（例如 `/model sonnet`）
        if (builtInCommandNames().has(commandName)) {
          continue
        } else {
          // 否则，对于自定义命令，仅在有参数时保留（例如 `/review reticulate splines`）
          const commandArgs = extractTag(textContent, 'command-args')?.trim()
          if (!commandArgs) {
            continue
          }
          // 返回清洁格式化的命令而非原始 XML
          return `${commandNameTag} ${commandArgs}`
        }
      }

      // 以 ! 前缀格式化 bash 输入（如用户输入的那样）。在通用 XML 跳过
      // 之前检查，使 bash 模式 session 获得有意义的标题。
      const bashInput = extractTag(textContent, 'bash-input')
      if (bashInput) {
        return `! ${bashInput}`
      }

      // 跳过无意义的消息（本地命令输出、hook 输出、
      // 自主 tick prompt、任务通知、纯 IDE metadata 标签）
      if (SKIP_FIRST_PROMPT_PATTERN.test(textContent)) {
        continue
      }

      return textContent
    }
  }
  return undefined
}

export function removeExtraFields(transcript: TranscriptMessage[]): SerializedMessage[] {
  return transcript.map((m) => {
    const { isSidechain, parentUuid, ...serializedMessage } = m
    return serializedMessage
  })
}

type PreservedSegment = NonNullable<
  SystemCompactBoundaryMessage['compactMetadata']['preservedSegment']
>

type HistoricalSuffix = { boundaryUuid: string; segment: PreservedSegment }
const historicalSuffixes = new WeakMap<
  Map<string, TranscriptMessage>,
  Map<string, HistoricalSuffix>
>()

/**
 * 统计候选分支在 subtreeUuids 内的消息数（主链祖先 + 同 message.id 并行兄弟及 tool_result），
 * 用于旧版前缀压缩存在同尾节点多分支时与 compactMetadata.messagesSummarized 对照消歧。
 */
function countSubtreeBranchMessages(
  messages: Map<string, TranscriptMessage>,
  subtreeUuids: Set<string>,
  leafUuid: string,
): number {
  const branchUuids = new Set<string>()
  const assistantMsgIds = new Set<string>()
  let cur = messages.get(leafUuid)
  while (cur && subtreeUuids.has(cur.uuid) && !branchUuids.has(cur.uuid)) {
    branchUuids.add(cur.uuid)
    if (cur.type === 'assistant' && cur.message.id) {
      assistantMsgIds.add(cur.message.id)
    }
    cur =
      cur.parentUuid && subtreeUuids.has(cur.parentUuid) ? messages.get(cur.parentUuid) : undefined
  }
  if (assistantMsgIds.size > 0) {
    for (const uuid of subtreeUuids) {
      const m = messages.get(uuid)
      if (m && m.type === 'assistant' && m.message.id && assistantMsgIds.has(m.message.id)) {
        branchUuids.add(uuid)
      }
    }
    for (const uuid of subtreeUuids) {
      const m = messages.get(uuid)
      if (
        m &&
        m.type === 'user' &&
        m.parentUuid &&
        branchUuids.has(m.parentUuid) &&
        Array.isArray(m.message?.content) &&
        m.message.content.some((b) => b.type === 'tool_result')
      ) {
        branchUuids.add(uuid)
      }
    }
  }
  return branchUuids.size
}

/**
 * 在旧版前缀压缩（logicalParentUuid === tailUuid）的多分支冷子树中选择恢复目标叶节点：
 * 1) 先收敛到拥有真实对话叶的 user/assistant 终端祖先（对齐 logLoading 叶子剪枝），避免旁挂 system/attachment 抢占末端；
 * 2) 若仍有多条分支且 boundary 记录了 messagesSummarized，优先匹配消息数一致的分支；
 * 3) 最后按最新 timestamp（同时间戳取更大 entryIndex）择优。
 */
function selectLegacyPrefixColdBranchTip(
  messages: Map<string, TranscriptMessage>,
  entryIndex: Map<string, number>,
  subtreeUuids: Set<string>,
  childrenByParent: Map<string, string[]>,
  boundary: TranscriptMessage,
): string | undefined {
  const hasUserAssistantChild = new Set<string>()
  const terminals: string[] = []
  for (const uuid of subtreeUuids) {
    const msg = messages.get(uuid)
    if (
      msg &&
      (msg.type === 'user' || msg.type === 'assistant') &&
      msg.parentUuid &&
      subtreeUuids.has(msg.parentUuid)
    ) {
      hasUserAssistantChild.add(msg.parentUuid)
    }
    if ((childrenByParent.get(uuid)?.length ?? 0) === 0) {
      terminals.push(uuid)
    }
  }
  if (terminals.length === 0) {
    return undefined
  }

  const conversationalLeafSet = new Set<string>()
  for (const terminal of terminals) {
    const walkSeen = new Set<string>()
    let cur = messages.get(terminal)
    while (cur && subtreeUuids.has(cur.uuid) && !walkSeen.has(cur.uuid)) {
      walkSeen.add(cur.uuid)
      if (cur.type === 'user' || cur.type === 'assistant') {
        if (!hasUserAssistantChild.has(cur.uuid)) {
          conversationalLeafSet.add(cur.uuid)
        }
        break
      }
      cur =
        cur.parentUuid && subtreeUuids.has(cur.parentUuid)
          ? messages.get(cur.parentUuid)
          : undefined
    }
  }

  let candidates = conversationalLeafSet.size > 0 ? [...conversationalLeafSet] : terminals
  if (candidates.length > 1 && isCompactBoundaryMessage(boundary)) {
    const expectedCount = boundary.compactMetadata?.messagesSummarized
    if (typeof expectedCount === 'number' && Number.isInteger(expectedCount) && expectedCount > 0) {
      const matched = candidates.filter(
        (uuid) => countSubtreeBranchMessages(messages, subtreeUuids, uuid) === expectedCount,
      )
      if (matched.length > 0) {
        candidates = matched
      }
    }
  }

  let chosenUuid = candidates[0]!
  let bestTime = -Infinity
  let bestIdx = -1
  for (const uuid of candidates) {
    const msg = messages.get(uuid)
    const parsedTime = msg ? Date.parse(msg.timestamp) : NaN
    const time = Number.isNaN(parsedTime) ? -Infinity : parsedTime
    const idx = entryIndex.get(uuid) ?? -1
    if (time > bestTime || (time === bestTime && idx > bestIdx)) {
      bestTime = time
      bestIdx = idx
      chosenUuid = uuid
    }
  }
  return chosenUuid
}

/**
 * 在搬迁 headUuid→anchorUuid 之前，根据 boundary.logicalParentUuid 精确重连压缩前冷分支：
 * - 情况 A（logicalParentUuid 已指向保留段外节点）：仅沿该活跃链回溯并改挂其踏入 preservedUuids 的根节点，不触碰废弃分支；
 * - 情况 B（logicalParentUuid 落在保留段内，但非前缀保留末尾）：直接改回 preKeepParentUuid，避免误挂 tail 之后的回退废弃分支；
 * - 情况 C（旧版前缀保留，logicalParentUuid === tailUuid）：仅在 tailUuid 的直接冷后继子树中择优恢复单条分支，排除内部节点分叉的死分支。
 */
function relinkPreBoundaryColdSegment(
  messages: Map<string, TranscriptMessage>,
  entryIndex: Map<string, number>,
  preservedUuids: Set<string>,
  lastSeg: PreservedSegment,
  lastSegBoundaryUuid: string | undefined,
  lastSegBoundaryIdx: number,
  preKeepParentUuid: UUID | null,
): void {
  const boundary = lastSegBoundaryUuid ? messages.get(lastSegBoundaryUuid) : undefined
  if (!boundary || !lastSegBoundaryUuid || !('logicalParentUuid' in boundary)) {
    return
  }
  const logicalParentUuid = boundary.logicalParentUuid as UUID | null | undefined
  if (logicalParentUuid === undefined || logicalParentUuid === null) {
    return
  }

  // 情况 A：boundary 已精确锚定保留段外且真实存在的冷节点（新版 'from' 末端 / 'up_to' / 中段保留）
  const isDangling = !messages.has(logicalParentUuid)
  if (!isDangling && !preservedUuids.has(logicalParentUuid)) {
    const walkBackSeen = new Set<string>()
    let cur = messages.get(logicalParentUuid)
    while (cur && !walkBackSeen.has(cur.uuid)) {
      walkBackSeen.add(cur.uuid)
      if (cur.parentUuid && preservedUuids.has(cur.parentUuid)) {
        messages.set(cur.uuid, { ...cur, parentUuid: preKeepParentUuid })
        break
      }
      cur = cur.parentUuid ? messages.get(cur.parentUuid) : undefined
    }
    return
  }

  // 情况 B：后缀保留、指向保留段内部（非 tailUuid）或后缀保留下的悬挂指针 ——
  // 压缩时刻活跃链结束于保留段；其余后缀分支必为废弃分支，直接改回 preKeepParentUuid
  const isPrefixKeep = lastSeg.anchorUuid === lastSegBoundaryUuid
  const isLegacyPrefixFallback =
    isPrefixKeep && (logicalParentUuid === lastSeg.tailUuid || isDangling)
  const tailIdx = entryIndex.get(lastSeg.tailUuid) ?? -1
  if (!isLegacyPrefixFallback || tailIdx < 0) {
    messages.set(lastSegBoundaryUuid, {
      ...boundary,
      logicalParentUuid: preKeepParentUuid,
    })
    return
  }

  // 情况 C：旧版前缀保留（anchorUuid === boundary.uuid 且 logicalParentUuid === tailUuid）
  const childrenByParent = new Map<string, string[]>()
  for (const [uuid, msg] of messages) {
    const idx = entryIndex.get(uuid)
    if (
      idx === undefined ||
      idx <= tailIdx ||
      idx >= lastSegBoundaryIdx ||
      preservedUuids.has(uuid) ||
      msg.isSidechain ||
      !msg.parentUuid
    ) {
      continue
    }
    const group = childrenByParent.get(msg.parentUuid)
    if (group) {
      group.push(uuid)
    } else {
      childrenByParent.set(msg.parentUuid, [uuid])
    }
  }

  // 仅从 tailUuid 的直接子节点展开 BFS，彻底排除从 headUuid 等保留段内部节点分叉的废弃分支
  const subtreeUuids = new Set<string>()
  const queue = [...(childrenByParent.get(lastSeg.tailUuid) ?? [])]
  while (queue.length > 0) {
    const uuid = queue.shift()!
    if (subtreeUuids.has(uuid)) {
      continue
    }
    subtreeUuids.add(uuid)
    const children = childrenByParent.get(uuid)
    if (children) {
      for (const child of children) {
        if (!subtreeUuids.has(child)) {
          queue.push(child)
        }
      }
    }
  }

  if (subtreeUuids.size === 0) {
    messages.set(lastSegBoundaryUuid, {
      ...boundary,
      logicalParentUuid: preKeepParentUuid,
    })
    return
  }

  const chosenTipUuid = selectLegacyPrefixColdBranchTip(
    messages,
    entryIndex,
    subtreeUuids,
    childrenByParent,
    boundary,
  )
  if (!chosenTipUuid) {
    messages.set(lastSegBoundaryUuid, {
      ...boundary,
      logicalParentUuid: preKeepParentUuid,
    })
    return
  }

  // 仅把选中分支挂载到 tailUuid 的根节点改挂到 preKeepParentUuid，不扰动其余废弃分支
  const walkBackSeen = new Set<string>()
  let cur = messages.get(chosenTipUuid)
  while (cur && !walkBackSeen.has(cur.uuid)) {
    walkBackSeen.add(cur.uuid)
    if (cur.parentUuid === lastSeg.tailUuid) {
      messages.set(cur.uuid, { ...cur, parentUuid: preKeepParentUuid })
      break
    }
    if (!cur.parentUuid || !subtreeUuids.has(cur.parentUuid)) {
      break
    }
    cur = messages.get(cur.parentUuid)
  }

  messages.set(lastSegBoundaryUuid, {
    ...boundary,
    logicalParentUuid: chosenTipUuid as UUID,
  })
}

/**
 * 压缩后将保留段重新拼接回链中。
 *
 * 保留的消息在 JSONL 中保持其原始的压缩前 parentUuid
 * （recordTranscript 去重跳过了它们 — 无法重写）。
 * 内部链（keep[i+1]→keep[i]）完整；只有端点需要修补：
 * head→anchor，以及 anchor 的其他子节点→tail。anchor 在
 * 后缀保留时是最后一个摘要，在前缀保留时是 boundary 本身。
 *
 * 只有最后一个 seg-boundary 被重新链接 — 更早的 seg 已被
 * 摘要进其中。冷热分离后不再删除 boundary 前消息；仅归零
 * 过时 usage。UI 上翻靠冷历史，API/token 只看 boundary 后。
 *
 * 原地修改 Map。
 */
export function applyPreservedSegmentRelinks(messages: Map<string, TranscriptMessage>): void {
  // 找到绝对最后的 boundary 和最后的 seg-boundary（可能不同：
  // 响应式压缩后手动 /compact → seg 是过时的）。
  let lastSeg: PreservedSegment | undefined
  let lastSegBoundaryUuid: string | undefined
  let lastSegBoundaryIdx = -1
  let absoluteLastBoundaryIdx = -1
  const entryIndex = new Map<string, number>()
  const suffixes = new Map<string, HistoricalSuffix>()
  let i = 0
  for (const entry of messages.values()) {
    const idx = i++
    entryIndex.set(entry.uuid, idx)
    if (!isCompactBoundaryMessage(entry) || entry.isSidechain) {
      continue
    }
    absoluteLastBoundaryIdx = idx
    const seg = entry.compactMetadata?.preservedSegment
    if (!seg) {
      continue
    }
    if (seg.anchorUuid !== entry.uuid) {
      suffixes.set(seg.anchorUuid, { boundaryUuid: entry.uuid, segment: seg })
    }
    lastSeg = seg
    lastSegBoundaryUuid = entry.uuid
    lastSegBoundaryIdx = idx
  }
  // 无 boundary：无操作
  if (absoluteLastBoundaryIdx === -1) {
    return
  }

  // seg 过时（无 seg 的 boundary 在其后出现）：跳过重新链接。
  const segIsLive = Boolean(lastSeg) && lastSegBoundaryIdx === absoluteLastBoundaryIdx
  if (segIsLive && lastSeg) suffixes.delete(lastSeg.anchorUuid)
  if (suffixes.size) historicalSuffixes.set(messages, suffixes)
  else historicalSuffixes.delete(messages)

  // 在修改之前验证 tail→head，使格式错误的 metadata 真正
  // 无操作（遍历在 headUuid 处停止，不需要先运行重新链接）。
  const preservedUuids = new Set<string>()
  if (segIsLive && lastSeg) {
    const walkSeen = new Set<string>()
    let cur = messages.get(lastSeg.tailUuid)
    let reachedHead = false
    while (cur && !walkSeen.has(cur.uuid)) {
      walkSeen.add(cur.uuid)
      preservedUuids.add(cur.uuid)
      if (cur.uuid === lastSeg.headUuid) {
        reachedHead = true
        break
      }
      cur = cur.parentUuid ? messages.get(cur.parentUuid) : undefined
    }
    if (!reachedHead) {
      // tail→head 遍历中断 — 保留段中的某个 UUID 不在 transcript 中。
      // 跳过 relink，但仍归零冷段 usage（见下方），保留冷历史上翻。
      logEvent('zy_relink_walk_broken', {
        tailInTranscript: messages.has(lastSeg.tailUuid),
        headInTranscript: messages.has(lastSeg.headUuid),
        anchorInTranscript: messages.has(lastSeg.anchorUuid),
        walkSteps: walkSeen.size,
        transcriptSize: messages.size,
      })
      preservedUuids.clear()
    } else {
      const head = messages.get(lastSeg.headUuid)
      const preKeepParentUuid: UUID | null = head?.parentUuid ?? null
      relinkPreBoundaryColdSegment(
        messages,
        entryIndex,
        preservedUuids,
        lastSeg,
        lastSegBoundaryUuid,
        lastSegBoundaryIdx,
        preKeepParentUuid,
      )
      if (head) {
        messages.set(lastSeg.headUuid, {
          ...head,
          parentUuid: lastSeg.anchorUuid as UUID,
        })
      }
      // 尾部拼接：anchor 的其他子节点 → tail。如果已指向 tail
      // 则无操作（useLogMessages 竞争情况）。
      for (const [uuid, msg] of messages) {
        if (msg.parentUuid === lastSeg.anchorUuid && uuid !== lastSeg.headUuid) {
          messages.set(uuid, { ...msg, parentUuid: lastSeg.tailUuid as UUID })
        }
      }
    }
  }

  // 冷热分离：不再删除 boundary 前消息（UI/resume 上翻仍需冷历史）。
  // API / token 统计只看 last compact boundary 之后（见 tokens.ts）。
  // 仍须归零 boundary 前及 keep 段上的过时 usage，否则 camel 路径仍锚到 900k+。
  for (const [uuid, msg] of messages) {
    if (msg.type !== 'assistant') {
      continue
    }
    const idx = entryIndex.get(uuid)
    const isBeforeBoundary = idx !== undefined && idx < absoluteLastBoundaryIdx
    const isPreservedKeep = preservedUuids.has(uuid)
    if (!isBeforeBoundary && !isPreservedKeep) {
      continue
    }
    messages.set(uuid, {
      ...msg,
      message: {
        ...msg.message,
        // 写侧标准 camelCase；不保留旧 snake，避免双写残留
        usage: {
          inputTokens: 0,
          outputTokens: 0,
          cacheCreationInputTokens: 0,
          cacheReadInputTokens: 0,
        } as TokenUsage,
      },
    })
  }
}

/**
 * O(n) 单次遍历：找到匹配谓词的最新时间戳的消息。
 * 替代 `[...values].filter(pred).sort((a,b) => Date(b)-Date(a))[0]` 模式，
 * 该模式为 O(n log n) + 2n 次 Date 分配。
 */
export function findLatestMessage<T extends { timestamp: string }>(
  messages: Iterable<T>,
  predicate: (m: T) => boolean,
): T | undefined {
  let latest: T | undefined
  let maxTime = -Infinity
  for (const m of messages) {
    if (!predicate(m)) {
      continue
    }
    const t = Date.parse(m.timestamp)
    if (t > maxTime) {
      maxTime = t
      latest = m
    }
  }
  return latest
}

/**
 * 解析 compact_boundary（parentUuid=null）在回溯链中的上游父节点：
 * 优先沿 logicalParentUuid 回溯；若其已被当前链访问（保留段重连场景），改用记录的历史前驱，并校验未成环。
 */
function resolveCompactBoundaryParent(
  boundary: TranscriptMessage,
  seen: ReadonlySet<string>,
  historicalParents: ReadonlyMap<string, UUID | null>,
): UUID | null | undefined {
  if (!isCompactBoundaryMessage(boundary) || !('logicalParentUuid' in boundary)) {
    return undefined
  }
  const logicalParent = boundary.logicalParentUuid as UUID | null | undefined
  if (!logicalParent) {
    return undefined
  }
  if (!seen.has(logicalParent)) {
    return logicalParent
  }
  const historicalParent = historicalParents.get(boundary.uuid)
  if (!historicalParent || seen.has(historicalParent)) {
    return undefined
  }
  return historicalParent
}

/**
 * 从叶子消息到根节点构建对话链
 * @param messages 所有消息的 Map
 * @param leafMessage 起始的叶子消息
 * @returns 从根到叶的消息数组
 */
export function buildConversationChain(
  messages: Map<string, TranscriptMessage>,
  leafMessage: TranscriptMessage,
): TranscriptMessage[] {
  const transcript: TranscriptMessage[] = []
  const seen = new Set<string>()
  const suffixes = historicalSuffixes.get(messages)
  const historicalParents = new Map<string, UUID | null>()
  let followedLogicalParent = false
  let currentMsg: TranscriptMessage | undefined = leafMessage
  while (currentMsg) {
    if (seen.has(currentMsg.uuid)) {
      logError(
        new Error(
          `Cycle detected in parentUuid chain at message ${currentMsg.uuid}. Returning partial transcript.`,
        ),
      )
      logEvent('zy_chain_parent_cycle', {})
      break
    }
    seen.add(currentMsg.uuid)
    transcript.push(currentMsg)
    let nextParentUuid: UUID | null | undefined = currentMsg.parentUuid
    if (!nextParentUuid) {
      const boundaryParent = resolveCompactBoundaryParent(currentMsg, seen, historicalParents)
      if (boundaryParent) {
        nextParentUuid = boundaryParent
        followedLogicalParent ||= messages.has(boundaryParent)
      }
    }
    const suffix = nextParentUuid ? suffixes?.get(nextParentUuid) : undefined
    if (suffix) {
      const keep = readHistoricalSuffix(messages, suffix, currentMsg, seen)
      if (keep) {
        // 仅活跃祖先链穿过旧摘要锚点时补回原后缀。其它分支可继续使用原始父链。
        for (const msg of keep) {
          transcript.push(msg)
          seen.add(msg.uuid)
        }
        historicalParents.set(suffix.boundaryUuid, keep.at(-1)?.parentUuid ?? null)
      }
    }
    currentMsg = nextParentUuid ? messages.get(nextParentUuid) : undefined
  }
  transcript.reverse()
  const withSiblings = recoverOrphanedParallelToolResults(messages, transcript, seen)
  // 冷链已沿明确的压缩锚点抵达用户根，文件中更早的边界不能证明此处断链。
  if (followedLogicalParent && isTranscriptUserRoot(transcript[0]!)) {
    return withSiblings
  }
  return prependColdHistoryBeforeCompactBoundary(messages, withSiblings, seen)
}

function readHistoricalSuffix(
  messages: Map<string, TranscriptMessage>,
  { segment, boundaryUuid }: HistoricalSuffix,
  child: TranscriptMessage,
  seen: Set<string>,
): TranscriptMessage[] | undefined {
  const anchor = messages.get(segment.anchorUuid)
  if (!anchor || anchor.sessionId !== child.sessionId || anchor.isSidechain) return undefined
  // 摘要锚点必须确实属于该边界，旧磁盘记录中可能有多个摘要节点。
  const anchorPath = new Set<string>()
  let ancestor: TranscriptMessage | undefined = anchor
  while (ancestor && ancestor.uuid !== boundaryUuid && !anchorPath.has(ancestor.uuid)) {
    if (isCompactBoundaryMessage(ancestor)) return undefined
    anchorPath.add(ancestor.uuid)
    ancestor = ancestor.parentUuid ? messages.get(ancestor.parentUuid) : undefined
  }
  if (ancestor?.uuid !== boundaryUuid || ancestor.sessionId !== child.sessionId) return undefined

  const keep: TranscriptMessage[] = []
  const visited = new Set<string>()
  let msg = messages.get(segment.tailUuid)
  while (msg && msg.sessionId === child.sessionId && !msg.isSidechain) {
    if (
      seen.has(msg.uuid) ||
      visited.has(msg.uuid) ||
      anchorPath.has(msg.uuid) ||
      msg.uuid === boundaryUuid
    ) {
      return undefined
    }
    visited.add(msg.uuid)
    keep.push(msg)
    if (msg.uuid === segment.headUuid) return keep
    msg = msg.parentUuid ? messages.get(msg.parentUuid) : undefined
  }
  return undefined
}

/**
 * 旧版或断链 transcript 的冷历史兜底拼接：
 * - 正常由 logicalParentUuid 贯穿的链会直接穿过 compact_boundary 回溯到冷历史根部，
 *   不需要扫描整段前缀，也不会把压缩前的死 fork 拉进结果。
 * - 仅在链在根部 compact_boundary 截断（例如缺少 logicalParentUuid 的旧文件或前缀保留
 *   边界），或 JSONL 上首条热消息之前存在未入链 compact_boundary（断链热段）时，
 *   按 JSONL 插入序补回 firstHotUuid 之前且尚未入链的非 sidechain 主消息。
 */
function prependColdHistoryBeforeCompactBoundary(
  messages: Map<string, TranscriptMessage>,
  hotChain: TranscriptMessage[],
  seen: Set<string>,
): TranscriptMessage[] {
  if (hotChain.length === 0) {
    return hotChain
  }

  const firstHot = hotChain[0]!
  const firstHotUuid = firstHot.uuid
  const startsAtBoundary = isCompactBoundaryMessage(firstHot)
  // 显式 null 已确认当前链从此边界开始。更早的压缩边界可能属于废弃分支。
  if (startsAtBoundary && 'logicalParentUuid' in firstHot && firstHot.logicalParentUuid === null) {
    return hotChain
  }

  let needsFallbackPrefix = startsAtBoundary
  if (!needsFallbackPrefix) {
    for (const msg of messages.values()) {
      if (msg.uuid === firstHotUuid) {
        break
      }
      if (
        isCompactBoundaryMessage(msg) &&
        !msg.isSidechain &&
        msg.sessionId === firstHot.sessionId &&
        !seen.has(msg.uuid)
      ) {
        needsFallbackPrefix = true
        break
      }
    }
  }
  if (!needsFallbackPrefix) {
    return hotChain
  }

  const sessionId = firstHot.sessionId
  const prefix: TranscriptMessage[] = []
  // Map 为 JSONL 插入序
  for (const msg of messages.values()) {
    if (msg.uuid === firstHotUuid) {
      break
    }
    if (seen.has(msg.uuid)) {
      continue
    }
    if (msg.isSidechain) {
      continue
    }
    if (sessionId && msg.sessionId && msg.sessionId !== sessionId) {
      continue
    }
    prefix.push(msg)
    seen.add(msg.uuid)
  }

  if (prefix.length === 0) {
    return hotChain
  }
  return [...prefix, ...hotChain]
}

/**
 * buildConversationChain 的后处理：恢复单父遍历使之成为孤儿的
 * 兄弟 assistant 块和 tool_result。
 *
 * 流式传输（zy.ts:~2024）每个 content_block_stop 发出一个 AssistantMessage
 * — N 个并行 tool_use → N 条消息，不同 uuid，相同 message.id。每个
 * tool_result 的 sourceToolAssistantUUID 指向其自己的单块 assistant，
 * 因此 insertMessageChain 的覆写（约第 894 行）将每个 TR 的 parentUuid
 * 写入不同的 assistant。拓扑是 DAG；上面的遍历是链表遍历，只保留一个分支。
 *
 * 在生产中观察到的两种丢失模式（两者均在此修复）：
 *   1. 兄弟 assistant 成为孤儿：遍历走 prev→asstA→TR_A→next，丢弃 asstB
 *      （相同 message.id，从 asstA 链接）和 TR_B。
 *   2. Progress-fork（遗留，pre-#23537）：每个 tool_use asst 有一个 progress
 *      子节点（继续写入链）和一个 TR 子节点。遍历跟随
 *      progress；TR 被丢弃。不再写入（progress 已从 transcript 持久化
 *      中移除），但旧 transcript 仍有此形状。
 *
 * 读侧修复：写入拓扑已在磁盘上（对于旧 transcript）；
 * 此恢复遍历处理它们。
 */
function recoverOrphanedParallelToolResults(
  messages: Map<string, TranscriptMessage>,
  chain: TranscriptMessage[],
  seen: Set<string>,
): TranscriptMessage[] {
  type ChainAssistant = Extract<TranscriptMessage, { type: 'assistant' }>
  const chainAssistants = chain.filter((m): m is ChainAssistant => m.type === 'assistant')
  if (chainAssistants.length === 0) {
    return chain
  }

  // Anchor = 每个兄弟组的最后一个链上成员。chainAssistants 已按
  // 链顺序排列，因此后面的迭代覆写 → 后者优先。
  const anchorByMsgId = new Map<string, ChainAssistant>()
  for (const a of chainAssistants) {
    if (a.message.id) {
      anchorByMsgId.set(a.message.id, a)
    }
  }

  // O(n) 预计算：兄弟组和 TR 索引。
  // TR 按 parentUuid 索引 — insertMessageChain:~894 已将其写为
  // srcUUID，--fork-session 剥离 srcUUID 但保留 parentUuid。
  const siblingsByMsgId = new Map<string, TranscriptMessage[]>()
  const toolResultsByAsst = new Map<string, TranscriptMessage[]>()
  for (const m of messages.values()) {
    if (m.type === 'assistant' && m.message.id) {
      const group = siblingsByMsgId.get(m.message.id)
      if (group) {
        group.push(m)
      } else {
        siblingsByMsgId.set(m.message.id, [m])
      }
    } else if (
      m.type === 'user' &&
      m.parentUuid &&
      m.message.content.some((b) => b.type === 'tool_result')
    ) {
      const group = toolResultsByAsst.get(m.parentUuid)
      if (group) {
        group.push(m)
      } else {
        toolResultsByAsst.set(m.parentUuid, [m])
      }
    }
  }

  // 对于每个触及链的 message.id 组：收集链外兄弟，
  // 然后收集所有成员的链外 TR。在最后一个链上成员之后拼接，
  // 使组对 normalizeMessagesForAPI 的合并保持连续，
  // 并且每个 TR 都落在其 tool_use 之后。
  const processedGroups = new Set<string>()
  const inserts = new Map<string, TranscriptMessage[]>()
  let recoveredCount = 0
  for (const asst of chainAssistants) {
    const msgId = asst.message.id
    if (!msgId || processedGroups.has(msgId)) {
      continue
    }
    processedGroups.add(msgId)

    const group = siblingsByMsgId.get(msgId) ?? [asst]
    const orphanedSiblings = group.filter((s) => !seen.has(s.uuid))
    const orphanedTRs: TranscriptMessage[] = []
    for (const member of group) {
      const trs = toolResultsByAsst.get(member.uuid)
      if (!trs) {
        continue
      }
      for (const tr of trs) {
        if (!seen.has(tr.uuid)) {
          orphanedTRs.push(tr)
        }
      }
    }
    if (orphanedSiblings.length === 0 && orphanedTRs.length === 0) {
      continue
    }

    // 时间戳排序保持 content-block / completion 顺序；
    // 稳定排序在相同时保留 JSONL 写入顺序。
    orphanedSiblings.sort((a, b) => a.timestamp.localeCompare(b.timestamp))
    orphanedTRs.sort((a, b) => a.timestamp.localeCompare(b.timestamp))

    const anchor = anchorByMsgId.get(msgId)!
    const recovered = [...orphanedSiblings, ...orphanedTRs]
    for (const r of recovered) {
      seen.add(r.uuid)
    }
    recoveredCount += recovered.length
    inserts.set(anchor.uuid, recovered)
  }

  if (recoveredCount === 0) {
    return chain
  }
  logEvent('zy_chain_parallel_tr_recovered', {
    recovered_count: recoveredCount,
  })

  const result: TranscriptMessage[] = []
  for (const m of chain) {
    result.push(m)
    const toInsert = inserts.get(m.uuid)
    if (toInsert) {
      result.push(...toInsert)
    }
  }
  return result
}

/**
 * 在重建的链中找到最新的 turn_duration 检查点，并将其记录的
 * messageCount 与该点的链位置进行比较。发出 zy_resume_consistency_delta
 * 用于 BigQuery 监控写入→加载往返漂移 — 即 compact/并行-TR
 * 操作修改内存但磁盘上的 parentUuid 遍历重建了不同集合的
 * bug 类别（adamr-20260320-165831: 显示 397K → 恢复时实际 1.65M）。
 *
 * delta > 0: 恢复加载了比 session 内更多（常见失败模式）
 * delta < 0: 恢复加载了更少（链截断 — #22453 类别）
 * delta = 0: 往返一致
 *
 * 从 loadConversationForResume 调用 — 每次恢复触发一次，不在
 * /share 或日志列表链重建时触发。
 */
export function checkResumeConsistency(chain: Message[]): void {
  for (let i = chain.length - 1; i >= 0; i--) {
    const m = chain[i]!
    if (m.type !== 'system' || m.subtype !== 'turn_duration') {
      continue
    }
    const expected = m.messageCount
    if (expected === undefined) {
      return
    }
    // `i` 是检查点在重建链中的 0 基索引。
    // 检查点在 messageCount 条消息之后追加，因此它自己的
    // 位置应为 messageCount（即 i === expected）。
    const actual = i
    logEvent('zy_resume_consistency_delta', {
      expected,
      actual,
      delta: actual - expected,
      chain_length: chain.length,
      checkpoint_age_entries: chain.length - 1 - i,
    })
    return
  }
}

/**
 * 从对话中构建文件历史快照链
 */
export function buildFileHistorySnapshotChain(
  fileHistorySnapshots: Map<string, FileHistorySnapshotMessage>,
  conversation: TranscriptMessage[],
): FileHistorySnapshot[] {
  const snapshots: FileHistorySnapshot[] = []
  // messageId → snapshots[] 中的最后索引，用于 O(1) 更新查找
  const indexByMessageId = new Map<string, number>()
  for (const message of conversation) {
    const snapshotMessage = fileHistorySnapshots.get(message.uuid)
    if (!snapshotMessage) {
      continue
    }
    const { snapshot, isSnapshotUpdate } = snapshotMessage
    const existingIndex = isSnapshotUpdate ? indexByMessageId.get(snapshot.messageId) : undefined
    if (existingIndex === undefined) {
      indexByMessageId.set(snapshot.messageId, snapshots.length)
      snapshots.push(snapshot)
    } else {
      snapshots[existingIndex] = snapshot
    }
  }
  return snapshots
}

/**
 * 从对话中构建归因快照链。
 * 与文件历史快照不同，归因快照完整返回，因为它们使用
 * 生成的 UUID（非消息 UUID）并表示应在 session 恢复时还原的累积状态。
 */
export function buildAttributionSnapshotChain(
  attributionSnapshots: Map<string, AttributionSnapshotMessage>,
  _conversation: TranscriptMessage[],
): AttributionSnapshotMessage[] {
  // 返回所有归因快照 - 它们将在恢复时合并
  return Array.from(attributionSnapshots.values())
}

/**
 * 检查用户消息是否有可见内容（文本或图片，不仅是 tool_result）。
 * 工具结果作为折叠组的一部分显示，而非独立消息。
 * 也排除不向用户显示的 meta 消息。
 */
function hasVisibleUserContent(message: TranscriptMessage): boolean {
  if (message.type !== 'user') {
    return false
  }

  // meta 消息不向用户显示
  if (message.isMeta) {
    return false
  }

  const content = message.message?.content
  if (!content) {
    return false
  }

  // 文本或图片块（非 tool_result）才算可见
  return content.some(
    (block) => block.type === 'text' || block.type === 'image' || block.type === 'document',
  )
}

/**
 * 检查 assistant 消息是否有可见的文本内容（不仅是 tool_use 块）。
 * 工具使用作为分组/折叠的 UI 元素显示，而非独立消息。
 */
function hasVisibleAssistantContent(message: TranscriptMessage): boolean {
  if (message.type !== 'assistant') {
    return false
  }

  const content = message.message?.content
  if (!content) {
    return false
  }

  // 检查文本块（不仅是 tool_use/thinking 块）
  return content.some(
    (block) =>
      block.type === 'text' && typeof block.text === 'string' && block.text.trim().length > 0,
  )
}

/**
 * 计算在 UI 中显示为对话轮次的可见消息数。
 * 排除：
 * - system、attachment 和 progress 消息
 * - 带有 isMeta 标志的用户消息（对用户隐藏）
 * - 仅包含 tool_result 块的用户消息（作为折叠组显示）
 * - 仅包含 tool_use 块的 assistant 消息（作为折叠组显示）
 */
export function countVisibleMessages(transcript: TranscriptMessage[]): number {
  let count = 0
  for (const message of transcript) {
    switch (message.type) {
      case 'user':
        // 计算具有可见内容的用户消息（文本、图片，不仅是 tool_result 或 meta）
        if (hasVisibleUserContent(message)) {
          count++
        }
        break
      case 'assistant':
        // 计算具有文本内容的 assistant 消息（不仅是 tool_use）
        if (hasVisibleAssistantContent(message)) {
          count++
        }
        break
      case 'attachment':
      case 'system':
      case 'progress':
        // 这些消息类型不计为可见的对话轮次
        break
    }
  }
  return count
}
