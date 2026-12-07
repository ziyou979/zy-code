import { describe, expect, test } from 'bun:test'
import chalk from 'chalk'
import { Writable } from 'node:stream'
import React from 'react'
import Box from '../../src/ink/components/Box.js'
import Text from '../../src/ink/components/Text.js'
import { appendChildNode, createNode } from '../../src/ink/dom.js'
import type { Frame } from '../../src/ink/frame.js'
import { clearHoveredNodes, dispatchHover, hitTest } from '../../src/ink/hitTest.js'
import Ink from '../../src/ink/ink.js'
import { nodeCache } from '../../src/ink/nodeCache.js'
import { cellAt } from '../../src/ink/screen.js'

describe('hit-test', () => {
  test('应命中逃出父布局框的 absolute 子节点', () => {
    const root = createNode('ink-root')
    const bottomSlot = createNode('ink-box')
    const overlay = createNode('ink-box')

    overlay.style = { position: 'absolute' }
    appendChildNode(root, bottomSlot)
    appendChildNode(bottomSlot, overlay)

    nodeCache.set(root, { x: 0, y: 0, width: 80, height: 24 })
    nodeCache.set(bottomSlot, { x: 0, y: 20, width: 80, height: 4 })
    nodeCache.set(overlay, { x: 0, y: 15, width: 80, height: 5 })

    expect(hitTest(root, 10, 16)).toBe(overlay)
  })

  test('悬停应分发到逃出父布局框的 absolute 子节点', () => {
    const root = createNode('ink-root')
    const bottomSlot = createNode('ink-box')
    const overlay = createNode('ink-box')
    let entered = 0

    overlay.style = { position: 'absolute' }
    overlay._eventHandlers = {
      onMouseEnter: () => {
        entered++
      },
    }
    appendChildNode(root, bottomSlot)
    appendChildNode(bottomSlot, overlay)

    nodeCache.set(root, { x: 0, y: 0, width: 80, height: 24 })
    nodeCache.set(bottomSlot, { x: 0, y: 20, width: 80, height: 4 })
    nodeCache.set(overlay, { x: 0, y: 15, width: 80, height: 5 })

    dispatchHover(root, 10, 16, new Set())

    expect(entered).toBe(1)
  })

  test('真实指针移动先完成进入转换，再派发 mousemove', () => {
    const root = createNode('ink-root')
    const item = createNode('ink-box')
    const events: string[] = []

    item._eventHandlers = {
      onMouseMove: () => events.push('move'),
      onMouseEnter: () => events.push('enter'),
    }
    appendChildNode(root, item)
    nodeCache.set(root, { x: 0, y: 0, width: 80, height: 24 })
    nodeCache.set(item, { x: 0, y: 4, width: 30, height: 1 })

    dispatchHover(root, 5, 4, new Set())

    expect(events).toEqual(['enter', 'move'])
  })

  test('重绘替换 hover 路径时，旧节点 leave 不覆盖新节点 move', () => {
    const root = createNode('ink-root')
    const staleParent = createNode('ink-box')
    const currentParent = createNode('ink-box')
    const currentItem = createNode('ink-box')
    let hoveredId: string | null = 'old-item'

    staleParent._eventHandlers = {
      onMouseLeave: () => {
        hoveredId = null
      },
    }
    currentParent._eventHandlers = { onMouseLeave: () => {} }
    currentItem._eventHandlers = {
      onMouseMove: () => {
        hoveredId = 'current-item'
      },
    }
    // 模拟 reconciler 已将新路径挂入 root，但旧节点仍暂时保留 parentNode。
    staleParent.parentNode = root
    appendChildNode(root, currentParent)
    appendChildNode(currentParent, currentItem)
    nodeCache.set(root, { x: 0, y: 0, width: 80, height: 24 })
    nodeCache.set(currentParent, { x: 0, y: 3, width: 40, height: 3 })
    nodeCache.set(currentItem, { x: 0, y: 4, width: 40, height: 1 })

    dispatchHover(root, 5, 4, new Set([staleParent]))

    expect(hoveredId).toBe('current-item')
  })

  test('clearHoveredNodes 应触发残留节点 onMouseLeave 并清空集合', () => {
    const root = createNode('ink-root')
    const item = createNode('ink-box')
    let left = 0
    item._eventHandlers = {
      onMouseLeave: () => {
        left++
      },
    }
    appendChildNode(root, item)
    const hovered = new Set([item])

    clearHoveredNodes(hovered)

    expect(left).toBe(1)
    expect(hovered.size).toBe(0)
  })

  test('Box 移除 backgroundColor 后，未脏子 Text 不应从 prevScreen 复用旧背景色', () => {
    const stream = new Writable({
      write(_chunk, _encoding, callback) {
        callback()
      },
    }) as unknown as NodeJS.WriteStream
    stream.columns = 40
    stream.rows = 6
    stream.isTTY = true

    const ink = new Ink({
      stdout: stream,
      stderr: stream,
      stdin: process.stdin,
      exitOnCtrlC: false,
      patchConsole: false,
    })

    const frames: Frame[] = []
    ink.frameSink = (frame) => {
      frames.push(frame)
      return true
    }

    const prevChalkLevel = chalk.level
    chalk.level = 3
    try {
      function Pill({ hovered }: { hovered: boolean }) {
        return React.createElement(
          Box,
          { backgroundColor: hovered ? '#444444' : undefined },
          React.createElement(Text, null, 'pill'),
        )
      }

      ink.render(React.createElement(Pill, { hovered: false }))
      const baselineStyleId = cellAt(frames[0]!.screen, 0, 0)?.styleId

      ink.render(React.createElement(Pill, { hovered: true }))
      const hoveredStyleId = cellAt(frames[1]!.screen, 0, 0)?.styleId
      expect(hoveredStyleId).not.toBe(baselineStyleId)

      ink.render(React.createElement(Pill, { hovered: false }))
      const clearedStyleId = cellAt(frames[2]!.screen, 0, 0)?.styleId
      expect(clearedStyleId).toBe(baselineStyleId)
    } finally {
      chalk.level = prevChalkLevel
      ink.unmount()
    }
  })
})
