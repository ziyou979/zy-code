import { expect, test } from 'bun:test'
import { readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { normalizeStreamJson, runHeadlessStreamJson } from '../_helpers/headlessRunner.js'

const model = 'claude-sonnet-4-6'
const prompt = 'Reply with exactly: hello'

test('本地流式响应与 headless 输出契约一致', async () => {
  const frames = [
    {
      type: 'message_start',
      message: {
        id: 'msg_fixture',
        type: 'message',
        role: 'assistant',
        model,
        content: [],
        stop_reason: null,
        stop_sequence: null,
        usage: { input_tokens: 10, output_tokens: 0 },
      },
    },
    { type: 'content_block_start', index: 0, content_block: { type: 'text', text: '' } },
    { type: 'content_block_delta', index: 0, delta: { type: 'text_delta', text: 'hello' } },
    { type: 'content_block_stop', index: 0 },
    {
      type: 'message_delta',
      delta: { stop_reason: 'end_turn', stop_sequence: null },
      usage: { output_tokens: 4 },
    },
    { type: 'message_stop' },
  ]

  const requests: unknown[] = []
  const server = Bun.serve({
    hostname: '127.0.0.1',
    port: 0,
    async fetch(request) {
      if (request.method !== 'POST' || new URL(request.url).pathname !== '/v1/messages') {
        return new Response(null, { status: 404 })
      }
      requests.push(await request.json())
      const events = frames.map(
        (frame) => `event: ${frame.type}\ndata: ${JSON.stringify(frame)}\n\n`,
      )
      return new Response(events.join(''), { headers: { 'content-type': 'text/event-stream' } })
    },
  })

  try {
    let debugLog = ''
    const raw = await runHeadlessStreamJson({
      prompt,
      model,
      fixtureUrl: server.url.origin,
      onDebugLog: (log) => {
        debugLog = log
      },
      auth: {
        anthropic: {
          provider: 'anthropic',
          baseUrl: server.url.origin,
          apiFormat: 'anthropic',
          apiKey: 'local-fixture-only',
        },
      },
    })
    expect(requests).toHaveLength(1)
    expect(requests[0]).toMatchObject({ model, stream: true })
    expect(JSON.stringify(requests[0])).toContain(prompt)
    const routeEvents = debugLog
      .trim()
      .split('\n')
      .map((line) => JSON.parse(line))
      .filter((entry) => entry.cat === 'model-route')
      .map((entry) => entry.data)
    expect(routeEvents).toEqual([
      expect.objectContaining({ event: 'attempt_started', model, attempt: 1 }),
      expect.objectContaining({
        event: 'route_resolved',
        attempt: 1,
        route: expect.objectContaining({ model, provider: 'anthropic' }),
      }),
      expect.objectContaining({ event: 'attempt_finished', attempt: 1, outcome: 'completed' }),
    ])
    expect(
      raw
        .trim()
        .split('\n')
        .map((line) => JSON.parse(line))
        .at(-1),
    ).toMatchObject({
      type: 'result',
      subtype: 'success',
      isError: false,
      result: 'hello',
    })

    const goldenPath = join(import.meta.dir, 'golden/plain-text.golden.txt')
    const actual = normalizeStreamJson(raw)
    if (process.env.UPDATE_GOLDEN === '1') {
      writeFileSync(goldenPath, actual, 'utf8')
    }
    expect(actual).toBe(readFileSync(goldenPath, 'utf8').replaceAll('\r\n', '\n'))

    const agentModel = 'claude-opus-4-6'
    const sdkOutput = await runHeadlessStreamJson({
      prompt,
      fixtureUrl: server.url.origin,
      settings: JSON.stringify({ models: { standard: { model, provider: 'anthropic' } } }),
      auth: {
        anthropic: {
          provider: 'anthropic',
          baseUrl: server.url.origin,
          apiFormat: 'anthropic',
          apiKey: 'local-fixture-only',
        },
      },
      streamInput: {
        agent: 'fixture-agent',
        events: [
          {
            type: 'control_request',
            request_id: 'fixture-init',
            request: {
              subtype: 'initialize',
              agents: {
                'fixture-agent': {
                  description: 'Fixture agent',
                  prompt: 'Reply concisely.',
                  model: agentModel,
                },
              },
            },
          },
          { type: 'user', message: { role: 'user', content: prompt }, parent_tool_use_id: null },
        ],
      },
    })
    expect(requests[1]).toMatchObject({ model: agentModel, stream: true })
    expect(JSON.parse(sdkOutput.trim().split('\n').at(-1)!)).toMatchObject({
      type: 'result',
      subtype: 'success',
    })
  } finally {
    server.stop(true)
  }
}, 60_000)

// 使用单独准备的模型设置和连接凭证执行真实请求。
const liveSettings = process.env.ZY_SMOKE_SETTINGS
const liveAuth = process.env.ZY_SMOKE_AUTH
test.skipIf(!liveSettings && !liveAuth)(
  '真实模型返回 headless 成功结果',
  async () => {
    if (!liveSettings || !liveAuth) {
      throw new Error('真实模型测试需要同时设置 ZY_SMOKE_SETTINGS 和 ZY_SMOKE_AUTH')
    }
    const raw = await runHeadlessStreamJson({
      prompt,
      settings: liveSettings,
      auth: JSON.parse(readFileSync(liveAuth, 'utf8')),
    })
    const events = raw
      .trim()
      .split('\n')
      .map((line) => JSON.parse(line))
    expect(events.some((event) => event.type === 'system' && event.subtype === 'init')).toBe(true)
    expect(events.some((event) => event.type === 'assistant')).toBe(true)
    const result = events.at(-1)
    expect(
      result?.type === 'result' && result.subtype === 'success' && result.isError === false,
    ).toBe(true)
    expect(typeof result.result === 'string' && result.result.trim().length > 0).toBe(true)
  },
  60_000,
)
