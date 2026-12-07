import { normalize } from 'node:path'

/**
 * 检查路径是否包含向父目录跳转的目录遍历模式。
 *
 * @param path - The path to check for traversal patterns
 * @returns true if the path contains traversal (e.g., '../', '..\', or ends with '..')
 */
export function containsPathTraversal(path: string): boolean {
  return /(?:^|[\\/])\.\.(?:[\\/]|$)/.test(path)
}

/**
 * 归一化路径以用作 JSON 配置键。Windows 路径可能因来自 git、Node.js API
 * 或用户输入而使用不同分隔符（C:\path 或 C:/path）；这里统一为正斜杠，
 * 确保 JSON 序列化结果一致。
 *
 * @param path - The path to normalize
 * @returns The normalized path with consistent forward slashes
 */
export function normalizePathForConfigKey(path: string): string {
  // 先用 Node 的 normalize 解析 . 和 .. 段
  const normalized = normalize(path)
  // 再把所有反斜杠转换为正斜杠，以保持 JSON 键一致；Windows 上多数路径操作
  // 也接受正斜杠，因此这样转换是安全的
  return normalized.replace(/\\/g, '/')
}
