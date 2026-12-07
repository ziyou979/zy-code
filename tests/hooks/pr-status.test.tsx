import { afterEach, beforeEach, describe, expect, jest, mock, test } from 'bun:test'
import { Writable } from 'node:stream'
import React, { act } from 'react'
import { usePrStatus } from '../../src/hooks/usePrStatus.js'
import Ink from '../../src/ink/ink.js'
import { spyOnModuleExports } from '../_helpers/spyOnModuleExports.js'

const fetchPrStatus = mock(async () => null)

;(
  globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT?: boolean }
).IS_REACT_ACT_ENVIRONMENT = true

function makeStdout(): NodeJS.WriteStream {
  const stream = new Writable({
    write(_chunk, _encoding, callback) {
      callback()
    },
  }) as unknown as NodeJS.WriteStream
  stream.columns = 80
  stream.rows = 24
  stream.isTTY = true
  return stream
}

describe('usePrStatus', () => {
  beforeEach(async () => {
    spyOnModuleExports(await import('../../src/bootstrap/runtime/runtimeContext.js'), {
      getLastInteractionTime: () => 1,
    })
    spyOnModuleExports(await import('../../src/services/github/ghPrStatus.js'), {
      fetchPrStatus,
    })
  })

  afterEach(() => {
    jest.useRealTimers()
    mock.restore()
  })

  test('空闲停止后 isLoading 变化会恢复轮询', async () => {
    jest.useFakeTimers()
    jest.setSystemTime(new Date('2026-01-01T00:00:00Z'))
    fetchPrStatus.mockClear()

    function Probe({ isLoading }: { isLoading: boolean }): React.ReactNode {
      usePrStatus(isLoading)
      return null
    }

    const stdout = makeStdout()
    const ink = new Ink({
      stdout,
      stderr: stdout,
      stdin: process.stdin,
      exitOnCtrlC: false,
      patchConsole: false,
    })
    try {
      // 同步提交 effect，再让轮询的 Promise 延续一次，避免 React 的异步 act
      // 等待已被虚拟时钟接管的任务队列。
      act(() => ink.render(<Probe isLoading={false} />))
      await Promise.resolve()
      expect(fetchPrStatus).toHaveBeenCalledTimes(1)

      jest.setSystemTime(new Date('2026-01-01T01:00:00Z'))
      act(() => jest.advanceTimersByTime(120_000))
      await Promise.resolve()
      expect(fetchPrStatus).toHaveBeenCalledTimes(1)

      act(() => ink.render(<Probe isLoading={true} />))
      await Promise.resolve()
      expect(fetchPrStatus).toHaveBeenCalledTimes(2)
    } finally {
      act(() => ink.unmount())
    }
  })
})
