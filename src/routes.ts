/**
 * The /api/skill-shelf route family: full catalog (enabled skills from the
 * official registry + hub-disabled skills + discovery diagnostics), skill
 * detail, enable/disable toggle, new-skill scaffold, user groups (tags +
 * origin collections), and upstream source tracking (check/sync/follow
 * upstream deletion into a restorable trash). Every route carries the host's
 * own `/api` trust fence (loopback, the listener's bind address, each
 * `--trusted-host` authority, then the browser session) — these endpoints
 * rename files under the user's skill roots, so they must never be laxer than
 * the GUI around them (issue #17).
 *
 * 按域拆分后的聚合入口：各域 handler 在 ./routes/<domain>.ts，共享围栏在
 * ./routes/helpers.ts，节流/任务状态在 ./routes/route-state.ts。
 * 老 `from './routes.ts'`（makeRoutes + SkillHubRouteDeps）保持可用。
 */

import type { HostConnectionHandle } from '@deepseek-ai/dsh-client-connection'
import type { WebRoute } from '@deepseek-ai/dsh-host-webserver'
import { SKILL_HUB_API_ROOT } from './protocol.ts'
import { createRoute, writeError, type SkillHubRouteDeps } from './routes/helpers.ts'
import { loopbackOnlyFence, type RouteFence } from './routes/http.ts'
import { catalogRoutes } from './routes/catalog.ts'
import { configRoutes } from './routes/config.ts'
import { marketRoutes } from './routes/market.ts'
import { repoImportRoutes } from './routes/repo-import.ts'
import { groupRoutes } from './routes/groups.ts'
import { sourceRoutes } from './routes/sources.ts'
import { foreignRoutes } from './routes/foreign.ts'
import { zipImportRoutes } from './routes/zip-import.ts'
import { usageRoutes } from './routes/usage.ts'
import { evolutionRoutes, unavailableEvolution, type EvolutionRouteDeps } from './routes/evolution.ts'

export type { SkillHubRouteDeps, SkillLookupLike } from './routes/helpers.ts'
export type { EvolutionRouteDeps } from './routes/evolution.ts'
export { unavailableEvolution, lazyEvolution } from './routes/evolution.ts'
export type { RouteFence } from './routes/http.ts'

/**
 * Build the family's trust fences from the host's `/api` model.
 *
 * Two fences, deliberately different:
 *
 *  - **read** — prefer `ctx.connection.requestRejection` (the host's own
 *    `/api` trust decision), fall back to the literal-loopback check when the
 *    Connection service is absent. A reverse-proxied read-only page must keep
 *    working, so read keeps the historical fallback.
 *
 *  - **write** — MUST be authenticated by the host. A loopback address, the
 *    listener's bind address or a `--trusted-host` entry is *not* an identity
 *    and can never authorize a state change (issue #853, OWNER 2026-12-01).
 *    Try `requestRejection` first; if the hook is absent try `admit` /
 *    `admitConnection`, which decode the signed browser/API credential. Those
 *    branches admit a write ONLY when the result carries a Peer with the host
 *    owner principal; every unrecognised shape fails closed with **403** and
 *    the body "host authentication unavailable; write rejected". When no hook
 *    exists at all, reject with the same 403.
 *
 * The service is read **per request**, not once at mount, because plugins
 * start in composition order and a one-shot read would latch "absent"
 * forever when this plugin comes up before Connection. The first write-hook
 * miss fires `onMissingWrite` once with a diagnostic reason so an upstream
 * rename is visible in the log rather than silently turning every write into
 * a 403.
 *
 * @param read - resolves `ctx.connection`, or `undefined` when absent.
 * @param onMissing - called once when the read fence has to fall back.
 * @param onMissingWrite - called once when no write auth hook exists.
 * @returns `{ read, write }` fences.
 */

/**
 * The one write-auth decision: true only when an admission result carries a
 * Peer whose principal is the host owner — the only identity the installed
 * typert-protocol authorises (`PrincipalMap.owner`, `principal.kind === 'owner'`;
 * `principalOf` explicitly returns undefined for the owner).
 *
 * Everything else fails closed: undefined/null, `{}`, `{peer:{}}`, a Peer with
 * no `principal`, a non-numeric `rejection`, an unknown principal kind. Named
 * export so the decision can be tested in isolation from the HTTP fence.
 */
export function hasAuthorizedPeer(result: unknown): boolean {
  if (result === null || typeof result !== 'object') return false
  const value = result as { rejection?: unknown; peer?: unknown }
  // Any `rejection` key (numeric or not) means the host refused this request.
  if ('rejection' in value) return false
  const peer = value.peer
  if (peer === null || typeof peer !== 'object') return false
  const principal = (peer as { principal?: unknown }).principal
  if (principal === null || typeof principal !== 'object') return false
  return (principal as { kind?: unknown }).kind === 'owner'
}

