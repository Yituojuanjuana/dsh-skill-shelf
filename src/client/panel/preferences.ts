/**
 * 面板视图偏好持久化。
 *
 * 背景：技能书架的筛选/排序/展开状态原本都是普通 `useState`，关掉面板再打开
 * 就回到默认值。本模块把 7 个「纯视图选择」集中存进一个 localStorage key，
 * 让下次打开时恢复到用户上次的选择 —— 不做历史轨迹，只记当前值。
 *
 * 设计要点：
 *  - 单一 key `dsh-skill-shelf:panel-preferences:v1`，存一个 JSON 对象；
 *  - 惰性解析：首次访问才 parse，结果缓存到模块级变量；
 *  - 每次 setter 整对象写回（7 个字段体量可忽略）；
 *  - 所有读写入口都有容错：隐私模式无 localStorage、坏 JSON、被人手改成
 *    非法值 —— 一律回退默认值，绝不抛错、绝不污染界面；
 *  - `expandedGroups` 是 Set，存储层用 string[]，hook 层仍拿 ReadonlySet，
 *    现有调用点（toggleGroupExpanded 等）无需改动。
 *
 * 服务端 sidecar 的 `hubConfig`（enabled/dotUserColor 等）是另一套机制，与本
 * 模块的纯视图偏好互不干扰；每日自动检查时间戳也用它自己的 key。
 */

import { useCallback, useState, type Dispatch, type SetStateAction } from 'react'
import type { SkillStatusFilter, InvocationFilter, SortKey } from '../grouping.ts'
import type { GeneralView, SkillTab } from './useSkillHub.ts'

/** localStorage key。带 v1 便于以后结构变更时平滑升级。 */
export const PREFERENCES_KEY = 'dsh-skill-shelf:panel-preferences:v1'

/** 面板视图偏好（内存中的形状）。 */
export interface PanelPreferences {
  tab: SkillTab
  generalView: GeneralView
  /** 展开的分组 key（tag:<id> / col:<name> / role:<id> / 项目树键）。 */
  expandedGroups: ReadonlySet<string>
  statusFilter: SkillStatusFilter
  invocationFilter: InvocationFilter
  sortKey: SortKey
  search: string
}

/** 存储形状：Set 换成数组，便于 JSON 序列化。 */
interface StoredPreferences {
  tab: SkillTab
  generalView: GeneralView
  expandedGroups: string[]
  statusFilter: SkillStatusFilter
  invocationFilter: InvocationFilter
  sortKey: SortKey
  search: string
}

/** 与现有 useState 初始值一致的默认值。 */
export const DEFAULT_PREFERENCES: PanelPreferences = {
  tab: 'general',
  generalView: 'location',
  expandedGroups: new Set(),
  statusFilter: 'enabled',
  invocationFilter: 'all',
  sortKey: 'uses',
  search: '',
}

/** 合法的枚举值，用于读盘时校验（非法值回退默认，不信任 localStorage）。 */
const TABS: readonly SkillTab[] = ['general', 'workspace', 'market', 'evolution', 'trash']
const GENERAL_VIEWS: readonly GeneralView[] = ['all', 'location', 'scene', 'usage']
const STATUS_FILTERS: readonly SkillStatusFilter[] = ['all', 'enabled', 'disabled']
const INVOCATION_FILTERS: readonly InvocationFilter[] = ['all', 'model', 'user']
const SORT_KEYS: readonly SortKey[] = ['name', 'added', 'uses']

function oneOf<T extends string>(allowed: readonly T[], value: unknown, fallback: T): T {
  return typeof value === 'string' && (allowed as readonly string[]).includes(value) ? value as T : fallback
}

/** 模块级缓存：首次读取时解析一次，之后一直复用。 */
let cache: PanelPreferences | null = null

