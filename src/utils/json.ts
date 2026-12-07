const UTF8_BOM = '\uFEFF'

export function stripBOM(content: string): string {
  return content.startsWith(UTF8_BOM) ? content.slice(1) : content
}

/**
 * Bun.JSONL.parseChunk 可用时返回该函数，否则返回 false。
 * 同时支持字符串和 Buffer，尽量减少内存使用和复制；内部也会处理 BOM。
 */
type BunJSONLParseChunk = (
  data: string | Buffer,
  offset?: number,
) => { values: unknown[]; error: null | Error; read: number; done: boolean }

const bunJSONLParse: BunJSONLParseChunk | false = (() => {
  if (typeof Bun === 'undefined') {
    return false
  }
  const b = Bun as Record<string, unknown>
  const jsonl = b.JSONL as Record<string, unknown> | undefined
  if (!jsonl?.parseChunk) {
    return false
  }
  return jsonl.parseChunk as BunJSONLParseChunk
})()

function parseJSONLBun<T>(data: string | Buffer): T[] {
  const parse = bunJSONLParse as BunJSONLParseChunk
  const len = data.length
  const result = parse(data)
  if (!result.error || result.done || result.read >= len) {
    return result.values as T[]
  }
  // 流中途出错时保留已经解析的结果，并继续处理
  let values = result.values as T[]
  let offset = result.read
  while (offset < len) {
    const newlineIndex =
      typeof data === 'string' ? data.indexOf('\n', offset) : data.indexOf(0x0a, offset)
    if (newlineIndex === -1) {
      break
    }
    offset = newlineIndex + 1
    const next = parse(data, offset)
    if (next.values.length > 0) {
      values = values.concat(next.values as T[])
    }
    if (!next.error || next.done || next.read >= len) {
      break
    }
    offset = next.read
  }
  return values
}

function parseJSONLBuffer<T>(buf: Buffer): T[] {
  const bufLen = buf.length
  let start = 0

  // 移除 UTF-8 BOM（EF BB BF）
  if (buf[0] === 0xef && buf[1] === 0xbb && buf[2] === 0xbf) {
    start = 3
  }

  const results: T[] = []
  while (start < bufLen) {
    let end = buf.indexOf(0x0a, start)
    if (end === -1) {
      end = bufLen
    }

    const line = buf.toString('utf8', start, end).trim()
    start = end + 1
    if (!line) {
      continue
    }
    try {
      results.push(JSON.parse(line) as T)
    } catch {
      // 跳过格式错误的行
    }
  }
  return results
}

function parseJSONLString<T>(data: string): T[] {
  const stripped = stripBOM(data)
  const len = stripped.length
  let start = 0

  const results: T[] = []
  while (start < len) {
    let end = stripped.indexOf('\n', start)
    if (end === -1) {
      end = len
    }

    const line = stripped.substring(start, end).trim()
    start = end + 1
    if (!line) {
      continue
    }
    try {
      results.push(JSON.parse(line) as T)
    } catch {
      // 跳过格式错误的行
    }
  }
  return results
}

/**
 * 从字符串或 Buffer 解析 JSONL 数据，并跳过格式错误的行。
 * Bun.JSONL.parseChunk 可用时使用它提升性能，否则回退到基于 indexOf 的扫描。
 */
export function parseJSONL<T>(data: string | Buffer): T[] {
  if (bunJSONLParse) {
    return parseJSONLBun<T>(data)
  }
  if (typeof data === 'string') {
    return parseJSONLString<T>(data)
  }
  return parseJSONLBuffer<T>(data)
}