/** Dispose a throwaway Peer from `admitConnection` on both admit and reject. */
function releaseAdmittedPeer(result: unknown): void {
  if (result === null || typeof result !== 'object') return
  const release = (result as { release?: unknown }).release
  if (typeof release !== 'function') return
  try {
    const pending = (release as () => Promise<void> | void)()
    if (pending !== undefined && typeof (pending as Promise<void>).catch === 'function') {
      void (pending as Promise<void>).catch(() => { /* release failure does not change the verdict */ })
    }
  } catch {
    /* a synchronous throw from release must not change the verdict */
  }
}

export function hostTrustFences(
  read: () => HostConnectionHandle | undefined,
  onMissing?: () => void,
  onMissingWrite?: (reason: string) => void,
): { read: RouteFence; write: RouteFence } {
  let missingReadReported = false
  let missingWriteReported = false

  const readFence: RouteFence = (request) => {
    const connection = read()
    if (connection !== undefined && typeof connection.requestRejection === 'function') {
      return connection.requestRejection(request)
    }
    if (!missingReadReported) { missingReadReported = true; onMissing?.() }
    return loopbackOnlyFence(request)
  }

  const writeFence: RouteFence = (request) => {
    const connection = read()
    if (connection === undefined) {
      if (!missingWriteReported) {
        missingWriteReported = true
        onMissingWrite?.('connection service absent; write rejected')
      }
      return 403
    }
    // 1) Host's own /api fence — 401|403|undefined (undefined = admitted).
    if (typeof connection.requestRejection === 'function') {
      return connection.requestRejection(request)
    }
    // 2) Signed-credential admission. Both hooks succeed only with a Peer
    //    carrying the owner principal. Every other shape — including an
    //    undefined/null/{} result, a Peer with no identity, or a non-numeric
    //    `rejection` — fails closed with 403. `admitConnection` additionally
    //    hands back a `release`, which MUST be called on both paths to dispose
    //    the API Peer.
    if (typeof connection.admit === 'function') {
      const result = connection.admit(request)
      return hasAuthorizedPeer(result) ? undefined : 403
    }
    if (typeof connection.admitConnection === 'function') {
      const result = connection.admitConnection(request)
      // Release on the reject path too: a refused admission may still have
      // claimed a throwaway Peer (e.g. duplicate-ownership 409).
      releaseAdmittedPeer(result)
      return hasAuthorizedPeer(result) ? undefined : 403
    }
    if (!missingWriteReported) {
      missingWriteReported = true
      onMissingWrite?.('no host authentication hook (requestRejection/admit/admitConnection) available; write rejected')
    }
    return 403
  }

  return { read: readFence, write: writeFence }
}

/**
 * Backwards-compatible read-only fence. Existing callers/tests that only need
 * the historical behaviour keep working; production wiring uses
 * {@link hostTrustFences} so writes get the strict path.
 */
export function hostTrustFence(read: () => HostConnectionHandle | undefined, onMissing?: () => void): RouteFence {
  return hostTrustFences(read, onMissing).read
}

/**
 * Build every /api/skill-shelf route.
 * @param deps - skill registry view + sidecar store + trust fence.
 * @returns the exact-path routes plus the family's 404 catch-all.
 */
export function makeRoutes(deps: SkillHubRouteDeps, evolution?: EvolutionRouteDeps): WebRoute[] {
  // 各域返回裸 spec，统一在这里包上请求围栏（信任栅栏 → 方法 → 总开关
  // → JSON 体 → 统一错误映射），新路由不会漏掉围栏。
  const specs = [
    ...catalogRoutes(deps),
    ...configRoutes(deps),
    ...marketRoutes(deps),
    ...repoImportRoutes(deps),
    ...groupRoutes(deps),
    ...sourceRoutes(deps),
    ...foreignRoutes(deps),
    ...zipImportRoutes(deps),
    ...usageRoutes(deps),
    ...evolutionRoutes(deps, evolution ?? unavailableEvolution()),
    // 进化路由始终存在（否则「声明了没注册」的漂移检测会报警）；
    // 执行器缺失时它们回空队列，面板不需要区分「路由不存在」与「功能不可用」。
  ]
  return [
    ...specs.map((spec) => createRoute(deps, spec)),
    // 兜底：本族的未知路径。插件只注册精确路径，未命中的请求会落到宿主的
    // SPA fallback，那里对 /api/* 统一回 401，排查时极易被误判成鉴权/令牌
    // 问题，而真实原因是路径写错。这个 prefix 路由把整族纳入命名路由表，
    // 于是未知路径在宿主侧变成「已命中」→ 由我们回一个写明路径的 404。
    // 匹配顺序保证安全：宿主先查精确表、再按最长前缀命中，本路由不可能
    // 抢走任何已注册的精确路由。
    createRoute(deps, {
      kind: 'prefix',
      path: SKILL_HUB_API_ROOT,
      methods: ['GET', 'POST'],
      skipGate: true,
      // 不写盘，且它的价值就是「告诉你路径写错了」：被缺头拦成 403 会把
      // 拼写问题误导成鉴权问题，正是这条兜底要消除的误判。
      skipCsrf: true,
      handler: async ({ res, url }) => {
        writeError(res, 404, 'unknown skill-hub route: ' + url.pathname)
      },
    }),
  ]
}
