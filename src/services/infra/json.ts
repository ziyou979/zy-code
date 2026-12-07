import { applyEdits, modify, parse as parseJsonc } from 'jsonc-parser/lib/esm/main.js'
import { stripBOM } from '../../utils/json.js'
import { memoizeWithLRU } from '../../utils/memoize.js'
import { logError } from './log.js'
import { jsonStringify } from './slowOperations.js'

type CachedParse = { ok: true; value: unknown } | { ok: false }

// 内层解析采用 memoize，并用可辨识联合包装结果，原因如下：
// 1. memoizeWithLRU 要求 NonNullable<unknown>，但 JSON.parse 可以返回 null
//    （如 JSON.parse("null")）。
// 2. 无效 JSON 也必须缓存，否则相同错误字符串每次调用都会重新解析、重复记录日志，
//    相比原先包住整个 try/catch 的 lodash memoize 会产生行为回退。
// 缓存限制为 50 项，避免内存无限增长。此前 lodash memoize 会永久缓存每个不同的
// JSON 字符串（settings、.mcp.json、notebook、tool 结果），造成明显内存泄漏。
// shouldLogError 有意不纳入缓存键，与 lodash memoize 默认只取首个参数的 resolver 一致。
// 超过此大小便不缓存，因为 LRU 会把完整字符串作为键；一个 200KB 配置文件占满
// 50 个槽位时，会在 #keyList 中固定约 10MB。像 ~/.zy.json 这样的较大输入也会在
// 每次读取间变化（每次 CC 启动都会增加 numStartups），本来也无法命中缓存。
const PARSE_CACHE_MAX_KEY_BYTES = 8 * 1024

function parseJSONUncached(json: string, shouldLogError: boolean): CachedParse {
  try {
    return { ok: true, value: JSON.parse(stripBOM(json)) }
  } catch (e) {
    if (shouldLogError) {
      logError(e)
    }
    return { ok: false }
  }
}

const parseJSONCached = memoizeWithLRU(parseJSONUncached, (json) => json, 50)

// 重要：出于性能考虑使用 memoize，仅缓存小输入，且 LRU 最多保留 50 项。
export const safeParseJSON = Object.assign(
  function safeParseJSON(json: string | null | undefined, shouldLogError: boolean = true): unknown {
    if (!json) {
      return null
    }
    const result =
      json.length > PARSE_CACHE_MAX_KEY_BYTES
        ? parseJSONUncached(json, shouldLogError)
        : parseJSONCached(json, shouldLogError)
    return result.ok ? result.value : null
  },
  { cache: parseJSONCached.cache },
)

/**
 * 安全解析带注释的 JSON（jsonc）。
 * 适用于 keybindings.json 等支持注释及其他 jsonc 特性的 VS Code 配置文件。
 */
export function safeParseJSONC(json: string | null | undefined): unknown {
  if (!json) {
    return null
  }
  try {
    // 解析前移除 BOM；PowerShell 5.x 会为 UTF-8 文件添加 BOM
    return parseJsonc(stripBOM(json))
  } catch (e) {
    logError(e)
    return null
  }
}

/**
 * 向数组添加新项并修改 jsonc 字符串，同时保留注释和格式。
 * @param content 要修改的 jsonc 字符串
 * @param newItem 要添加到数组的新项
 * @returns 修改后的 jsonc 字符串
 */
export function addItemToJSONCArray(content: string, newItem: unknown): string {
  try {
    // 内容为空或仅含空白时，新建 JSON 文件
    if (!content || content.trim() === '') {
      return jsonStringify([newItem], null, 4)
    }

    // 解析前移除 BOM；PowerShell 5.x 会为 UTF-8 文件添加 BOM
    const cleanContent = stripBOM(content)

    // 解析内容以检查 JSON 是否有效
    const parsedContent = parseJsonc(cleanContent)

    // 解析结果是有效数组时进行修改
    if (Array.isArray(parsedContent)) {
      // 获取数组长度
      const arrayLength = parsedContent.length

      // 判断是否为空数组
      const isEmpty = arrayLength === 0

      // 空数组在索引 0 添加，否则追加到末尾
      const insertPath = isEmpty ? [0] : [arrayLength]

      // 生成编辑；通过 isArrayInsertion 添加新项，避免覆盖现有项
      const edits = modify(cleanContent, insertPath, newItem, {
        formattingOptions: { insertSpaces: true, tabSize: 4 },
        isArrayInsertion: true,
      })

      // 无法生成编辑时，回退到手工构造 JSON 字符串
      if (!edits || edits.length === 0) {
        const copy = [...parsedContent, newItem]
        return jsonStringify(copy, null, 4)
      }

      // 应用编辑以保留注释（使用不含 BOM 的 cleanContent）
      return applyEdits(cleanContent, edits)
    }
    // 内容根本不是数组时，用该项创建新数组
    else {
      // 内容存在但不是数组时，整体替换
      return jsonStringify([newItem], null, 4)
    }
  } catch (e) {
    // 解析因任何原因失败时记录错误，并回退为创建新 JSON 数组
    logError(e)
    return jsonStringify([newItem], null, 4)
  }
}
