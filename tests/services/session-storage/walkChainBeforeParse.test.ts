import { describe, expect, test } from 'bun:test'
import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { resolvePartialCompactLogicalParentUuid } from '../../../src/services/compact/compact.js'
import { createCompactBoundaryMessage } from '../../../src/services/messages/constructors.js'
import {
  applyPreservedSegmentRelinks,
  buildConversationChain,
} from '../../../src/services/session-storage/chain.js'
import {
  loadTranscriptFile,
  repairBrokenParentUuidChains,
  walkChainBeforeParse,
} from '../../../src/services/session-storage/logLoading.js'
import type { TranscriptMessage } from '../../../src/types/logs.js'
import type { Message } from '../../../src/types/message.js'

const SID = '11111111-1111-4111-8111-111111111111'
const U_COLD = '22222222-2222-4222-8222-222222222222'
const A_COLD = '33333333-3333-4333-8333-333333333333'
const B1 = '44444444-4444-4444-8444-444444444444'
const U_HOT = '55555555-5555-4555-8555-555555555555'
const A_HOT_ROOT = '66666666-6666-4666-8666-666666666666'
const A_HOT_LEAF = '77777777-7777-4777-8777-777777777777'
const U_DEAD = '88888888-8888-4888-8888-888888888888'
const A_DEAD = '99999999-9999-4999-8999-999999999999'
const EARLY_COLD = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa'

function msgLine(fields: {
  parentUuid: string | null
  uuid: string
  type: 'user' | 'assistant' | 'system'
  subtype?: string
  isSidechain?: boolean
  text?: string
  /** 模拟 createCompactBoundaryMessage：timestamp 在 uuid 前 */
  compactTimestampBeforeUuid?: boolean
}): string {
  if (fields.type === 'system' && fields.subtype === 'compact_boundary') {
    // 与落盘形状一致：parentUuid 开头，timestamp 在 uuid 前，无 ","timestamp" 紧跟 uuid
    const o: Record<string, unknown> = {
      parentUuid: fields.parentUuid,
      isSidechain: fields.isSidechain ?? false,
      type: 'system',
      subtype: 'compact_boundary',
      content: 'Conversation compacted',
      timestamp: '2026-01-01T00:00:00.000Z',
      uuid: fields.uuid,
      level: 'info',
      sessionId: SID,
      compactMetadata: { trigger: 'manual', preTokens: 1 },
    }
    return `${JSON.stringify(o)}\n`
  }

  const base: Record<string, unknown> = {
    parentUuid: fields.parentUuid,
    isSidechain: fields.isSidechain ?? false,
    type: fields.type,
    uuid: fields.uuid,
    timestamp: '2026-01-01T00:00:00.000Z',
    sessionId: SID,
  }
  if (fields.type === 'user' || fields.type === 'assistant') {
    base.message = {
      role: fields.type,
      content: [{ type: 'text', text: fields.text ?? fields.uuid }],
    }
  }
  return `${JSON.stringify(base)}\n`
}

/** 填充到足够大的无关死字节，迫使 walk 真的裁剪而非 early-return */
function padDeadBranch(
  seed: string,
  minDeadBytes: number,
  parentUuid: string | null = null,
): string {
  let out = ''
  let i = 0
  let prevParent: string | null = parentUuid
  while (Buffer.byteLength(out) < minDeadBytes) {
    const u = `bbbbbbbb-bbbb-4bbb-8bbb-${String(i).padStart(12, '0')}`
    const a = `cccccccc-cccc-4ccc-8ccc-${String(i).padStart(12, '0')}`
    out += msgLine({
      parentUuid: prevParent,
      uuid: u,
      type: 'user',
      text: `${seed}-${i}-${'x'.repeat(200)}`,
    })
    out += msgLine({
      parentUuid: u,
      uuid: a,
      type: 'assistant',
      text: `${seed}-a-${i}-${'y'.repeat(200)}`,
    })
    prevParent = null
    i++
  }
  return out
}

describe('walkChainBeforeParse 冷热分离', () => {
  test('CB 在 parent 链上时保留 cold；sidechain 死叉仍剔除', () => {
    // 有 CB 时 walk 保留 leaf 及之前全部主消息（正确性优先，避免断链丢 cold）。
    // 仍可丢掉 isSidechain 行；用大 sidechain pad 过 50% 门控。
    let sidePad = ''
    let i = 0
    while (Buffer.byteLength(sidePad) < 12 * 1024) {
      const u = `bbbbbbbb-bbbb-4bbb-8bbb-${String(i).padStart(12, '0')}`
      const a = `cccccccc-cccc-4ccc-8ccc-${String(i).padStart(12, '0')}`
      sidePad += msgLine({
        parentUuid: null,
        uuid: u,
        type: 'user',
        isSidechain: true,
        text: `SIDE-${i}-${'x'.repeat(200)}`,
      })
      sidePad += msgLine({
        parentUuid: u,
        uuid: a,
        type: 'assistant',
        isSidechain: true,
        text: `SIDE-a-${i}-${'y'.repeat(200)}`,
      })
      i++
    }
    const earlyCold = msgLine({
      parentUuid: null,
      uuid: EARLY_COLD,
      type: 'user',
      text: 'EARLY_COLD',
    })
    const cold = msgLine({
      parentUuid: EARLY_COLD,
      uuid: U_COLD,
      type: 'user',
      text: 'COLD_TIP',
    })
    const coldA = msgLine({
      parentUuid: U_COLD,
      uuid: A_COLD,
      type: 'assistant',
      text: 'COLD_TIP_A',
    })
    const boundary = msgLine({
      parentUuid: null,
      uuid: B1,
      type: 'system',
      subtype: 'compact_boundary',
    })
    const hotU = msgLine({
      parentUuid: B1,
      uuid: U_HOT,
      type: 'user',
      text: 'HOT',
    })
    const hotA = msgLine({
      parentUuid: U_HOT,
      uuid: A_HOT_LEAF,
      type: 'assistant',
      text: 'HOT_A',
    })
    const deadSide = msgLine({
      parentUuid: null,
      uuid: U_DEAD,
      type: 'user',
      isSidechain: true,
      text: 'DEAD_SIDE',
    })

    const buf = Buffer.from(sidePad + earlyCold + cold + coldA + boundary + hotU + hotA + deadSide)
    const out = walkChainBeforeParse(buf)
    const text = out.toString('utf8')

    expect(text).toContain(EARLY_COLD)
    expect(text).toContain(U_COLD)
    expect(text).toContain(B1)
    expect(text).toContain(U_HOT)
    expect(text).toContain(A_HOT_LEAF)
    expect(text).not.toContain(U_DEAD)
    expect(text).not.toContain('SIDE-0-')
    expect(out.length).toBeLessThan(buf.length)
  })

  test('CB 后热根 parentUuid=null（真实 compact 后流式断链）时仍保留 cold+CB', () => {
    // 复现实测：CB → user(parent=CB) → assistant(parent=null) → … leaf
    // parent 链从 assistant 断掉，不含 CB；旧逻辑整段 cold 丢失。
    const coldBig: string[] = []
    for (let i = 0; i < 20; i++) {
      const u = `dddddddd-dddd-4ddd-8ddd-${String(i).padStart(12, '0')}`
      const a = `eeeeeeee-eeee-4eee-8eee-${String(i).padStart(12, '0')}`
      coldBig.push(
        msgLine({
          parentUuid: null,
          uuid: u,
          type: 'user',
          text: `big-cold-${i}-${'z'.repeat(300)}`,
        }),
      )
      coldBig.push(
        msgLine({
          parentUuid: u,
          uuid: a,
          type: 'assistant',
          text: `big-cold-a-${i}-${'w'.repeat(300)}`,
        }),
      )
    }
    const boundary = msgLine({
      parentUuid: null,
      uuid: B1,
      type: 'system',
      subtype: 'compact_boundary',
    })
    const hotU = msgLine({
      parentUuid: B1,
      uuid: U_HOT,
      type: 'user',
      text: 'HOT_SUMMARY',
    })
    // 断链热根
    const hotRoot = msgLine({
      parentUuid: null,
      uuid: A_HOT_ROOT,
      type: 'assistant',
      text: 'HOT_STREAM_ROOT',
    })
    const hotLeaf = msgLine({
      parentUuid: A_HOT_ROOT,
      uuid: A_HOT_LEAF,
      type: 'assistant',
      text: 'HOT_STREAM_LEAF',
    })
    const buf = Buffer.from(coldBig.join('') + boundary + hotU + hotRoot + hotLeaf)
    const out = walkChainBeforeParse(buf)
    const text = out.toString('utf8')

    expect(text).toContain(B1)
    expect(text).toContain(U_HOT)
    expect(text).toContain(A_HOT_ROOT)
    expect(text).toContain(A_HOT_LEAF)
    expect(text).toContain('big-cold-0')
    // cold 体量大 → 通常 early-return 全量，至少不得短于 hot 碎片
    expect(out.length).toBeGreaterThan(buf.length * 0.5)
  })

  test('无 compact_boundary 时行为仍为只保留 parent 热链', () => {
    const deadPad = padDeadBranch('NOCB', 8 * 1024)
    const deadU = msgLine({
      parentUuid: null,
      uuid: U_DEAD,
      type: 'user',
      text: 'ORPHAN',
    })
    const root = msgLine({
      parentUuid: null,
      uuid: U_HOT,
      type: 'user',
      text: 'ONLY_HOT',
    })
    const leaf = msgLine({
      parentUuid: U_HOT,
      uuid: A_HOT_LEAF,
      type: 'assistant',
      text: 'ONLY_HOT_A',
    })
    const buf = Buffer.from(deadPad + deadU + root + leaf)
    const out = walkChainBeforeParse(buf)
    const text = out.toString('utf8')
    expect(text).toContain(U_HOT)
    expect(text).toContain(A_HOT_LEAF)
    expect(text).not.toContain(U_DEAD)
  })

  test('无 compact_boundary 但中途存在悬挂 parentUuid（tombstone/恢复断链）时桥接回溯，不丢弃断链前历史', () => {
    const historyLines: string[] = []
    let prev: string | null = null
    for (let i = 0; i < 20; i++) {
      const u = `dddddddd-dddd-4ddd-8ddd-${String(i).padStart(12, '0')}`
      const a = `eeeeeeee-eeee-4eee-8eee-${String(i).padStart(12, '0')}`
      historyLines.push(
        msgLine({
          parentUuid: prev,
          uuid: u,
          type: 'user',
          text: `hist-u-${i}-${'z'.repeat(300)}`,
        }),
      )
      historyLines.push(
        msgLine({
          parentUuid: u,
          uuid: a,
          type: 'assistant',
          text: `hist-a-${i}-${'w'.repeat(300)}`,
        }),
      )
      prev = a
    }
    const missingTombstonedUuid = 'ffffffff-ffff-4fff-8fff-ffffffffffff'
    const postTombstoneAssistant = msgLine({
      parentUuid: missingTombstonedUuid,
      uuid: A_HOT_ROOT,
      type: 'assistant',
      text: 'AFTER_TOMBSTONE_FALLBACK',
    })
    const leaf = msgLine({
      parentUuid: A_HOT_ROOT,
      uuid: A_HOT_LEAF,
      type: 'user',
      text: 'LATEST_USER',
    })
    const buf = Buffer.from(historyLines.join('') + postTombstoneAssistant + leaf)
    const out = walkChainBeforeParse(buf)
    const text = out.toString('utf8')
    expect(text).toContain('hist-u-0-')
    expect(text).toContain('hist-a-19-')
    expect(text).toContain(A_HOT_ROOT)
    expect(text).toContain(A_HOT_LEAF)
  })
})