/** 把磁盘上的 JSON 解析成偏好对象，任一字段非法就单独回退默认。 */
function parseStored(raw: string): PanelPreferences {
  let parsed: unknown
  try {
    parsed = JSON.parse(raw)
  } catch {
    return { ...DEFAULT_PREFERENCES }
  }
  if (typeof parsed !== 'object' || parsed === null || Array.isArray(parsed)) {
    return { ...DEFAULT_PREFERENCES }
  }
  const record = parsed as Record<string, unknown>
  const groups = Array.isArray(record.expandedGroups)
    ? record.expandedGroups.filter((v): v is string => typeof v === 'string')
    : []
  return {
    tab: oneOf(TABS, record.tab, DEFAULT_PREFERENCES.tab),
    generalView: oneOf(GENERAL_VIEWS, record.generalView, DEFAULT_PREFERENCES.generalView),
    expandedGroups: new Set(groups),
    statusFilter: oneOf(STATUS_FILTERS, record.statusFilter, DEFAULT_PREFERENCES.statusFilter),
    invocationFilter: oneOf(INVOCATION_FILTERS, record.invocationFilter, DEFAULT_PREFERENCES.invocationFilter),
    sortKey: oneOf(SORT_KEYS, record.sortKey, DEFAULT_PREFERENCES.sortKey),
    search: typeof record.search === 'string' ? record.search : DEFAULT_PREFERENCES.search,
  }
}

/** 惰性读取：首次访问才解析 localStorage，之后走缓存。 */
export function readPreferences(): PanelPreferences {
  if (cache !== null) return cache
  let raw: string | null = null
  try {
    raw = localStorage.getItem(PREFERENCES_KEY)
  } catch {
    // 无 localStorage（隐私模式等）：用默认值，功能不受影响。
  }
  cache = raw === null ? { ...DEFAULT_PREFERENCES } : parseStored(raw)
  return cache
}

/** 整对象写回：合并当前缓存与改动，序列化后落盘。 */
function writePreferences(next: PanelPreferences): void {
  cache = next
  const stored: StoredPreferences = {
    tab: next.tab,
    generalView: next.generalView,
    expandedGroups: [...next.expandedGroups],
    statusFilter: next.statusFilter,
    invocationFilter: next.invocationFilter,
    sortKey: next.sortKey,
    search: next.search,
  }
  try {
    localStorage.setItem(PREFERENCES_KEY, JSON.stringify(stored))
  } catch {
    // 无 localStorage：内存缓存仍生效，仅本次会话内保持。
  }
}

/**
 * 单个偏好字段的 hook，用法与 `useState` 完全一致：`const [v, setV] = usePreference('sortKey')`。
 * 泛型保证字段与 setter 类型对应（`usePreference('sortKey')` 只能写 SortKey）。
 *
 * 组件内首次渲染从缓存取值，setter 更新缓存 + 整对象写盘 + 触发重渲染。缓存是
 * 模块级的：同一面板多个 hook 共享同一份对象，不用互相通知。
 */
export function usePreference<K extends keyof PanelPreferences>(
  key: K,
): readonly [PanelPreferences[K], Dispatch<SetStateAction<PanelPreferences[K]>>] {
  const [value, setValue] = useState<PanelPreferences[K]>(() => readPreferences()[key])
  // 支持函数式更新：现有 expandedGroups 的 toggleGroupExpanded / collapsePersonal
  // 都写成 setExpandedGroups(prev => ...) 的形式，调用点一行都不用改。
  const set = useCallback<Dispatch<SetStateAction<PanelPreferences[K]>>>((action): void => {
    const current = readPreferences()[key]
    const next = typeof action === 'function'
      ? (action as (prev: PanelPreferences[K]) => PanelPreferences[K])(current)
      : action
    writePreferences({ ...readPreferences(), [key]: next })
    setValue(next)
  }, [key])
  return [value, set] as const
}

/** 仅测试用：清空模块缓存，让下一次读取重新走 localStorage。 */
export function resetPreferencesCache(): void {
  cache = null
}
