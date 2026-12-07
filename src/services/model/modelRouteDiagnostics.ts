import { logForDebugging } from '../infra/debug.js'
import type { ResolvedModelReference } from './model.js'
import type { ModelChainFailoverReason } from './modelChainState.js'

type Route = Pick<ResolvedModelReference, 'model' | 'provider' | 'authProfile'>

export type ModelRouteEvent =
  | { event: 'attempt_started'; model: string }
  | { event: 'route_resolved'; route: Route }
  | { event: 'attempt_finished'; outcome: 'completed' | 'failed' | 'cancelled'; requestId?: string }
  | { event: 'model_fallback'; from: string; to: string; reason: string }
  | {
      event: 'auth_failover_proposed' | 'auth_failover_resolved'
      from: Route
      to: Route
      reason: ModelChainFailoverReason
      outcome?: 'committed' | 'declined' | 'cancelled' | 'unavailable'
    }

type RouteContext = {
  sessionId: string
  chainId: string
  depth: number
  turn: number
  agentId?: string
  parentToolCallId?: string
}

type TraceEntry = RouteContext & { attempt: number } & ModelRouteEvent
export type RecordModelRouteEvent = (event: ModelRouteEvent) => void

export function createModelRouteTrace(
  context: RouteContext,
  sink: (entry: TraceEntry) => void = (entry) =>
    logForDebugging('[model-route]', { level: 'debug', data: entry }),
): (attempt: number) => RecordModelRouteEvent {
  return (attempt) => (event) => {
    if (event.event === 'auth_failover_proposed' || event.event === 'auth_failover_resolved') {
      const { event: name, from, to, reason, outcome } = event
      sink({
        ...context,
        attempt,
        event: name,
        from: routeIdentity(from),
        to: routeIdentity(to),
        reason,
        outcome,
      })
      return
    }
    sink({ ...context, attempt, ...event })
  }
}

function routeIdentity({ model, provider, authProfile }: Route): Route {
  return { model, provider, authProfile }
}