describe('repair + buildConversationChain 断链 hot', () => {
  test('repair 将 parentUuid=null 的热根挂到 CB，chain 含 cold+CB+hot', () => {
    const mk = (partial: Record<string, unknown>): TranscriptMessage =>
      ({
        isSidechain: false,
        sessionId: SID,
        cwd: '/tmp',
        userType: 'external',
        version: 'test',
        ...partial,
      }) as unknown as TranscriptMessage

    const map = new Map<string, TranscriptMessage>()
    const put = (m: TranscriptMessage) => map.set(m.uuid, m)

    put(
      mk({
        uuid: U_COLD,
        parentUuid: null,
        type: 'user',
        timestamp: '2026-01-01T00:00:01.000Z',
        message: { role: 'user', content: [{ type: 'text', text: 'cold' }] },
      }),
    )
    put(
      mk({
        uuid: B1,
        parentUuid: null,
        type: 'system',
        subtype: 'compact_boundary',
        content: 'Conversation compacted',
        level: 'info',
        timestamp: '2026-01-01T00:00:02.000Z',
        compactMetadata: { trigger: 'manual', preTokens: 1 },
      }),
    )
    put(
      mk({
        uuid: U_HOT,
        parentUuid: B1,
        type: 'user',
        timestamp: '2026-01-01T00:00:03.000Z',
        message: { role: 'user', content: [{ type: 'text', text: 'hot summary' }] },
      }),
    )
    // 断链
    put(
      mk({
        uuid: A_HOT_ROOT,
        parentUuid: null,
        type: 'assistant',
        timestamp: '2026-01-01T00:00:04.000Z',
        message: {
          role: 'assistant',
          content: [{ type: 'text', text: 'stream root' }],
          id: 'm1',
          model: 't',
        },
      }),
    )
    put(
      mk({
        uuid: A_HOT_LEAF,
        parentUuid: A_HOT_ROOT,
        type: 'assistant',
        timestamp: '2026-01-01T00:00:05.000Z',
        message: {
          role: 'assistant',
          content: [{ type: 'text', text: 'stream leaf' }],
          id: 'm1',
          model: 't',
        },
      }),
    )

    repairBrokenParentUuidChains(map)
    expect(map.get(A_HOT_ROOT)!.parentUuid).toBe(U_HOT)
    // CB 保持 null
    expect(map.get(B1)!.parentUuid).toBeNull()

    const chain = buildConversationChain(map, map.get(A_HOT_LEAF)!)
    const uuids = chain.map((m) => m.uuid)
    expect(uuids).toContain(U_COLD)
    expect(uuids).toContain(B1)
    expect(uuids).toContain(U_HOT)
    expect(uuids).toContain(A_HOT_ROOT)
    expect(uuids).toContain(A_HOT_LEAF)
    expect(uuids.indexOf(U_COLD)).toBeLessThan(uuids.indexOf(B1))
    expect(uuids.indexOf(B1)).toBeLessThan(uuids.indexOf(A_HOT_LEAF))
  })
})

