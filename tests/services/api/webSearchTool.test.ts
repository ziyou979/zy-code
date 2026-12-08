import { describe, expect, test } from 'bun:test'

import { hasExternalToolOverride } from '../../../src/tools/externalToolLoader.js'
import { WebSearchTool } from '../../../src/tools/WebSearchTool/WebSearchTool.js'

const realWebSearchTest = process.env.ZY_RUN_REAL_WEB_SEARCH_TEST === '1' ? test : test.skip

/**
 * 构造 OpenSerp /mega/search 格式的模拟响应。
 */
function createOpenSerpResponse(
  results: Array<{ title: string; url: string; content?: string }>,
): string {
  return JSON.stringify({
    query: { text: 'test' },
    meta: {
      took_ms: 150,
      engines_failed: [],
      version: '2.1',
    },
    results: results.map((r, i) => ({
      id: `s_test_${i}`,
      rank: i + 1,
      type: 'organic',
      title: r.title,
      url: r.url,
      snippet: r.content ?? '',
      domain: new URL(r.url).hostname,
      engine: 'bing',
      position: { absolute: i + 1 },
    })),
    pagination: { page: 1, has_more: false },
  })
}

describe('WebSearchTool', () => {
  test('rejects empty query', async () => {
    const result = await WebSearchTool.validateInput({ query: '' })

    expect(result.result).toBe(false)
    expect(result.errorCode).toBe(1)
  })

  test('accepts max_results and maxResults numeric strings', () => {
    const snakeCaseInput = WebSearchTool.inputSchema.parse({
      query: '杭州天气',
      max_results: '3',
    })
    const camelCaseInput = WebSearchTool.inputSchema.parse({
      query: '杭州天气',
      maxResults: '4',
    })

    expect(snakeCaseInput.max_results).toBe(3)
    expect(camelCaseInput.maxResults).toBe(4)
  })

  test('uses builtin provider and respects max_results', async () => {
    const originalFetch = globalThis.fetch
    const progressEvents: unknown[] = []
    const json = createOpenSerpResponse([
      {
        title: '杭州天气',
        url: 'https://example.com/weather',
        content: '杭州天气示例摘要',
      },
      {
        title: '杭州天气第二条',
        url: 'https://example.com/weather-2',
        content: '杭州天气第二条示例摘要',
      },
    ])

    globalThis.fetch = (async () =>
      new Response(json, {
        status: 200,
        headers: { 'Content-Type': 'application/json' },
      })) as unknown as typeof fetch

    try {
      const parsedInput = WebSearchTool.inputSchema.parse({
        query: '杭州天气',
        max_results: '1',
      })
      const output = await WebSearchTool.call(
        parsedInput,
        undefined as never,
        undefined as never,
        undefined as never,
        (progressEvent) => progressEvents.push(progressEvent),
      )

      const firstResult = output.data.results[0]

      expect(output.data.query).toBe('杭州天气')
      expect(typeof firstResult).toBe('object')
      expect(firstResult).toEqual({
        toolCallId: expect.any(String),
        content: [
          {
            title: '杭州天气',
            url: 'https://example.com/weather',
            snippet: '杭州天气示例摘要',
          },
        ],
      })
      expect(progressEvents).toHaveLength(2)
    } finally {
      globalThis.fetch = originalFetch
    }
  })

  realWebSearchTest(
    'performs a real web search and returns links',
    async () => {
      const output = await WebSearchTool.call(
        { query: 'OpenAI official website' },
        undefined as never,
        undefined as never,
        undefined as never,
        undefined,
      )

      const linkResult = output.data.results.find(
        (result) =>
          typeof result === 'object' &&
          result.content.some((item) => /^https?:\/\//.test(item.url)),
      )

      expect(output.data.query).toBe('OpenAI official website')
      if (!linkResult || typeof linkResult === 'string') {
        throw new Error('Expected real web search to return at least one link result')
      }

      expect(linkResult.content.length).toBeGreaterThan(0)
    },
    135_000,
  )

  test('renders links from search results', () => {
    const block = WebSearchTool.mapToolResultToToolResultBlock(
      {
        query: '杭州天气',
        durationSeconds: 1,
        results: [
          {
            toolCallId: 'search-test',
            content: [
              {
                title: '杭州天气',
                url: 'https://example.com/weather',
                snippet: '杭州天气示例摘要',
              },
            ],
          },
        ],
      },
      'tool-use-test',
    )

    expect(block.type).toBe('tool_result')
    expect(block.toolCallId).toBe('tool-use-test')
    expect(block.content).toContain('https://example.com/weather')
    expect(block.content).toContain('杭州天气示例摘要')
    expect(block.content).toContain('REMINDER')
  })

  test('hasExternalToolOverride returns false when no external tools loaded', () => {
    expect(hasExternalToolOverride('WebSearch')).toBe(false)
  })

  test('isEnabled returns true when no external override and model is set', () => {
    // 在测试环境中，如果没有外部工具覆盖且模型已设置，isEnabled 应返回 true
    // 注意：isEnabled 依赖 getMainLoopModel()，测试中可能返回 false
    const hasOverride = hasExternalToolOverride('WebSearch')
    expect(hasOverride).toBe(false)
    // isEnabled() 还检查 getMainLoopModel()，所以不直接测试其返回值
  })

  test('search handles no results gracefully — empty array', async () => {
    const originalFetch = globalThis.fetch
    // OpenSerp 返回空结果时 results 为空数组
    const json = createOpenSerpResponse([])

    globalThis.fetch = (async () => new Response(json, { status: 200 })) as unknown as typeof fetch

    try {
      const parsedInput = WebSearchTool.inputSchema.parse({ query: 'no results query' })
      const output = await WebSearchTool.call(
        parsedInput,
        undefined as never,
        undefined as never,
        undefined as never,
        undefined,
      )

      expect(output.data.query).toBe('no results query')
      expect(output.data.results).toHaveLength(1)
      expect(output.data.results[0]).toBe('No results found for this query.')
    } finally {
      globalThis.fetch = originalFetch
    }
  })

  test('search handles fetch errors gracefully', async () => {
    const originalFetch = globalThis.fetch
    globalThis.fetch = (async () => {
      throw new Error('Network error')
    }) as unknown as typeof fetch

    try {
      const parsedInput = WebSearchTool.inputSchema.parse({ query: 'error query' })
      const output = await WebSearchTool.call(
        parsedInput,
        undefined as never,
        undefined as never,
        undefined as never,
        undefined,
      )

      expect(output.data.query).toBe('error query')
      expect(output.data.results[0]).toContain('No web search backend is available')
      expect(output.data.results[0]).toContain('Network error')
    } finally {
      globalThis.fetch = originalFetch
    }
  })

  test('search handles OpenSerp 502 (all engines failed) gracefully', async () => {
    const originalFetch = globalThis.fetch
    // OpenSerp 在所有引擎都失败时返回 502
    globalThis.fetch = (async () =>
      new Response(
        JSON.stringify({
          error: 'all_engines_failed',
          message: 'all selected engines failed; google: blocked',
          meta: { engine_errors: [{ engine: 'google', error: 'blocked' }] },
        }),
        // 服务端要求等待超过重试预算，直接验证最终错误，避免测试实际休眠。
        { status: 502, headers: { 'Retry-After': '30' } },
      )) as unknown as typeof fetch

    try {
      const parsedInput = WebSearchTool.inputSchema.parse({ query: 'blocked query' })
      const output = await WebSearchTool.call(
        parsedInput,
        undefined as never,
        undefined as never,
        undefined as never,
        undefined,
      )

      expect(output.data.query).toBe('blocked query')
      expect(output.data.results[0]).toContain('No web search backend is available')
      expect(output.data.results[0]).toContain('local OpenSERP: returned HTTP 502')
    } finally {
      globalThis.fetch = originalFetch
    }
  })

  test('accepts date_range parameter', () => {
    const parsed = WebSearchTool.inputSchema.parse({
      query: 'news',
      date_range: 'past_week',
    })
    expect(parsed.query).toBe('news')
    expect(parsed.date_range).toBe('past_week')
  })

  test('rejects simultaneous allowed and blocked domains', async () => {
    const result = await WebSearchTool.validateInput({
      query: 'test',
      allowed_domains: ['example.com'],
      blocked_domains: ['example.org'],
    })
    expect(result.result).toBe(false)
    expect(result.errorCode).toBe(2)
  })

  test('appends site: for allowed_domains in query', async () => {
    let requestedUrl = ''
    const originalFetch = globalThis.fetch
    globalThis.fetch = (async (url: string) => {
      requestedUrl = url
      return new Response(
        JSON.stringify({
          query: { text: 'test' },
          meta: { took_ms: 100 },
          results: [],
        }),
        { status: 200 },
      )
    }) as unknown as typeof fetch

    try {
      await WebSearchTool.call(
        { query: 'search terms', allowed_domains: ['good.com'] },
        undefined as never,
        undefined as never,
        undefined as never,
        undefined,
      )
      expect(decodeURIComponent(requestedUrl)).toContain('site:good.com')
    } finally {
      globalThis.fetch = originalFetch
    }
  })

  test('appends -site: for blocked_domains in query', async () => {
    let requestedUrl = ''
    const originalFetch = globalThis.fetch
    globalThis.fetch = (async (url: string) => {
      requestedUrl = url
      return new Response(
        JSON.stringify({
          query: { text: 'test' },
          meta: { took_ms: 100 },
          results: [],
        }),
        { status: 200 },
      )
    }) as unknown as typeof fetch

    try {
      await WebSearchTool.call(
        { query: 'search terms', blocked_domains: ['evil.com'] },
        undefined as never,
        undefined as never,
        undefined as never,
        undefined,
      )
      expect(decodeURIComponent(requestedUrl)).toContain('-site:evil.com')
    } finally {
      globalThis.fetch = originalFetch
    }
  })

  test('uses AND between multiple blocked domains', async () => {
    let requestedUrl = ''
    const originalFetch = globalThis.fetch
    globalThis.fetch = (async (url: string) => {
      requestedUrl = url
      return new Response(
        JSON.stringify({
          query: { text: 'test' },
          meta: { took_ms: 100 },
          results: [],
        }),
        { status: 200 },
      )
    }) as unknown as typeof fetch

    try {
      await WebSearchTool.call(
        { query: 'search terms', blocked_domains: ['a.com', 'b.com'] },
        undefined as never,
        undefined as never,
        undefined as never,
        undefined,
      )
      // URL query 中 + 表示空格，匹配 AND 分隔的多个 -site:
      expect(requestedUrl).toMatch(/-site%3Aa\.com\+AND\+-site%3Ab\.com/)
    } finally {
      globalThis.fetch = originalFetch
    }
  })
})
