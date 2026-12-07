import { AsyncLocalStorage } from 'node:async_hooks'
import type { SessionModelSelection } from './model.js'

const requestRoute = new AsyncLocalStorage<{ route: SessionModelSelection; wireModel?: string }>()

export function getScopedModelRoute(model?: string | null): SessionModelSelection | undefined {
  const scoped = requestRoute.getStore()
  return model == null || scoped?.route.model === model || scoped?.wireModel === model
    ? scoped?.route
    : undefined
}

/** 请求迭代器每次恢复执行时重新进入路由上下文，调用方和并发任务各自隔离。 */
export function scopeModelRequest<T>(
  route: SessionModelSelection | undefined,
  stream: AsyncGenerator<T, void>,
  wireModel?: string,
): AsyncIterable<T> {
  if (!route) return stream
  const context = { route, wireModel }
  return {
    [Symbol.asyncIterator]: () => ({
      next: () => requestRoute.run(context, () => stream.next()),
      return: () => requestRoute.run(context, () => stream.return()),
    }),
  }
}