describe('buildConversationChain logicalParentUuid 冷链回溯', () => {
  const mkMsg = (partial: Record<string, unknown>): TranscriptMessage =>
    ({
      isSidechain: false,
      sessionId: SID,
      cwd: '/tmp',
      userType: 'external',
      version: 'test',
      ...partial,
    }) as unknown as TranscriptMessage

  test('当前压缩边界的冷链根不会接到更早的废弃压缩边界', () => {
    const OLD_BOUNDARY = 'dddddddd-dddd-4ddd-8ddd-dddddddddddd'
    const user = (uuid: string, parentUuid: string | null) =>
      mkMsg({ uuid, parentUuid, type: 'user', message: { role: 'user', content: [] } })
    const boundary = (uuid: string, logicalParentUuid: string) =>
      mkMsg({
        uuid,
        parentUuid: null,
        logicalParentUuid,
        type: 'system',
        subtype: 'compact_boundary',
      })
    const root = user(U_COLD, null)
    const leaf = user(U_HOT, B1)
    const entries = [
      user(U_DEAD, null),
      boundary(OLD_BOUNDARY, U_DEAD),
      root,
      user(A_COLD, U_COLD),
      boundary(B1, A_COLD),
      leaf,
    ]
    const messages = new Map(entries.map((message) => [message.uuid, message]))
    const expected = [U_COLD, A_COLD, B1, U_HOT]

    expect(buildConversationChain(messages, leaf).map((message) => message.uuid)).toEqual(expected)
    repairBrokenParentUuidChains(messages)
    expect(root.parentUuid).toBeNull()
    expect(buildConversationChain(messages, leaf).map((message) => message.uuid)).toEqual(expected)
  })

  test('有 logicalParentUuid 时直接回溯真实冷链，不拉入压缩前死 fork', () => {
    const map = new Map<string, TranscriptMessage>()
    const put = (m: TranscriptMessage) => map.set(m.uuid, m)

    put(
      mkMsg({
        uuid: U_COLD,
        parentUuid: null,
        type: 'user',
        timestamp: '2026-01-01T00:00:01.000Z',
        message: { role: 'user', content: [{ type: 'text', text: 'cold' }] },
      }),
    )
    put(
      mkMsg({
        uuid: A_COLD,
        parentUuid: U_COLD,
        type: 'assistant',
        timestamp: '2026-01-01T00:00:02.000Z',
        message: {
          role: 'assistant',
          content: [{ type: 'text', text: 'cold a' }],
          id: 'm-cold',
          model: 't',
        },
      }),
    )
    put(
      mkMsg({
        uuid: U_DEAD,
        parentUuid: null,
        type: 'user',
        timestamp: '2026-01-01T00:00:03.000Z',
        message: { role: 'user', content: [{ type: 'text', text: 'dead fork' }] },
      }),
    )
    put(
      mkMsg({
        uuid: A_DEAD,
        parentUuid: U_DEAD,
        type: 'assistant',
        timestamp: '2026-01-01T00:00:04.000Z',
        message: {
          role: 'assistant',
          content: [{ type: 'text', text: 'dead fork a' }],
          id: 'm-dead',
          model: 't',
        },
      }),
    )
    put(
      mkMsg({
        uuid: B1,
        parentUuid: null,
        logicalParentUuid: A_COLD,
        type: 'system',
        subtype: 'compact_boundary',
        content: 'Conversation compacted',
        level: 'info',
        timestamp: '2026-01-01T00:00:05.000Z',
        compactMetadata: { trigger: 'manual', preTokens: 1 },
      }),
    )
    put(
      mkMsg({
        uuid: U_HOT,
        parentUuid: B1,
        type: 'user',
        timestamp: '2026-01-01T00:00:06.000Z',
        message: { role: 'user', content: [{ type: 'text', text: 'hot summary' }] },
      }),
    )
    put(
      mkMsg({
        uuid: A_HOT_LEAF,
        parentUuid: U_HOT,
        type: 'assistant',
        timestamp: '2026-01-01T00:00:07.000Z',
        message: {
          role: 'assistant',
          content: [{ type: 'text', text: 'hot leaf' }],
          id: 'm-hot',
          model: 't',
        },
      }),
    )

    const chain = buildConversationChain(map, map.get(A_HOT_LEAF)!)
    expect(chain.map((m) => m.uuid)).toEqual([U_COLD, A_COLD, B1, U_HOT, A_HOT_LEAF])
  })

  test('多段 compact_boundary 串联时沿各自 logicalParentUuid 完整回溯且排除中间死 fork', () => {
    const U_MID = '12121212-1212-4121-8121-121212121212'
    const B2 = '34343434-3434-4343-8343-343434343434'
    const map = new Map<string, TranscriptMessage>()
    const put = (m: TranscriptMessage) => map.set(m.uuid, m)

    put(
      mkMsg({
        uuid: U_COLD,
        parentUuid: null,
        type: 'user',
        timestamp: '2026-01-01T00:00:01.000Z',
        message: { role: 'user', content: [{ type: 'text', text: 'cold' }] },
      }),
    )
    put(
      mkMsg({
        uuid: B1,
        parentUuid: null,
        logicalParentUuid: U_COLD,
        type: 'system',
        subtype: 'compact_boundary',
        content: 'Conversation compacted',
        level: 'info',
        timestamp: '2026-01-01T00:00:02.000Z',
        compactMetadata: { trigger: 'manual', preTokens: 1 },
      }),
    )
    put(
      mkMsg({
        uuid: U_MID,
        parentUuid: B1,
        type: 'user',
        timestamp: '2026-01-01T00:00:03.000Z',
        message: { role: 'user', content: [{ type: 'text', text: 'mid' }] },
      }),
    )
    put(
      mkMsg({
        uuid: U_DEAD,
        parentUuid: U_COLD,
        type: 'user',
        timestamp: '2026-01-01T00:00:04.000Z',
        message: { role: 'user', content: [{ type: 'text', text: 'mid dead fork' }] },
      }),
    )
    put(
      mkMsg({
        uuid: B2,
        parentUuid: null,
        logicalParentUuid: U_MID,
        type: 'system',
        subtype: 'compact_boundary',
        content: 'Conversation compacted',
        level: 'info',
        timestamp: '2026-01-01T00:00:05.000Z',
        compactMetadata: { trigger: 'auto', preTokens: 2 },
      }),
    )
    put(
      mkMsg({
        uuid: U_HOT,
        parentUuid: B2,
        type: 'user',
        timestamp: '2026-01-01T00:00:06.000Z',
        message: { role: 'user', content: [{ type: 'text', text: 'hot' }] },
      }),
    )

    const chain = buildConversationChain(map, map.get(U_HOT)!)
    expect(chain.map((m) => m.uuid)).toEqual([U_COLD, B1, U_MID, B2, U_HOT])
  })

  test('后缀保留段 relink 后重写指向保留段内的 logicalParentUuid，不成环且保留更早冷历史', () => {
    const U_KEEP = '56565656-5656-4565-8565-565656565656'
    const A_KEEP = '78787878-7878-4787-8787-787878787878'
    const U_SUMMARY = '90909090-9090-4909-8909-909090909090'
    const U_NEXT = 'abababab-abab-4aba-8aba-abababababab'
    const map = new Map<string, TranscriptMessage>()
    const put = (m: TranscriptMessage) => map.set(m.uuid, m)

    put(
      mkMsg({
        uuid: U_COLD,
        parentUuid: null,
        type: 'user',
        timestamp: '2026-01-01T00:00:01.000Z',
        message: { role: 'user', content: [{ type: 'text', text: 'cold' }] },
      }),
    )
    put(
      mkMsg({
        uuid: A_COLD,
        parentUuid: U_COLD,
        type: 'assistant',
        timestamp: '2026-01-01T00:00:02.000Z',
        message: {
          role: 'assistant',
          content: [{ type: 'text', text: 'cold a' }],
          id: 'm-cold',
          model: 't',
        },
      }),
    )
    put(
      mkMsg({
        uuid: U_KEEP,
        parentUuid: A_COLD,
        type: 'user',
        timestamp: '2026-01-01T00:00:03.000Z',
        message: { role: 'user', content: [{ type: 'text', text: 'keep u' }] },
      }),
    )
    put(
      mkMsg({
        uuid: A_KEEP,
        parentUuid: U_KEEP,
        type: 'assistant',
        timestamp: '2026-01-01T00:00:04.000Z',
        message: {
          role: 'assistant',
          content: [{ type: 'text', text: 'keep a' }],
          id: 'm-keep',
          model: 't',
        },
      }),
    )
    put(
      mkMsg({
        uuid: B1,
        parentUuid: null,
        logicalParentUuid: A_KEEP,
        type: 'system',
        subtype: 'compact_boundary',
        content: 'Conversation compacted',
        level: 'info',
        timestamp: '2026-01-01T00:00:05.000Z',
        compactMetadata: {
          trigger: 'auto',
          preTokens: 100,
          preservedSegment: {
            headUuid: U_KEEP,
            anchorUuid: U_SUMMARY,
            tailUuid: A_KEEP,
          },
        },
      }),
    )
    put(
      mkMsg({
        uuid: U_SUMMARY,
        parentUuid: B1,
        type: 'user',
        isCompactSummary: true,
        timestamp: '2026-01-01T00:00:06.000Z',
        message: { role: 'user', content: [{ type: 'text', text: 'summary' }] },
      }),
    )
    put(
      mkMsg({
        uuid: U_NEXT,
        parentUuid: U_SUMMARY,
        type: 'user',
        timestamp: '2026-01-01T00:00:07.000Z',
        message: { role: 'user', content: [{ type: 'text', text: 'next' }] },
      }),
    )

    applyPreservedSegmentRelinks(map)
    const boundary = map.get(B1) as TranscriptMessage & { logicalParentUuid?: string | null }
    expect(boundary.logicalParentUuid).toBe(A_COLD)

    const chain = buildConversationChain(map, map.get(U_NEXT)!)
    expect(chain.map((m) => m.uuid)).toEqual([
      U_COLD,
      A_COLD,
      B1,
      U_SUMMARY,
      U_KEEP,
      A_KEEP,
      U_NEXT,
    ])
  })

  test('旧版无 logicalParentUuid 的 compact_boundary 仍走兜底补回冷历史', () => {
    const map = new Map<string, TranscriptMessage>()
    const put = (m: TranscriptMessage) => map.set(m.uuid, m)

    put(
      mkMsg({
        uuid: U_COLD,
        parentUuid: null,
        type: 'user',
        timestamp: '2026-01-01T00:00:01.000Z',
        message: { role: 'user', content: [{ type: 'text', text: 'cold' }] },
      }),
    )
    put(
      mkMsg({
        uuid: A_COLD,
        parentUuid: U_COLD,
        type: 'assistant',
        timestamp: '2026-01-01T00:00:02.000Z',
        message: {
          role: 'assistant',
          content: [{ type: 'text', text: 'cold a' }],
          id: 'm-cold',
          model: 't',
        },
      }),
    )
    put(
      mkMsg({
        uuid: B1,
        parentUuid: null,
        type: 'system',
        subtype: 'compact_boundary',
        content: 'Conversation compacted',
        level: 'info',
        timestamp: '2026-01-01T00:00:03.000Z',
        compactMetadata: { trigger: 'manual', preTokens: 1 },
      }),
    )
    put(
      mkMsg({
        uuid: U_HOT,
        parentUuid: B1,
        type: 'user',
        timestamp: '2026-01-01T00:00:04.000Z',
        message: { role: 'user', content: [{ type: 'text', text: 'hot' }] },
      }),
    )

    const chain = buildConversationChain(map, map.get(U_HOT)!)
    expect(chain.map((m) => m.uuid)).toEqual([U_COLD, A_COLD, B1, U_HOT])
  })

  test('前缀保留段（direction=from，logicalParentUuid 指向 tailUuid）重连后不截断 tail 之后的被摘要冷历史', () => {
    const U_KEEP = '56565656-5656-4565-8565-565656565656'
    const A_KEEP = '78787878-7878-4787-8787-787878787878'
    const U_SUMMARIZED = '90909090-9090-4909-8909-909090909090'
    const A_SUMMARIZED = 'abababab-abab-4aba-8aba-abababababab'
    const U_SUMMARY = 'cdcdcdcd-cdcd-4cdc-8cdc-cdcdcdcdcdcd'
    const U_NEXT = 'efefefef-efef-4efe-8efe-efefefefefef'
    const map = new Map<string, TranscriptMessage>()
    const put = (m: TranscriptMessage) => map.set(m.uuid, m)

    put(
      mkMsg({
        uuid: U_COLD,
        parentUuid: null,
        type: 'user',
        timestamp: '2026-01-01T00:00:01.000Z',
        message: { role: 'user', content: [{ type: 'text', text: 'cold' }] },
      }),
    )
    put(
      mkMsg({
        uuid: U_KEEP,
        parentUuid: U_COLD,
        type: 'user',
        timestamp: '2026-01-01T00:00:02.000Z',
        message: { role: 'user', content: [{ type: 'text', text: 'keep u' }] },
      }),
    )
    put(
      mkMsg({
        uuid: A_KEEP,
        parentUuid: U_KEEP,
        type: 'assistant',
        timestamp: '2026-01-01T00:00:03.000Z',
        message: {
          role: 'assistant',
          content: [{ type: 'text', text: 'keep a' }],
          id: 'm-keep',
          model: 't',
        },
      }),
    )
    put(
      mkMsg({
        uuid: U_SUMMARIZED,
        parentUuid: A_KEEP,
        type: 'user',
        timestamp: '2026-01-01T00:00:04.000Z',
        message: { role: 'user', content: [{ type: 'text', text: 'summarized u' }] },
      }),
    )
    put(
      mkMsg({
        uuid: A_SUMMARIZED,
        parentUuid: U_SUMMARIZED,
        type: 'assistant',
        timestamp: '2026-01-01T00:00:05.000Z',
        message: {
          role: 'assistant',
          content: [{ type: 'text', text: 'summarized a' }],
          id: 'm-sum',
          model: 't',
        },
      }),
    )
    put(
      mkMsg({
        uuid: B1,
        parentUuid: null,
        logicalParentUuid: A_KEEP,
        type: 'system',
        subtype: 'compact_boundary',
        content: 'Conversation compacted',
        level: 'info',
        timestamp: '2026-01-01T00:00:06.000Z',
        compactMetadata: {
          trigger: 'manual',
          preTokens: 100,
          preservedSegment: {
            headUuid: U_KEEP,
            anchorUuid: B1,
            tailUuid: A_KEEP,
          },
        },
      }),
    )
    put(
      mkMsg({
        uuid: U_SUMMARY,
        parentUuid: B1,
        type: 'user',
        isCompactSummary: true,
        timestamp: '2026-01-01T00:00:07.000Z',
        message: { role: 'user', content: [{ type: 'text', text: 'summary' }] },
      }),
    )
    put(
      mkMsg({
        uuid: U_NEXT,
        parentUuid: U_SUMMARY,
        type: 'user',
        timestamp: '2026-01-01T00:00:08.000Z',
        message: { role: 'user', content: [{ type: 'text', text: 'next' }] },
      }),
    )

    applyPreservedSegmentRelinks(map)
    const boundary = map.get(B1) as TranscriptMessage & { logicalParentUuid?: string | null }
    expect(boundary.logicalParentUuid).toBe(A_SUMMARIZED)
    expect(map.get(U_SUMMARIZED)?.parentUuid).toBe(U_COLD)

    const chain = buildConversationChain(map, map.get(U_NEXT)!)
    expect(chain.map((m) => m.uuid)).toEqual([
      U_COLD,
      U_SUMMARIZED,
      A_SUMMARIZED,
      B1,
      U_KEEP,
      A_KEEP,
      U_SUMMARY,
      U_NEXT,
    ])
  })

  test('中段保留且 logicalParentUuid 指向保留段之后的压缩前末尾时不成环、不截断保留段之前的历史', () => {
    const U_KEEP = '56565656-5656-4565-8565-565656565656'
    const A_KEEP = '78787878-7878-4787-8787-787878787878'
    const U_SUMMARIZED = '90909090-9090-4909-8909-909090909090'
    const A_SUMMARIZED = 'abababab-abab-4aba-8aba-abababababab'
    const U_SUMMARY = 'cdcdcdcd-cdcd-4cdc-8cdc-cdcdcdcdcdcd'
    const U_NEXT = 'efefefef-efef-4efe-8efe-efefefefefef'
    const map = new Map<string, TranscriptMessage>()
    const put = (m: TranscriptMessage) => map.set(m.uuid, m)

    put(
      mkMsg({
        uuid: U_COLD,
        parentUuid: null,
        type: 'user',
        timestamp: '2026-01-01T00:00:01.000Z',
        message: { role: 'user', content: [{ type: 'text', text: 'cold' }] },
      }),
    )
    put(
      mkMsg({
        uuid: U_KEEP,
        parentUuid: U_COLD,
        type: 'user',
        timestamp: '2026-01-01T00:00:02.000Z',
        message: { role: 'user', content: [{ type: 'text', text: 'keep u' }] },
      }),
    )
    put(
      mkMsg({
        uuid: A_KEEP,
        parentUuid: U_KEEP,
        type: 'assistant',
        timestamp: '2026-01-01T00:00:03.000Z',
        message: {
          role: 'assistant',
          content: [{ type: 'text', text: 'keep a' }],
          id: 'm-keep',
          model: 't',
        },
      }),
    )
    put(
      mkMsg({
        uuid: U_SUMMARIZED,
        parentUuid: A_KEEP,
        type: 'user',
        timestamp: '2026-01-01T00:00:04.000Z',
        message: { role: 'user', content: [{ type: 'text', text: 'summarized u' }] },
      }),
    )
    put(
      mkMsg({
        uuid: A_SUMMARIZED,
        parentUuid: U_SUMMARIZED,
        type: 'assistant',
        timestamp: '2026-01-01T00:00:05.000Z',
        message: {
          role: 'assistant',
          content: [{ type: 'text', text: 'summarized a' }],
          id: 'm-sum',
          model: 't',
        },
      }),
    )
    put(
      mkMsg({
        uuid: B1,
        parentUuid: null,
        logicalParentUuid: A_SUMMARIZED,
        type: 'system',
        subtype: 'compact_boundary',
        content: 'Conversation compacted',
        level: 'info',
        timestamp: '2026-01-01T00:00:06.000Z',
        compactMetadata: {
          trigger: 'manual',
          preTokens: 100,
          preservedSegment: {
            headUuid: U_KEEP,
            anchorUuid: U_SUMMARY,
            tailUuid: A_KEEP,
          },
        },
      }),
    )
    put(
      mkMsg({
        uuid: U_SUMMARY,
        parentUuid: B1,
        type: 'user',
        isCompactSummary: true,
        timestamp: '2026-01-01T00:00:07.000Z',
        message: { role: 'user', content: [{ type: 'text', text: 'summary' }] },
      }),
    )
    put(
      mkMsg({
        uuid: U_NEXT,
        parentUuid: U_SUMMARY,
        type: 'user',
        timestamp: '2026-01-01T00:00:08.000Z',
        message: { role: 'user', content: [{ type: 'text', text: 'next' }] },
      }),
    )

    applyPreservedSegmentRelinks(map)
    const chain = buildConversationChain(map, map.get(U_NEXT)!)
    expect(chain.map((m) => m.uuid)).toEqual([
      U_COLD,
      U_SUMMARIZED,
      A_SUMMARIZED,
      B1,
      U_SUMMARY,
      U_KEEP,
      A_KEEP,
      U_NEXT,
    ])
  })

  test('前缀压缩写读闭环：双分支切回早先分支后执行 from 压缩，恢复选中实际被摘要分支而非后写废弃分支', () => {
    const U_KEEP = '56565656-5656-4565-8565-565656565656'
    const A_KEEP = '78787878-7878-4787-8787-787878787878'
    const U_B1 = '11112222-1111-4111-8111-111122221111'
    const A_B1 = '11112222-1111-4111-8111-111122222222'
    const U_B2 = '33334444-3333-4333-8333-333344441111'
    const A_B2 = '33334444-3333-4333-8333-333344442222'
    const U_SUMMARY = 'cdcdcdcd-cdcd-4cdc-8cdc-cdcdcdcdcdcd'
    const U_NEXT = 'efefefef-efef-4efe-8efe-efefefefefef'

    const uCold = mkMsg({
      uuid: U_COLD,
      parentUuid: null,
      type: 'user',
      timestamp: '2026-01-01T00:00:01.000Z',
      message: { role: 'user', content: [{ type: 'text', text: 'cold' }] },
    })
    const uKeep = mkMsg({
      uuid: U_KEEP,
      parentUuid: U_COLD,
      type: 'user',
      timestamp: '2026-01-01T00:00:02.000Z',
      message: { role: 'user', content: [{ type: 'text', text: 'keep u' }] },
    })
    const aKeep = mkMsg({
      uuid: A_KEEP,
      parentUuid: U_KEEP,
      type: 'assistant',
      timestamp: '2026-01-01T00:00:03.000Z',
      message: {
        role: 'assistant',
        content: [{ type: 'text', text: 'keep a' }],
        id: 'm-keep',
        model: 't',
      },
    })
    const uB1 = mkMsg({
      uuid: U_B1,
      parentUuid: A_KEEP,
      type: 'user',
      timestamp: '2026-01-01T00:00:04.000Z',
      message: { role: 'user', content: [{ type: 'text', text: 'branch1 u' }] },
    })
    const aB1 = mkMsg({
      uuid: A_B1,
      parentUuid: U_B1,
      type: 'assistant',
      timestamp: '2026-01-01T00:00:05.000Z',
      message: {
        role: 'assistant',
        content: [{ type: 'text', text: 'branch1 a' }],
        id: 'm-b1',
        model: 't',
      },
    })
    const uB2 = mkMsg({
      uuid: U_B2,
      parentUuid: A_KEEP,
      type: 'user',
      timestamp: '2026-01-01T00:00:06.000Z',
      message: { role: 'user', content: [{ type: 'text', text: 'branch2 dead u' }] },
    })
    const aB2 = mkMsg({
      uuid: A_B2,
      parentUuid: U_B2,
      type: 'assistant',
      timestamp: '2026-01-01T00:00:07.000Z',
      message: {
        role: 'assistant',
        content: [{ type: 'text', text: 'branch2 dead a' }],
        id: 'm-b2',
        model: 't',
      },
    })

    // 切回早先分支 B1 并从 index=3 (uB1) 起执行 direction='from' 前缀压缩
    const activeMessages = [uCold, uKeep, aKeep, uB1, aB1] as unknown as Message[]
    const logicalParentUuid = resolvePartialCompactLogicalParentUuid(
      activeMessages,
      3,
      'from',
      activeMessages.slice(0, 3),
    )
    expect(logicalParentUuid).toBe(A_B1)

    const map = new Map<string, TranscriptMessage>()
    for (const m of [uCold, uKeep, aKeep, uB1, aB1, uB2, aB2]) {
      map.set(m.uuid, m)
    }
    map.set(
      B1,
      mkMsg({
        uuid: B1,
        parentUuid: null,
        logicalParentUuid,
        type: 'system',
        subtype: 'compact_boundary',
        content: 'Conversation compacted',
        level: 'info',
        timestamp: '2026-01-01T00:00:08.000Z',
        compactMetadata: {
          trigger: 'manual',
          preTokens: 100,
          messagesSummarized: 2,
          preservedSegment: {
            headUuid: U_KEEP,
            anchorUuid: B1,
            tailUuid: A_KEEP,
          },
        },
      }),
    )
    map.set(
      U_SUMMARY,
      mkMsg({
        uuid: U_SUMMARY,
        parentUuid: B1,
        type: 'user',
        isCompactSummary: true,
        timestamp: '2026-01-01T00:00:09.000Z',
        message: { role: 'user', content: [{ type: 'text', text: 'summary' }] },
      }),
    )
    map.set(
      U_NEXT,
      mkMsg({
        uuid: U_NEXT,
        parentUuid: U_SUMMARY,
        type: 'user',
        timestamp: '2026-01-01T00:00:10.000Z',
        message: { role: 'user', content: [{ type: 'text', text: 'next' }] },
      }),
    )

    applyPreservedSegmentRelinks(map)
    const boundary = map.get(B1) as TranscriptMessage & { logicalParentUuid?: string | null }
    expect(boundary.logicalParentUuid).toBe(A_B1)
    expect(map.get(U_B1)?.parentUuid).toBe(U_COLD)
    // 未被选中的废弃分支不被改挂到 preKeepParentUuid
    expect(map.get(U_B2)?.parentUuid).toBe(A_KEEP)

    const chain = buildConversationChain(map, map.get(U_NEXT)!)
    const uuids = chain.map((m) => m.uuid)
    expect(uuids).toEqual([U_COLD, U_B1, A_B1, B1, U_KEEP, A_KEEP, U_SUMMARY, U_NEXT])
    expect(uuids).not.toContain(U_B2)
    expect(uuids).not.toContain(A_B2)
  })

  test('旧版前缀压缩（logicalParentUuid===tailUuid）排除从保留段内部节点分叉的废弃分支', () => {
    const U_KEEP = '56565656-5656-4565-8565-565656565656'
    const A_KEEP = '78787878-7878-4787-8787-787878787878'
    const U_LIVE = '90909090-9090-4909-8909-909090909090'
    const A_LIVE = 'abababab-abab-4aba-8aba-abababababab'
    const U_SUMMARY = 'cdcdcdcd-cdcd-4cdc-8cdc-cdcdcdcdcdcd'
    const U_NEXT = 'efefefef-efef-4efe-8efe-efefefefefef'
    const map = new Map<string, TranscriptMessage>()
    const put = (m: TranscriptMessage) => map.set(m.uuid, m)

    put(
      mkMsg({
        uuid: U_COLD,
        parentUuid: null,
        type: 'user',
        timestamp: '2026-01-01T00:00:01.000Z',
        message: { role: 'user', content: [{ type: 'text', text: 'cold' }] },
      }),
    )
    put(
      mkMsg({
        uuid: U_KEEP,
        parentUuid: U_COLD,
        type: 'user',
        timestamp: '2026-01-01T00:00:02.000Z',
        message: { role: 'user', content: [{ type: 'text', text: 'keep u' }] },
      }),
    )
    put(
      mkMsg({
        uuid: A_KEEP,
        parentUuid: U_KEEP,
        type: 'assistant',
        timestamp: '2026-01-01T00:00:03.000Z',
        message: {
          role: 'assistant',
          content: [{ type: 'text', text: 'keep a' }],
          id: 'm-keep',
          model: 't',
        },
      }),
    )
    put(
      mkMsg({
        uuid: U_LIVE,
        parentUuid: A_KEEP,
        type: 'user',
        timestamp: '2026-01-01T00:00:04.000Z',
        message: { role: 'user', content: [{ type: 'text', text: 'live u' }] },
      }),
    )
    put(
      mkMsg({
        uuid: A_LIVE,
        parentUuid: U_LIVE,
        type: 'assistant',
        timestamp: '2026-01-01T00:00:05.000Z',
        message: {
          role: 'assistant',
          content: [{ type: 'text', text: 'live a' }],
          id: 'm-live',
          model: 't',
        },
      }),
    )
    // 从保留段内部节点 U_KEEP（而非 tailUuid=A_KEEP）分叉出的更晚废弃分支
    put(
      mkMsg({
        uuid: U_DEAD,
        parentUuid: U_KEEP,
        type: 'user',
        timestamp: '2026-01-01T00:00:06.000Z',
        message: { role: 'user', content: [{ type: 'text', text: 'dead internal fork u' }] },
      }),
    )
    put(
      mkMsg({
        uuid: A_DEAD,
        parentUuid: U_DEAD,
        type: 'assistant',
        timestamp: '2026-01-01T00:00:07.000Z',
        message: {
          role: 'assistant',
          content: [{ type: 'text', text: 'dead internal fork a' }],
          id: 'm-dead',
          model: 't',
        },
      }),
    )
    put(
      mkMsg({
        uuid: B1,
        parentUuid: null,
        logicalParentUuid: A_KEEP,
        type: 'system',
        subtype: 'compact_boundary',
        content: 'Conversation compacted',
        level: 'info',
        timestamp: '2026-01-01T00:00:08.000Z',
        compactMetadata: {
          trigger: 'manual',
          preTokens: 100,
          preservedSegment: {
            headUuid: U_KEEP,
            anchorUuid: B1,
            tailUuid: A_KEEP,
          },
        },
      }),
    )
    put(
      mkMsg({
        uuid: U_SUMMARY,
        parentUuid: B1,
        type: 'user',
        isCompactSummary: true,
        timestamp: '2026-01-01T00:00:09.000Z',
        message: { role: 'user', content: [{ type: 'text', text: 'summary' }] },
      }),
    )
    put(
      mkMsg({
        uuid: U_NEXT,
        parentUuid: U_SUMMARY,
        type: 'user',
        timestamp: '2026-01-01T00:00:10.000Z',
        message: { role: 'user', content: [{ type: 'text', text: 'next' }] },
      }),
    )

    applyPreservedSegmentRelinks(map)
    const boundary = map.get(B1) as TranscriptMessage & { logicalParentUuid?: string | null }
    expect(boundary.logicalParentUuid).toBe(A_LIVE)

    const chain = buildConversationChain(map, map.get(U_NEXT)!)
    const uuids = chain.map((m) => m.uuid)
    expect(uuids).toEqual([U_COLD, U_LIVE, A_LIVE, B1, U_KEEP, A_KEEP, U_SUMMARY, U_NEXT])
    expect(uuids).not.toContain(U_DEAD)
    expect(uuids).not.toContain(A_DEAD)
  })

  test('旧版前缀压缩（logicalParentUuid===tailUuid）同 tailUuid 双分支按 messagesSummarized 消歧', () => {
    const U_KEEP = '56565656-5656-4565-8565-565656565656'
    const A_KEEP = '78787878-7878-4787-8787-787878787878'
    const U_B1_1 = '12121212-1212-4121-8121-000000000001'
    const A_B1_1 = '12121212-1212-4121-8121-000000000002'
    const U_B1_2 = '12121212-1212-4121-8121-000000000003'
    const A_B1_2 = '12121212-1212-4121-8121-000000000004'
    const U_SUMMARY = 'cdcdcdcd-cdcd-4cdc-8cdc-cdcdcdcdcdcd'
    const U_NEXT = 'efefefef-efef-4efe-8efe-efefefefefef'
    const map = new Map<string, TranscriptMessage>()
    const put = (m: TranscriptMessage) => map.set(m.uuid, m)

    put(
      mkMsg({
        uuid: U_COLD,
        parentUuid: null,
        type: 'user',
        timestamp: '2026-01-01T00:00:01.000Z',
        message: { role: 'user', content: [{ type: 'text', text: 'cold' }] },
      }),
    )
    put(
      mkMsg({
        uuid: U_KEEP,
        parentUuid: U_COLD,
        type: 'user',
        timestamp: '2026-01-01T00:00:02.000Z',
        message: { role: 'user', content: [{ type: 'text', text: 'keep u' }] },
      }),
    )
    put(
      mkMsg({
        uuid: A_KEEP,
        parentUuid: U_KEEP,
        type: 'assistant',
        timestamp: '2026-01-01T00:00:03.000Z',
        message: {
          role: 'assistant',
          content: [{ type: 'text', text: 'keep a' }],
          id: 'm-keep',
          model: 't',
        },
      }),
    )
    // 分支 1（4 条消息，早于废弃分支）
    put(
      mkMsg({
        uuid: U_B1_1,
        parentUuid: A_KEEP,
        type: 'user',
        timestamp: '2026-01-01T00:00:04.000Z',
        message: { role: 'user', content: [{ type: 'text', text: 'b1-u1' }] },
      }),
    )
    put(
      mkMsg({
        uuid: A_B1_1,
        parentUuid: U_B1_1,
        type: 'assistant',
        timestamp: '2026-01-01T00:00:05.000Z',
        message: {
          role: 'assistant',
          content: [{ type: 'text', text: 'b1-a1' }],
          id: 'm-b1-1',
          model: 't',
        },
      }),
    )
    put(
      mkMsg({
        uuid: U_B1_2,
        parentUuid: A_B1_1,
        type: 'user',
        timestamp: '2026-01-01T00:00:06.000Z',
        message: { role: 'user', content: [{ type: 'text', text: 'b1-u2' }] },
      }),
    )
    put(
      mkMsg({
        uuid: A_B1_2,
        parentUuid: U_B1_2,
        type: 'assistant',
        timestamp: '2026-01-01T00:00:07.000Z',
        message: {
          role: 'assistant',
          content: [{ type: 'text', text: 'b1-a2' }],
          id: 'm-b1-2',
          model: 't',
        },
      }),
    )
    // 分支 2（2 条消息，时间戳更晚但消息数不匹配）
    put(
      mkMsg({
        uuid: U_DEAD,
        parentUuid: A_KEEP,
        type: 'user',
        timestamp: '2026-01-01T00:00:08.000Z',
        message: { role: 'user', content: [{ type: 'text', text: 'dead-u' }] },
      }),
    )
    put(
      mkMsg({
        uuid: A_DEAD,
        parentUuid: U_DEAD,
        type: 'assistant',
        timestamp: '2026-01-01T00:00:09.000Z',
        message: {
          role: 'assistant',
          content: [{ type: 'text', text: 'dead-a' }],
          id: 'm-dead',
          model: 't',
        },
      }),
    )
    put(
      mkMsg({
        uuid: B1,
        parentUuid: null,
        logicalParentUuid: A_KEEP,
        type: 'system',
        subtype: 'compact_boundary',
        content: 'Conversation compacted',
        level: 'info',
        timestamp: '2026-01-01T00:00:10.000Z',
        compactMetadata: {
          trigger: 'manual',
          preTokens: 100,
          messagesSummarized: 4,
          preservedSegment: {
            headUuid: U_KEEP,
            anchorUuid: B1,
            tailUuid: A_KEEP,
          },
        },
      }),
    )
    put(
      mkMsg({
        uuid: U_SUMMARY,
        parentUuid: B1,
        type: 'user',
        isCompactSummary: true,
        timestamp: '2026-01-01T00:00:11.000Z',
        message: { role: 'user', content: [{ type: 'text', text: 'summary' }] },
      }),
    )
    put(
      mkMsg({
        uuid: U_NEXT,
        parentUuid: U_SUMMARY,
        type: 'user',
        timestamp: '2026-01-01T00:00:12.000Z',
        message: { role: 'user', content: [{ type: 'text', text: 'next' }] },
      }),
    )

    applyPreservedSegmentRelinks(map)
    const boundary = map.get(B1) as TranscriptMessage & { logicalParentUuid?: string | null }
    expect(boundary.logicalParentUuid).toBe(A_B1_2)

    const chain = buildConversationChain(map, map.get(U_NEXT)!)
    const uuids = chain.map((m) => m.uuid)
    expect(uuids).toEqual([
      U_COLD,
      U_B1_1,
      A_B1_1,
      U_B1_2,
      A_B1_2,
      B1,
      U_KEEP,
      A_KEEP,
      U_SUMMARY,
      U_NEXT,
    ])
    expect(uuids).not.toContain(U_DEAD)
    expect(uuids).not.toContain(A_DEAD)
  })

  test('旧版前缀压缩（logicalParentUuid===tailUuid）忽略旁挂 system 消息并按最新时间戳选对话叶', () => {
    const U_KEEP = '56565656-5656-4565-8565-565656565656'
    const A_KEEP = '78787878-7878-4787-8787-787878787878'
    const U_LIVE = '90909090-9090-4909-8909-909090909090'
    const A_LIVE = 'abababab-abab-4aba-8aba-abababababab'
    const SYS_SIDE = '13131313-1313-4131-8131-131313131313'
    const U_SUMMARY = 'cdcdcdcd-cdcd-4cdc-8cdc-cdcdcdcdcdcd'
    const U_NEXT = 'efefefef-efef-4efe-8efe-efefefefefef'
    const map = new Map<string, TranscriptMessage>()
    const put = (m: TranscriptMessage) => map.set(m.uuid, m)

    put(
      mkMsg({
        uuid: U_COLD,
        parentUuid: null,
        type: 'user',
        timestamp: '2026-01-01T00:00:01.000Z',
        message: { role: 'user', content: [{ type: 'text', text: 'cold' }] },
      }),
    )
    put(
      mkMsg({
        uuid: U_KEEP,
        parentUuid: U_COLD,
        type: 'user',
        timestamp: '2026-01-01T00:00:02.000Z',
        message: { role: 'user', content: [{ type: 'text', text: 'keep u' }] },
      }),
    )
    put(
      mkMsg({
        uuid: A_KEEP,
        parentUuid: U_KEEP,
        type: 'assistant',
        timestamp: '2026-01-01T00:00:03.000Z',
        message: {
          role: 'assistant',
          content: [{ type: 'text', text: 'keep a' }],
          id: 'm-keep',
          model: 't',
        },
      }),
    )
    // 较早时间线的废弃分支（但在 JSONL 中插入在后面也可以覆盖时间顺序）
    put(
      mkMsg({
        uuid: U_DEAD,
        parentUuid: A_KEEP,
        type: 'user',
        timestamp: '2026-01-01T00:00:04.000Z',
        message: { role: 'user', content: [{ type: 'text', text: 'older dead u' }] },
      }),
    )
    put(
      mkMsg({
        uuid: U_LIVE,
        parentUuid: A_KEEP,
        type: 'user',
        timestamp: '2026-01-01T00:00:06.000Z',
        message: { role: 'user', content: [{ type: 'text', text: 'newer live u' }] },
      }),
    )
    put(
      mkMsg({
        uuid: A_LIVE,
        parentUuid: U_LIVE,
        type: 'assistant',
        timestamp: '2026-01-01T00:00:07.000Z',
        message: {
          role: 'assistant',
          content: [{ type: 'text', text: 'newer live a' }],
          id: 'm-live',
          model: 't',
        },
      }),
    )
    // 挂在 U_LIVE 旁的更晚 system 消息，以及放在更后位置的较早时间戳死节点
    put(
      mkMsg({
        uuid: SYS_SIDE,
        parentUuid: U_LIVE,
        type: 'system',
        subtype: 'informational',
        content: 'side system notice',
        level: 'info',
        timestamp: '2026-01-01T00:00:08.000Z',
      }),
    )
    put(
      mkMsg({
        uuid: A_DEAD,
        parentUuid: U_DEAD,
        type: 'assistant',
        timestamp: '2026-01-01T00:00:05.000Z',
        message: {
          role: 'assistant',
          content: [{ type: 'text', text: 'older dead a' }],
          id: 'm-dead',
          model: 't',
        },
      }),
    )
    put(
      mkMsg({
        uuid: B1,
        parentUuid: null,
        logicalParentUuid: A_KEEP,
        type: 'system',
        subtype: 'compact_boundary',
        content: 'Conversation compacted',
        level: 'info',
        timestamp: '2026-01-01T00:00:09.000Z',
        compactMetadata: {
          trigger: 'manual',
          preTokens: 100,
          preservedSegment: {
            headUuid: U_KEEP,
            anchorUuid: B1,
            tailUuid: A_KEEP,
          },
        },
      }),
    )
    put(
      mkMsg({
        uuid: U_SUMMARY,
        parentUuid: B1,
        type: 'user',
        isCompactSummary: true,
        timestamp: '2026-01-01T00:00:10.000Z',
        message: { role: 'user', content: [{ type: 'text', text: 'summary' }] },
      }),
    )
    put(
      mkMsg({
        uuid: U_NEXT,
        parentUuid: U_SUMMARY,
        type: 'user',
        timestamp: '2026-01-01T00:00:11.000Z',
        message: { role: 'user', content: [{ type: 'text', text: 'next' }] },
      }),
    )

    applyPreservedSegmentRelinks(map)
    const boundary = map.get(B1) as TranscriptMessage & { logicalParentUuid?: string | null }
    expect(boundary.logicalParentUuid).toBe(A_LIVE)

    const chain = buildConversationChain(map, map.get(U_NEXT)!)
    const uuids = chain.map((m) => m.uuid)
    expect(uuids).toEqual([U_COLD, U_LIVE, A_LIVE, B1, U_KEEP, A_KEEP, U_SUMMARY, U_NEXT])
    expect(uuids).not.toContain(SYS_SIDE)
    expect(uuids).not.toContain(U_DEAD)
    expect(uuids).not.toContain(A_DEAD)
  })

  test('后缀保留压缩忽略 tailUuid 之后因回退产生的废弃分支', () => {
    const U_KEEP = '56565656-5656-4565-8565-565656565656'
    const A_KEEP = '78787878-7878-4787-8787-787878787878'
    const U_SUMMARY = '90909090-9090-4909-8909-909090909090'
    const U_NEXT = 'abababab-abab-4aba-8aba-abababababab'
    const map = new Map<string, TranscriptMessage>()
    const put = (m: TranscriptMessage) => map.set(m.uuid, m)

    put(
      mkMsg({
        uuid: U_COLD,
        parentUuid: null,
        type: 'user',
        timestamp: '2026-01-01T00:00:01.000Z',
        message: { role: 'user', content: [{ type: 'text', text: 'cold' }] },
      }),
    )
    put(
      mkMsg({
        uuid: U_KEEP,
        parentUuid: U_COLD,
        type: 'user',
        timestamp: '2026-01-01T00:00:02.000Z',
        message: { role: 'user', content: [{ type: 'text', text: 'keep u' }] },
      }),
    )
    put(
      mkMsg({
        uuid: A_KEEP,
        parentUuid: U_KEEP,
        type: 'assistant',
        timestamp: '2026-01-01T00:00:03.000Z',
        message: {
          role: 'assistant',
          content: [{ type: 'text', text: 'keep a' }],
          id: 'm-keep',
          model: 't',
        },
      }),
    )
    // 用户曾经往下走了一段，随后 rewind 回 A_KEEP 后再触发后缀压缩
    put(
      mkMsg({
        uuid: U_DEAD,
        parentUuid: A_KEEP,
        type: 'user',
        timestamp: '2026-01-01T00:00:04.000Z',
        message: { role: 'user', content: [{ type: 'text', text: 'rewound dead u' }] },
      }),
    )
    put(
      mkMsg({
        uuid: A_DEAD,
        parentUuid: U_DEAD,
        type: 'assistant',
        timestamp: '2026-01-01T00:00:05.000Z',
        message: {
          role: 'assistant',
          content: [{ type: 'text', text: 'rewound dead a' }],
          id: 'm-dead',
          model: 't',
        },
      }),
    )
    put(
      mkMsg({
        uuid: B1,
        parentUuid: null,
        logicalParentUuid: A_KEEP,
        type: 'system',
        subtype: 'compact_boundary',
        content: 'Conversation compacted',
        level: 'info',
        timestamp: '2026-01-01T00:00:06.000Z',
        compactMetadata: {
          trigger: 'auto',
          preTokens: 100,
          preservedSegment: {
            headUuid: U_KEEP,
            anchorUuid: U_SUMMARY,
            tailUuid: A_KEEP,
          },
        },
      }),
    )
    put(
      mkMsg({
        uuid: U_SUMMARY,
        parentUuid: B1,
        type: 'user',
        isCompactSummary: true,
        timestamp: '2026-01-01T00:00:07.000Z',
        message: { role: 'user', content: [{ type: 'text', text: 'summary' }] },
      }),
    )
    put(
      mkMsg({
        uuid: U_NEXT,
        parentUuid: U_SUMMARY,
        type: 'user',
        timestamp: '2026-01-01T00:00:08.000Z',
        message: { role: 'user', content: [{ type: 'text', text: 'next' }] },
      }),
    )

    applyPreservedSegmentRelinks(map)
    const boundary = map.get(B1) as TranscriptMessage & { logicalParentUuid?: string | null }
    expect(boundary.logicalParentUuid).toBe(U_COLD)

    const chain = buildConversationChain(map, map.get(U_NEXT)!)
    const uuids = chain.map((m) => m.uuid)
    expect(uuids).toEqual([U_COLD, B1, U_SUMMARY, U_KEEP, A_KEEP, U_NEXT])
    expect(uuids).not.toContain(U_DEAD)
    expect(uuids).not.toContain(A_DEAD)
  })

  test('前缀压缩跳过末尾多种未落盘消息（attachment/progress/tombstone/仅内存）且不拉回后写废弃分支', () => {
    const U_KEEP = '56565656-5656-4565-8565-565656565656'
    const A_KEEP = '78787878-7878-4787-8787-787878787878'
    const U_B1 = '11112222-1111-4111-8111-111122221111'
    const A_B1 = '11112222-1111-4111-8111-111122222222'
    const ATT_MEM = '11112222-1111-4111-8111-111122223333'
    const PROG_MEM = '11112222-1111-4111-8111-111122224444'
    const TOMB_MEM = '11112222-1111-4111-8111-111122225555'
    const U_MEM_ONLY = '11112222-1111-4111-8111-111122226666'
    const U_B2 = '33334444-3333-4333-8333-333344441111'
    const A_B2 = '33334444-3333-4333-8333-333344442222'
    const U_SUMMARY = 'cdcdcdcd-cdcd-4cdc-8cdc-cdcdcdcdcdcd'
    const U_NEXT = 'efefefef-efef-4efe-8efe-efefefefefef'

    const uCold = mkMsg({
      uuid: U_COLD,
      parentUuid: null,
      type: 'user',
      timestamp: '2026-01-01T00:00:01.000Z',
      message: { role: 'user', content: [{ type: 'text', text: 'cold' }] },
    })
    const uKeep = mkMsg({
      uuid: U_KEEP,
      parentUuid: U_COLD,
      type: 'user',
      timestamp: '2026-01-01T00:00:02.000Z',
      message: { role: 'user', content: [{ type: 'text', text: 'keep u' }] },
    })
    const aKeep = mkMsg({
      uuid: A_KEEP,
      parentUuid: U_KEEP,
      type: 'assistant',
      timestamp: '2026-01-01T00:00:03.000Z',
      message: {
        role: 'assistant',
        content: [{ type: 'text', text: 'keep a' }],
        id: 'm-keep',
        model: 't',
      },
    })
    const uB1 = mkMsg({
      uuid: U_B1,
      parentUuid: A_KEEP,
      type: 'user',
      timestamp: '2026-01-01T00:00:04.000Z',
      message: { role: 'user', content: [{ type: 'text', text: 'branch1 u' }] },
    })
    const aB1 = mkMsg({
      uuid: A_B1,
      parentUuid: U_B1,
      type: 'assistant',
      timestamp: '2026-01-01T00:00:05.000Z',
      message: {
        role: 'assistant',
        content: [{ type: 'text', text: 'branch1 a' }],
        id: 'm-b1',
        model: 't',
      },
    })
    const attMem = {
      uuid: ATT_MEM,
      type: 'attachment',
      timestamp: '2026-01-01T00:00:06.000Z',
      attachment: { type: 'text', content: 'unlogged attachment' },
    }
    const progMem = {
      uuid: PROG_MEM,
      type: 'progress',
      timestamp: '2026-01-01T00:00:07.000Z',
      data: { type: 'bash_progress' },
      toolUseID: 't1',
      parentToolUseID: 'pt1',
    }
    const tombMem = {
      uuid: TOMB_MEM,
      type: 'system',
      subtype: 'tombstone',
      content: 'removed',
      timestamp: '2026-01-01T00:00:08.000Z',
      message: aB1,
    }
    const uMemOnly = mkMsg({
      uuid: U_MEM_ONLY,
      parentUuid: A_B1,
      type: 'user',
      timestamp: '2026-01-01T00:00:09.000Z',
      message: { role: 'user', content: [{ type: 'text', text: 'unflushed mem only' }] },
    })

    const persistedUuids = new Set([U_COLD, U_KEEP, A_KEEP, U_B1, A_B1, U_B2, A_B2])
    const allMessages = [
      uCold,
      uKeep,
      aKeep,
      uB1,
      aB1,
      attMem,
      progMem,
      tombMem,
      uMemOnly,
    ] as unknown as Message[]
    const logicalParentUuid = resolvePartialCompactLogicalParentUuid(
      allMessages,
      3,
      'from',
      allMessages.slice(0, 3),
      persistedUuids,
    )
    expect(logicalParentUuid).toBe(A_B1)

    const map = new Map<string, TranscriptMessage>()
    const put = (m: TranscriptMessage) => map.set(m.uuid, m)
    put(uCold)
    put(uKeep)
    put(aKeep)
    put(uB1)
    put(aB1)
    put(
      mkMsg({
        uuid: U_B2,
        parentUuid: A_KEEP,
        type: 'user',
        timestamp: '2026-01-01T00:00:10.000Z',
        message: { role: 'user', content: [{ type: 'text', text: 'dead b2 u' }] },
      }),
    )
    put(
      mkMsg({
        uuid: A_B2,
        parentUuid: U_B2,
        type: 'assistant',
        timestamp: '2026-01-01T00:00:11.000Z',
        message: {
          role: 'assistant',
          content: [{ type: 'text', text: 'dead b2 a' }],
          id: 'm-b2',
          model: 't',
        },
      }),
    )
    put(
      mkMsg({
        uuid: B1,
        parentUuid: null,
        logicalParentUuid,
        type: 'system',
        subtype: 'compact_boundary',
        content: 'Conversation compacted',
        level: 'info',
        timestamp: '2026-01-01T00:00:12.000Z',
        compactMetadata: {
          trigger: 'manual',
          preTokens: 100,
          preservedSegment: {
            headUuid: U_KEEP,
            anchorUuid: B1,
            tailUuid: A_KEEP,
          },
        },
      }),
    )
    put(
      mkMsg({
        uuid: U_SUMMARY,
        parentUuid: B1,
        type: 'user',
        isCompactSummary: true,
        timestamp: '2026-01-01T00:00:13.000Z',
        message: { role: 'user', content: [{ type: 'text', text: 'summary' }] },
      }),
    )
    put(
      mkMsg({
        uuid: U_NEXT,
        parentUuid: U_SUMMARY,
        type: 'user',
        timestamp: '2026-01-01T00:00:14.000Z',
        message: { role: 'user', content: [{ type: 'text', text: 'next' }] },
      }),
    )

    applyPreservedSegmentRelinks(map)
    const chain = buildConversationChain(map, map.get(U_NEXT)!)
    const uuids = chain.map((m) => m.uuid)
    expect(uuids).toEqual([U_COLD, U_B1, A_B1, B1, U_KEEP, A_KEEP, U_SUMMARY, U_NEXT])
    expect(uuids).not.toContain(U_B2)
    expect(uuids).not.toContain(A_B2)
    expect(uuids).not.toContain(U_MEM_ONLY)
  })

  test('前缀压缩被摘要后缀全为未落盘消息且 tailUuid 后存在废弃分支时，不回退 tailUuid 且不拉回废弃分支', () => {
    const U_KEEP = '56565656-5656-4565-8565-565656565656'
    const A_KEEP = '78787878-7878-4787-8787-787878787878'
    const ATT_MEM = '11112222-1111-4111-8111-111122223333'
    const U_B2 = '33334444-3333-4333-8333-333344441111'
    const A_B2 = '33334444-3333-4333-8333-333344442222'
    const U_SUMMARY = 'cdcdcdcd-cdcd-4cdc-8cdc-cdcdcdcdcdcd'
    const U_NEXT = 'efefefef-efef-4efe-8efe-efefefefefef'

    // 情况 1：保留段之前存在冷历史 U_COLD
    const uCold = mkMsg({
      uuid: U_COLD,
      parentUuid: null,
      type: 'user',
      timestamp: '2026-01-01T00:00:01.000Z',
      message: { role: 'user', content: [{ type: 'text', text: 'cold' }] },
    })
    const uKeepWithCold = mkMsg({
      uuid: U_KEEP,
      parentUuid: U_COLD,
      type: 'user',
      timestamp: '2026-01-01T00:00:02.000Z',
      message: { role: 'user', content: [{ type: 'text', text: 'keep u' }] },
    })
    const aKeep = mkMsg({
      uuid: A_KEEP,
      parentUuid: U_KEEP,
      type: 'assistant',
      timestamp: '2026-01-01T00:00:03.000Z',
      message: {
        role: 'assistant',
        content: [{ type: 'text', text: 'keep a' }],
        id: 'm-keep',
        model: 't',
      },
    })
    const attMem = {
      uuid: ATT_MEM,
      type: 'attachment',
      timestamp: '2026-01-01T00:00:04.000Z',
      attachment: { type: 'text', content: 'only unpersisted suffix' },
    }

    const withColdMessages = [uCold, uKeepWithCold, aKeep, attMem] as unknown as Message[]
    const withColdKeep = [uKeepWithCold, aKeep] as unknown as Message[]
    const logicalWithCold = resolvePartialCompactLogicalParentUuid(
      withColdMessages,
      3,
      'from',
      withColdKeep,
      new Set([U_COLD, U_KEEP, A_KEEP, U_B2, A_B2]),
    )
    expect(logicalWithCold).toBe(U_COLD)

    const map1 = new Map<string, TranscriptMessage>()
    map1.set(uCold.uuid, uCold)
    map1.set(uKeepWithCold.uuid, uKeepWithCold)
    map1.set(aKeep.uuid, aKeep)
    map1.set(
      U_B2,
      mkMsg({
        uuid: U_B2,
        parentUuid: A_KEEP,
        type: 'user',
        timestamp: '2026-01-01T00:00:05.000Z',
        message: { role: 'user', content: [{ type: 'text', text: 'dead b2 u' }] },
      }),
    )
    map1.set(
      A_B2,
      mkMsg({
        uuid: A_B2,
        parentUuid: U_B2,
        type: 'assistant',
        timestamp: '2026-01-01T00:00:06.000Z',
        message: {
          role: 'assistant',
          content: [{ type: 'text', text: 'dead b2 a' }],
          id: 'm-b2',
          model: 't',
        },
      }),
    )
    map1.set(
      B1,
      mkMsg({
        uuid: B1,
        parentUuid: null,
        logicalParentUuid: logicalWithCold,
        type: 'system',
        subtype: 'compact_boundary',
        content: 'Conversation compacted',
        level: 'info',
        timestamp: '2026-01-01T00:00:07.000Z',
        compactMetadata: {
          trigger: 'manual',
          preTokens: 100,
          preservedSegment: {
            headUuid: U_KEEP,
            anchorUuid: B1,
            tailUuid: A_KEEP,
          },
        },
      }),
    )
    map1.set(
      U_SUMMARY,
      mkMsg({
        uuid: U_SUMMARY,
        parentUuid: B1,
        type: 'user',
        isCompactSummary: true,
        timestamp: '2026-01-01T00:00:08.000Z',
        message: { role: 'user', content: [{ type: 'text', text: 'summary' }] },
      }),
    )
    map1.set(
      U_NEXT,
      mkMsg({
        uuid: U_NEXT,
        parentUuid: U_SUMMARY,
        type: 'user',
        timestamp: '2026-01-01T00:00:09.000Z',
        message: { role: 'user', content: [{ type: 'text', text: 'next' }] },
      }),
    )

    applyPreservedSegmentRelinks(map1)
    const chain1 = buildConversationChain(map1, map1.get(U_NEXT)!).map((m) => m.uuid)
    expect(chain1).toEqual([U_COLD, B1, U_KEEP, A_KEEP, U_SUMMARY, U_NEXT])
    expect(chain1).not.toContain(U_B2)
    expect(chain1).not.toContain(A_B2)

    // 情况 2：保留段从会话根起步（无前置冷历史），应显式落为 logicalParentUuid: null
    const uKeepRoot = mkMsg({
      uuid: U_KEEP,
      parentUuid: null,
      type: 'user',
      timestamp: '2026-01-01T00:00:02.000Z',
      message: { role: 'user', content: [{ type: 'text', text: 'keep root' }] },
    })
    const rootMessages = [uKeepRoot, aKeep, attMem] as unknown as Message[]
    const rootKeep = [uKeepRoot, aKeep] as unknown as Message[]
    const logicalRoot = resolvePartialCompactLogicalParentUuid(
      rootMessages,
      2,
      'from',
      rootKeep,
      new Set([U_KEEP, A_KEEP, U_B2, A_B2]),
    )
    expect(logicalRoot).toBeNull()
    const boundaryRoot = createCompactBoundaryMessage('manual', 100, logicalRoot)
    expect(boundaryRoot.logicalParentUuid).toBeNull()

    const map2 = new Map<string, TranscriptMessage>()
    map2.set(uKeepRoot.uuid, uKeepRoot)
    map2.set(aKeep.uuid, aKeep)
    map2.set(
      U_B2,
      mkMsg({
        uuid: U_B2,
        parentUuid: A_KEEP,
        type: 'user',
        timestamp: '2026-01-01T00:00:05.000Z',
        message: { role: 'user', content: [{ type: 'text', text: 'dead b2 u' }] },
      }),
    )
    map2.set(
      A_B2,
      mkMsg({
        uuid: A_B2,
        parentUuid: U_B2,
        type: 'assistant',
        timestamp: '2026-01-01T00:00:06.000Z',
        message: {
          role: 'assistant',
          content: [{ type: 'text', text: 'dead b2 a' }],
          id: 'm-b2',
          model: 't',
        },
      }),
    )
    map2.set(
      B1,
      mkMsg({
        uuid: B1,
        parentUuid: null,
        logicalParentUuid: boundaryRoot.logicalParentUuid,
        type: 'system',
        subtype: 'compact_boundary',
        content: 'Conversation compacted',
        level: 'info',
        timestamp: '2026-01-01T00:00:07.000Z',
        compactMetadata: {
          trigger: 'manual',
          preTokens: 100,
          preservedSegment: {
            headUuid: U_KEEP,
            anchorUuid: B1,
            tailUuid: A_KEEP,
          },
        },
      }),
    )
    map2.set(
      U_SUMMARY,
      mkMsg({
        uuid: U_SUMMARY,
        parentUuid: B1,
        type: 'user',
        isCompactSummary: true,
        timestamp: '2026-01-01T00:00:08.000Z',
        message: { role: 'user', content: [{ type: 'text', text: 'summary' }] },
      }),
    )
    map2.set(
      U_NEXT,
      mkMsg({
        uuid: U_NEXT,
        parentUuid: U_SUMMARY,
        type: 'user',
        timestamp: '2026-01-01T00:00:09.000Z',
        message: { role: 'user', content: [{ type: 'text', text: 'next' }] },
      }),
    )

    applyPreservedSegmentRelinks(map2)
    const chain2 = buildConversationChain(map2, map2.get(U_NEXT)!).map((m) => m.uuid)
    expect(chain2).toEqual([B1, U_KEEP, A_KEEP, U_SUMMARY, U_NEXT])
    expect(chain2).not.toContain(U_B2)
    expect(chain2).not.toContain(A_B2)
  })

  test('旧文件兼容：前缀保留 boundary.logicalParentUuid 指向缺失的未落盘 UUID 且存在内部节点死分支时，降级到 tailUuid 子树而不全表回溯', () => {
    const U_KEEP = '56565656-5656-4565-8565-565656565656'
    const A_KEEP = '78787878-7878-4787-8787-787878787878'
    const U_LIVE = '90909090-9090-4909-8909-909090909090'
    const A_LIVE = 'abababab-abab-4aba-8aba-abababababab'
    const MISSING_UNPERSISTED = '12341234-1234-4123-8123-123412341234'
    const U_SUMMARY = 'cdcdcdcd-cdcd-4cdc-8cdc-cdcdcdcdcdcd'
    const U_NEXT = 'efefefef-efef-4efe-8efe-efefefefefef'

    const map = new Map<string, TranscriptMessage>()
    const put = (m: TranscriptMessage) => map.set(m.uuid, m)
    put(
      mkMsg({
        uuid: U_COLD,
        parentUuid: null,
        type: 'user',
        timestamp: '2026-01-01T00:00:01.000Z',
        message: { role: 'user', content: [{ type: 'text', text: 'cold' }] },
      }),
    )
    put(
      mkMsg({
        uuid: U_KEEP,
        parentUuid: U_COLD,
        type: 'user',
        timestamp: '2026-01-01T00:00:02.000Z',
        message: { role: 'user', content: [{ type: 'text', text: 'keep u' }] },
      }),
    )
    put(
      mkMsg({
        uuid: A_KEEP,
        parentUuid: U_KEEP,
        type: 'assistant',
        timestamp: '2026-01-01T00:00:03.000Z',
        message: {
          role: 'assistant',
          content: [{ type: 'text', text: 'keep a' }],
          id: 'm-keep',
          model: 't',
        },
      }),
    )
    put(
      mkMsg({
        uuid: U_LIVE,
        parentUuid: A_KEEP,
        type: 'user',
        timestamp: '2026-01-01T00:00:04.000Z',
        message: { role: 'user', content: [{ type: 'text', text: 'live u' }] },
      }),
    )
    put(
      mkMsg({
        uuid: A_LIVE,
        parentUuid: U_LIVE,
        type: 'assistant',
        timestamp: '2026-01-01T00:00:05.000Z',
        message: {
          role: 'assistant',
          content: [{ type: 'text', text: 'live a' }],
          id: 'm-live',
          model: 't',
        },
      }),
    )
    // 从保留段内部节点分叉的死分支（必须被排除）
    put(
      mkMsg({
        uuid: U_DEAD,
        parentUuid: U_KEEP,
        type: 'user',
        timestamp: '2026-01-01T00:00:06.000Z',
        message: { role: 'user', content: [{ type: 'text', text: 'dead internal u' }] },
      }),
    )
    put(
      mkMsg({
        uuid: A_DEAD,
        parentUuid: U_DEAD,
        type: 'assistant',
        timestamp: '2026-01-01T00:00:07.000Z',
        message: {
          role: 'assistant',
          content: [{ type: 'text', text: 'dead internal a' }],
          id: 'm-dead',
          model: 't',
        },
      }),
    )
    put(
      mkMsg({
        uuid: B1,
        parentUuid: null,
        logicalParentUuid: MISSING_UNPERSISTED,
        type: 'system',
        subtype: 'compact_boundary',
        content: 'Conversation compacted',
        level: 'info',
        timestamp: '2026-01-01T00:00:08.000Z',
        compactMetadata: {
          trigger: 'manual',
          preTokens: 100,
          preservedSegment: {
            headUuid: U_KEEP,
            anchorUuid: B1,
            tailUuid: A_KEEP,
          },
        },
      }),
    )
    put(
      mkMsg({
        uuid: U_SUMMARY,
        parentUuid: B1,
        type: 'user',
        isCompactSummary: true,
        timestamp: '2026-01-01T00:00:09.000Z',
        message: { role: 'user', content: [{ type: 'text', text: 'summary' }] },
      }),
    )
    put(
      mkMsg({
        uuid: U_NEXT,
        parentUuid: U_SUMMARY,
        type: 'user',
        timestamp: '2026-01-01T00:00:10.000Z',
        message: { role: 'user', content: [{ type: 'text', text: 'next' }] },
      }),
    )

    applyPreservedSegmentRelinks(map)
    const boundary = map.get(B1) as TranscriptMessage & { logicalParentUuid?: string | null }
    expect(boundary.logicalParentUuid).toBe(A_LIVE)

    const chain = buildConversationChain(map, map.get(U_NEXT)!).map((m) => m.uuid)
    expect(chain).toEqual([U_COLD, U_LIVE, A_LIVE, B1, U_KEEP, A_KEEP, U_SUMMARY, U_NEXT])
    expect(chain).not.toContain(U_DEAD)
    expect(chain).not.toContain(A_DEAD)
  })

  test.each([
    A_COLD,
    'ffffffff-ffff-4fff-8fff-ffffffffffff',
  ])('从旧 JSONL 加载前缀保留段时，用摘要计数恢复含纯文本的分支（%s）', async (logicalParentUuid) => {
    const entries = [
      mkMsg({
        uuid: U_COLD,
        parentUuid: null,
        type: 'user',
        message: { role: 'user', content: 'legacy keep' },
      }),
      mkMsg({
        uuid: A_COLD,
        parentUuid: U_COLD,
        type: 'assistant',
        message: { role: 'assistant', id: 'keep', model: 'test', content: 'legacy reply' },
      }),
      mkMsg({
        uuid: A_HOT_ROOT,
        parentUuid: A_COLD,
        type: 'assistant',
        message: { role: 'assistant', id: 'chosen', model: 'test', content: 'cold reply' },
      }),
      mkMsg({
        uuid: U_HOT,
        parentUuid: A_HOT_ROOT,
        type: 'user',
        message: { role: 'user', content: 'legacy follow-up' },
      }),
      mkMsg({
        uuid: A_DEAD,
        parentUuid: A_COLD,
        type: 'assistant',
        timestamp: '2026-01-01T00:01:00.000Z',
        message: { role: 'assistant', id: 'dead', model: 'test', content: 'discarded reply' },
      }),
      mkMsg({
        uuid: B1,
        parentUuid: null,
        logicalParentUuid,
        type: 'system',
        subtype: 'compact_boundary',
        compactMetadata: {
          trigger: 'manual',
          preTokens: 100,
          messagesSummarized: 2,
          preservedSegment: { headUuid: U_COLD, tailUuid: A_COLD, anchorUuid: B1 },
        },
      }),
      mkMsg({
        uuid: EARLY_COLD,
        parentUuid: B1,
        type: 'user',
        isCompactSummary: true,
        message: { role: 'user', content: 'summary' },
      }),
    ]
    const dir = await mkdtemp(join(tmpdir(), 'zy-legacy-prefix-'))
    try {
      const path = join(dir, `${SID}.jsonl`)
      await writeFile(path, `${entries.map((entry) => JSON.stringify(entry)).join('\n')}\n`)
      const { messages } = await loadTranscriptFile(path)
      expect(messages.get(B1)).toMatchObject({ logicalParentUuid: U_HOT })
      expect(messages.get(U_HOT)).toMatchObject({
        message: { content: [{ type: 'text', text: 'legacy follow-up' }] },
      })
      expect(messages.get(A_COLD)).toMatchObject({
        message: { content: [{ type: 'text', text: 'legacy reply' }] },
      })
      const chain = buildConversationChain(messages, messages.get(EARLY_COLD)!)
      expect(chain.map((message) => message.uuid)).toEqual([
        A_HOT_ROOT,
        U_HOT,
        B1,
        U_COLD,
        A_COLD,
        EARLY_COLD,
      ])
    } finally {
      await rm(dir, { recursive: true, force: true })
    }
  })

  test.each([
    false,
    true,
  ])('后缀保留段经过后续全量压缩后仍保留在 JSONL 恢复链中（大文件 %s）', async (large) => {
    const secondBoundary = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb'
    const finalSummary = 'cccccccc-cccc-4ccc-8ccc-cccccccccccc'
    const entries = [
      mkMsg({
        uuid: U_COLD,
        parentUuid: null,
        type: 'user',
        message: { role: 'user', content: large ? 'x'.repeat(6 * 1024 * 1024) : 'first' },
      }),
      mkMsg({
        uuid: A_COLD,
        parentUuid: U_COLD,
        type: 'assistant',
        message: { role: 'assistant', content: 'first reply' },
      }),
      mkMsg({
        uuid: U_HOT,
        parentUuid: A_COLD,
        type: 'user',
        message: { role: 'user', content: 'keep' },
      }),
      mkMsg({
        uuid: A_HOT_ROOT,
        parentUuid: U_HOT,
        type: 'assistant',
        message: { role: 'assistant', content: 'keep reply' },
      }),
      mkMsg({
        uuid: U_DEAD,
        parentUuid: A_HOT_ROOT,
        type: 'user',
        message: { role: 'user', content: 'discarded fork' },
      }),
      mkMsg({
        uuid: B1,
        parentUuid: null,
        logicalParentUuid: A_COLD,
        type: 'system',
        subtype: 'compact_boundary',
        compactMetadata: {
          trigger: 'manual',
          preTokens: 100,
          preservedSegment: { headUuid: U_HOT, tailUuid: A_HOT_ROOT, anchorUuid: EARLY_COLD },
        },
      }),
      mkMsg({
        uuid: EARLY_COLD,
        parentUuid: B1,
        type: 'user',
        isCompactSummary: true,
        message: { role: 'user', content: 'summary 1' },
      }),
      mkMsg({
        uuid: A_HOT_LEAF,
        parentUuid: EARLY_COLD,
        type: 'user',
        message: { role: 'user', content: 'follow-up' },
      }),
      mkMsg({
        uuid: secondBoundary,
        parentUuid: null,
        logicalParentUuid: A_HOT_LEAF,
        type: 'system',
        subtype: 'compact_boundary',
        compactMetadata: { trigger: 'auto', preTokens: 100 },
      }),
      mkMsg({
        uuid: finalSummary,
        parentUuid: secondBoundary,
        type: 'user',
        isCompactSummary: true,
        message: { role: 'user', content: 'summary 2' },
      }),
    ]
    const dir = await mkdtemp(join(tmpdir(), 'zy-historical-suffix-'))
    try {
      const path = join(dir, `${SID}.jsonl`)
      await writeFile(path, `${entries.map((entry) => JSON.stringify(entry)).join('\n')}\n`)
      const { messages } = await loadTranscriptFile(path)
      const chain = buildConversationChain(messages, messages.get(finalSummary)!)
      expect(chain.map((message) => message.uuid)).toEqual([
        U_COLD,
        A_COLD,
        B1,
        EARLY_COLD,
        U_HOT,
        A_HOT_ROOT,
        A_HOT_LEAF,
        secondBoundary,
        finalSummary,
      ])
    } finally {
      await rm(dir, { recursive: true, force: true })
    }
  })

  test('后缀保留段从会话根起步时，不恢复带有旧压缩边界的废弃分支', () => {
    const DEAD_BOUNDARY = 'dddddddd-dddd-4ddd-8ddd-dddddddddddd'
    const U_KEEP = '56565656-5656-4565-8565-565656565656'
    const A_KEEP = '78787878-7878-4787-8787-787878787878'
    const U_SUMMARY = '90909090-9090-4909-8909-909090909090'
    const U_NEXT = 'abababab-abab-4aba-8aba-abababababab'
    const map = new Map<string, TranscriptMessage>()
    const put = (m: TranscriptMessage) => map.set(m.uuid, m)

    // 会话中更早存在一条与当前活跃根无关的死分支
    put(
      mkMsg({
        uuid: U_DEAD,
        parentUuid: null,
        type: 'user',
        timestamp: '2026-01-01T00:00:01.000Z',
        message: { role: 'user', content: [{ type: 'text', text: 'earlier dead fork u' }] },
      }),
    )
    put(
      mkMsg({
        uuid: A_DEAD,
        parentUuid: U_DEAD,
        type: 'assistant',
        timestamp: '2026-01-01T00:00:02.000Z',
        message: {
          role: 'assistant',
          content: [{ type: 'text', text: 'earlier dead fork a' }],
          id: 'm-dead',
          model: 't',
        },
      }),
    )
    put(
      mkMsg({
        uuid: DEAD_BOUNDARY,
        parentUuid: null,
        logicalParentUuid: A_DEAD,
        type: 'system',
        subtype: 'compact_boundary',
        content: 'Conversation compacted',
        level: 'info',
        timestamp: '2026-01-01T00:00:02.500Z',
        compactMetadata: { trigger: 'manual', preTokens: 100 },
      }),
    )
    put(
      mkMsg({
        uuid: U_KEEP,
        parentUuid: null,
        type: 'user',
        timestamp: '2026-01-01T00:00:03.000Z',
        message: { role: 'user', content: [{ type: 'text', text: 'keep root u' }] },
      }),
    )
    put(
      mkMsg({
        uuid: A_KEEP,
        parentUuid: U_KEEP,
        type: 'assistant',
        timestamp: '2026-01-01T00:00:04.000Z',
        message: {
          role: 'assistant',
          content: [{ type: 'text', text: 'keep root a' }],
          id: 'm-keep',
          model: 't',
        },
      }),
    )
    put(
      mkMsg({
        uuid: B1,
        parentUuid: null,
        logicalParentUuid: A_KEEP,
        type: 'system',
        subtype: 'compact_boundary',
        content: 'Conversation compacted',
        level: 'info',
        timestamp: '2026-01-01T00:00:05.000Z',
        compactMetadata: {
          trigger: 'auto',
          preTokens: 100,
          preservedSegment: {
            headUuid: U_KEEP,
            anchorUuid: U_SUMMARY,
            tailUuid: A_KEEP,
          },
        },
      }),
    )
    put(
      mkMsg({
        uuid: U_SUMMARY,
        parentUuid: B1,
        type: 'user',
        isCompactSummary: true,
        timestamp: '2026-01-01T00:00:06.000Z',
        message: { role: 'user', content: [{ type: 'text', text: 'summary' }] },
      }),
    )
    put(
      mkMsg({
        uuid: U_NEXT,
        parentUuid: U_SUMMARY,
        type: 'user',
        timestamp: '2026-01-01T00:00:07.000Z',
        message: { role: 'user', content: [{ type: 'text', text: 'next' }] },
      }),
    )

    applyPreservedSegmentRelinks(map)
    const boundary = map.get(B1) as TranscriptMessage & { logicalParentUuid?: string | null }
    expect(boundary.logicalParentUuid).toBeNull()

    const chain = buildConversationChain(map, map.get(U_NEXT)!).map((m) => m.uuid)
    expect(chain).toEqual([B1, U_SUMMARY, U_KEEP, A_KEEP, U_NEXT])
    expect(chain).not.toContain(U_DEAD)
    expect(chain).not.toContain(A_DEAD)
  })

  test('经由 historicalParents 跨越旧后缀保留边界回到独立用户根时，不拉入早先废弃分支', () => {
    const U_DEAD = '00000000-0000-4000-8000-00000000c001'
    const DEAD_BOUNDARY = '00000000-0000-4000-8000-00000000c002'
    const U_ROOT = '00000000-0000-4000-8000-00000000c003'
    const U_COLD = '00000000-0000-4000-8000-00000000c004'
    const U_KEEP = '00000000-0000-4000-8000-00000000c005'
    const B_OLD = '00000000-0000-4000-8000-00000000c006'
    const U_SUM = '00000000-0000-4000-8000-00000000c007'
    const U_AFTER = '00000000-0000-4000-8000-00000000c008'

    const map = new Map<string, TranscriptMessage>()
    const put = (msg: TranscriptMessage) => map.set(msg.uuid, msg)

    put(
      mkMsg({
        uuid: U_DEAD,
        parentUuid: null,
        type: 'user',
        timestamp: '2026-01-01T00:00:01.000Z',
        message: { role: 'user', content: [{ type: 'text', text: 'dead' }] },
      }),
    )
    put(
      mkMsg({
        uuid: DEAD_BOUNDARY,
        parentUuid: null,
        logicalParentUuid: U_DEAD,
        type: 'system',
        subtype: 'compact_boundary',
        content: 'Conversation compacted',
        level: 'info',
        timestamp: '2026-01-01T00:00:01.500Z',
        compactMetadata: { trigger: 'manual', preTokens: 100 },
      }),
    )
    put(
      mkMsg({
        uuid: U_ROOT,
        parentUuid: null,
        type: 'user',
        timestamp: '2026-01-01T00:00:02.000Z',
        message: { role: 'user', content: [{ type: 'text', text: 'root' }] },
      }),
    )
    put(
      mkMsg({
        uuid: U_COLD,
        parentUuid: U_ROOT,
        type: 'user',
        timestamp: '2026-01-01T00:00:03.000Z',
        message: { role: 'user', content: [{ type: 'text', text: 'cold' }] },
      }),
    )
    put(
      mkMsg({
        uuid: U_KEEP,
        parentUuid: U_COLD,
        type: 'user',
        timestamp: '2026-01-01T00:00:04.000Z',
        message: { role: 'user', content: [{ type: 'text', text: 'keep' }] },
      }),
    )
    // 模拟已被二次压缩、或磁盘上保留了旧 suffix：B_OLD.logicalParentUuid 指向 U_KEEP（已进入当前链），
    // 需要沿 historicalParents 回到 U_COLD -> U_ROOT。
    put(
      mkMsg({
        uuid: B_OLD,
        parentUuid: null,
        logicalParentUuid: U_KEEP,
        type: 'system',
        subtype: 'compact_boundary',
        content: 'Conversation compacted',
        level: 'info',
        timestamp: '2026-01-01T00:00:05.000Z',
        compactMetadata: {
          trigger: 'auto',
          preTokens: 100,
          preservedSegment: {
            headUuid: U_KEEP,
            anchorUuid: U_SUM,
            tailUuid: U_KEEP,
          },
        },
      }),
    )
    put(
      mkMsg({
        uuid: U_SUM,
        parentUuid: B_OLD,
        type: 'user',
        isCompactSummary: true,
        timestamp: '2026-01-01T00:00:06.000Z',
        message: { role: 'user', content: [{ type: 'text', text: 'old summary' }] },
      }),
    )
    // 末尾再有一条无 seg 的普通压缩边界，使 B_OLD 成为 historicalSuffix
    const B_NEW = '00000000-0000-4000-8000-00000000c009'
    put(
      mkMsg({
        uuid: U_AFTER,
        parentUuid: U_SUM,
        type: 'user',
        timestamp: '2026-01-01T00:00:07.000Z',
        message: { role: 'user', content: [{ type: 'text', text: 'after old sum' }] },
      }),
    )
    // 通过一个主链旁路构造：让叶子直接挂在 U_SUM 下并由 B_NEW 的主链父指针经过 U_SUM（不经过 U_KEEP），
    // 或把 U_AFTER 作为 B_NEW 的前置，这里让 B_NEW 为普通 boundary 挂于 U_AFTER 之后但从 U_AFTER 构建链
    put(
      mkMsg({
        uuid: B_NEW,
        parentUuid: null,
        logicalParentUuid: U_DEAD,
        type: 'system',
        subtype: 'compact_boundary',
        content: 'Conversation compacted',
        level: 'info',
        timestamp: '2026-01-01T00:00:08.000Z',
        compactMetadata: { trigger: 'manual', preTokens: 100 },
      }),
    )

    applyPreservedSegmentRelinks(map)
    const chain = buildConversationChain(map, map.get(U_AFTER)!).map((m) => m.uuid)
    expect(chain).toEqual([U_ROOT, U_COLD, B_OLD, U_SUM, U_KEEP, U_AFTER])
    expect(chain).not.toContain(U_DEAD)
    expect(chain).not.toContain(DEAD_BOUNDARY)
  })

  test('主链之后出现 sidechain compact_boundary 时，不破坏主链 live relink 与主链末尾 usage', () => {
    const U1 = '00000000-0000-4000-8000-00000000d001'
    const U_KEEP = '00000000-0000-4000-8000-00000000d002'
    const B_MAIN = '00000000-0000-4000-8000-00000000d003'
    const U_SUM = '00000000-0000-4000-8000-00000000d004'
    const A_HOT = '00000000-0000-4000-8000-00000000d005'
    const B_SIDE = '00000000-0000-4000-8000-00000000d006'

    const map = new Map<string, TranscriptMessage>()
    const put = (msg: TranscriptMessage) => map.set(msg.uuid, msg)

    put(
      mkMsg({
        uuid: U1,
        parentUuid: null,
        type: 'user',
        timestamp: '2026-01-01T00:00:01.000Z',
        message: { role: 'user', content: [{ type: 'text', text: 'u1' }] },
      }),
    )
    put(
      mkMsg({
        uuid: U_KEEP,
        parentUuid: U1,
        type: 'user',
        timestamp: '2026-01-01T00:00:02.000Z',
        message: { role: 'user', content: [{ type: 'text', text: 'keep' }] },
      }),
    )
    put(
      mkMsg({
        uuid: B_MAIN,
        parentUuid: null,
        logicalParentUuid: U_KEEP,
        type: 'system',
        subtype: 'compact_boundary',
        content: 'Conversation compacted',
        level: 'info',
        timestamp: '2026-01-01T00:00:03.000Z',
        compactMetadata: {
          trigger: 'auto',
          preTokens: 100,
          preservedSegment: {
            headUuid: U_KEEP,
            anchorUuid: U_SUM,
            tailUuid: U_KEEP,
          },
        },
      }),
    )
    put(
      mkMsg({
        uuid: U_SUM,
        parentUuid: B_MAIN,
        type: 'user',
        isCompactSummary: true,
        timestamp: '2026-01-01T00:00:04.000Z',
        message: { role: 'user', content: [{ type: 'text', text: 'summary' }] },
      }),
    )
    put(
      mkMsg({
        uuid: A_HOT,
        parentUuid: U_SUM,
        type: 'assistant',
        timestamp: '2026-01-01T00:00:05.000Z',
        message: {
          role: 'assistant',
          content: [{ type: 'text', text: 'hot reply' }],
          id: 'm-hot',
          model: 't',
          usage: {
            inputTokens: 123,
            outputTokens: 45,
            cacheCreationInputTokens: 0,
            cacheReadInputTokens: 0,
          },
        },
      }),
    )
    put(
      mkMsg({
        uuid: B_SIDE,
        parentUuid: null,
        logicalParentUuid: null,
        isSidechain: true,
        type: 'system',
        subtype: 'compact_boundary',
        content: 'Conversation compacted',
        level: 'info',
        timestamp: '2026-01-01T00:00:06.000Z',
        compactMetadata: { trigger: 'auto', preTokens: 50 },
      }),
    )

    applyPreservedSegmentRelinks(map)
    const hotAssistant = map.get(A_HOT) as Extract<TranscriptMessage, { type: 'assistant' }>
    expect(hotAssistant.message.usage?.inputTokens).toBe(123)

    const chain = buildConversationChain(map, map.get(A_HOT)!).map((m) => m.uuid)
    expect(chain).toEqual([U1, B_MAIN, U_SUM, U_KEEP, A_HOT])
  })
})
