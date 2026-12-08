import { peekForStdinData } from '../../services/shell/process.js'
/**
 * 解析无头模式（-p）下的 stdin → prompt 合并逻辑。stream-json 输入直接转发，
 * text 输入会等待至多 3 秒拉取 stdin 内容并与 prompt 串联。
 */
export async function getInputPrompt(
  prompt: string,
  inputFormat: 'text' | 'stream-json',
): Promise<string | AsyncIterable<string>> {
  if (
    !process.stdin.isTTY &&
    // 输入劫持会破坏 MCP。
    !process.argv.includes('mcp')
  ) {
    if (inputFormat === 'stream-json') {
      return bufferStdinFromNow(process.stdin)
    }
    process.stdin.setEncoding('utf8')
    let data = ''
    const onData = (chunk: string) => {
      data += chunk
    }
    process.stdin.on('data', onData)
    // 如果 3 秒内没有数据到达，停止等待并发出警告。Stdin 可能是
    // 从没有写入的父进程继承的管道（子进程生成时
    // 没有明确的 stdin 处理）。3 秒覆盖了慢速生产者如 curl、
    // 大文件上的 jq、有导入开销的 python。警告使
    // 对于仍然更慢的罕见生产者，静默数据丢失可见。
    const timedOut = await peekForStdinData(process.stdin, 3000)
    process.stdin.off('data', onData)
    if (timedOut) {
      process.stderr.write(
        'Warning: no stdin data received in 3s, proceeding without it. ' +
          'If piping from a slow command, redirect stdin explicitly: < /dev/null to skip, or wait longer.\n',
      )
    }
    return [prompt, data].filter(Boolean).join('\n')
  }
  return prompt
}

/**
 * 立即开始读取 stdin 并缓存，供稍后（启动流程走完后）由 StructuredIO 迭代。
 *
 * 不能直接返回 process.stdin 留到之后再 for-await：Bun 下 stdin 是普通文件
 * （`zy -p --input-format stream-json < input.jsonl`，或 Bun.spawn 传 Blob 作 stdin）时，
 * 若没有在当前 tick 内开始消费，文件内容会在启动阶段被读完丢弃，之后迭代只拿到 EOF，
 * 进程不发请求、无输出、以 0 退出。管道 stdin 不受影响，因此这里统一先挂 data 监听。
 */
function bufferStdinFromNow(stream: NodeJS.ReadStream): AsyncIterable<string> {
  stream.setEncoding('utf8')
  const chunks: string[] = []
  let ended = false
  let failure: unknown
  let wake: (() => void) | undefined
  const notify = () => {
    const resolve = wake
    wake = undefined
    resolve?.()
  }
  stream.on('data', (chunk: string) => {
    chunks.push(chunk)
    notify()
  })
  stream.once('end', () => {
    ended = true
    notify()
  })
  stream.once('error', (error) => {
    failure = error
    ended = true
    notify()
  })
  return {
    async *[Symbol.asyncIterator]() {
      for (;;) {
        const chunk = chunks.shift()
        if (chunk !== undefined) {
          yield chunk
          continue
        }
        if (failure !== undefined) {
          throw failure
        }
        if (ended) {
          return
        }
        await new Promise<void>((resolve) => {
          wake = resolve
        })
      }
    },
  }
}
