import { open, readFile, stat } from 'node:fs/promises'
import { parseJSONL } from '../../utils/json.js'

const MAX_JSONL_READ_BYTES = 100 * 1024 * 1024

/**
 * 读取并解析 JSONL 文件，最多读取末尾 100 MB。
 * 文件超过 100 MB 时只读取尾部，并跳过开头不完整的第一行。
 *
 * 当前支持的最长 context window 约为 200 万 token，远小于 100 MB JSONL，
 * 因此这一限制足够宽裕。
 */
export async function readJSONLFile<T>(filePath: string): Promise<T[]> {
  const { size } = await stat(filePath)
  if (size <= MAX_JSONL_READ_BYTES) {
    return parseJSONL<T>(await readFile(filePath))
  }
  await using fd = await open(filePath, 'r')
  const buf = Buffer.allocUnsafe(MAX_JSONL_READ_BYTES)
  let totalRead = 0
  const fileOffset = size - MAX_JSONL_READ_BYTES
  while (totalRead < MAX_JSONL_READ_BYTES) {
    const { bytesRead } = await fd.read(
      buf,
      totalRead,
      MAX_JSONL_READ_BYTES - totalRead,
      fileOffset + totalRead,
    )
    if (bytesRead === 0) {
      break
    }
    totalRead += bytesRead
  }
  // 跳过开头不完整的第一行
  const newlineIndex = buf.indexOf(0x0a)
  if (newlineIndex !== -1 && newlineIndex < totalRead - 1) {
    return parseJSONL<T>(buf.subarray(newlineIndex + 1, totalRead))
  }
  return parseJSONL<T>(buf.subarray(0, totalRead))
}
