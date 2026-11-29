// @vitest-environment jsdom
/**
 * 面板视图偏好持久化测试。
 *
 * 这些用例钉住本模块的全部容错承诺：坏 JSON、非法枚举值、隐私模式无
 * localStorage 都不能让界面崩或显示脏状态；Set 往返必须保住调用点形状。
 */
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import {
  DEFAULT_PREFERENCES,
  PREFERENCES_KEY,
  readPreferences,
  resetPreferencesCache,
  usePreference,
} from './preferences.ts'

;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

/** 清 localStorage + 模块缓存，保证用例彼此隔离。 */
function fresh(): void {
  localStorage.clear()
  resetPreferencesCache()
}

describe('readPreferences · 默认值与容错', () => {
  beforeEach(fresh)
  afterEach(fresh)

  it('无存储数据时返回全部默认值', () => {
    expect(readPreferences()).toEqual(DEFAULT_PREFERENCES)
  })

  it('坏 JSON 回退默认值，不抛错', () => {
    localStorage.setItem(PREFERENCES_KEY, '{not json')
    expect(readPreferences()).toEqual(DEFAULT_PREFERENCES)
  })

  it('非对象 JSON（数组/数字）回退默认值', () => {
    for (const raw of ['[]', '42', 'null', '"str"']) {
      fresh()
      localStorage.setItem(PREFERENCES_KEY, raw)
      expect(readPreferences()).toEqual(DEFAULT_PREFERENCES)
    }
  })

  it('非法枚举字段单独回退默认，合法字段保留', () => {
    localStorage.setItem(PREFERENCES_KEY, JSON.stringify({
      tab: 'bogus',          // 非法 → general
      generalView: 'scene',  // 合法 → 保留
      sortKey: 'name',       // 合法 → 保留
      statusFilter: 'weird', // 非法 → enabled
      search: 123,           // 非法 → ''
    }))
    const p = readPreferences()
    expect(p.tab).toBe('general')
    expect(p.generalView).toBe('scene')
    expect(p.sortKey).toBe('name')
    expect(p.statusFilter).toBe('enabled')
    expect(p.search).toBe('')
  })

  it('localStorage 抛异常（隐私模式）不崩，回退默认', () => {
    const spy = vi.spyOn(Storage.prototype, 'getItem').mockImplementation(() => { throw new Error('blocked') })
    try {
      expect(readPreferences()).toEqual(DEFAULT_PREFERENCES)
    } finally {
      spy.mockRestore()
    }
  })

  it('惰性缓存：只解析一次，后续命中缓存', () => {
    localStorage.setItem(PREFERENCES_KEY, JSON.stringify({ sortKey: 'name' }))
    const first = readPreferences()
    expect(first.sortKey).toBe('name')
    // 改磁盘后不清缓存，仍读旧值
    localStorage.setItem(PREFERENCES_KEY, JSON.stringify({ sortKey: 'uses' }))
    expect(readPreferences().sortKey).toBe('name')
  })
})

describe('usePreference · 读写与 Set 往返', () => {
  let host: HTMLDivElement
  let root: Root
  /** 组件渲染后写入的 setter，模块级捕获，避免闭包捕获旧引用。 */
  let captured: ((v: never) => void) | null = null

  beforeEach(() => {
    fresh()
    captured = null
    host = document.createElement('div')
    document.body.appendChild(host)
    root = createRoot(host)
  })
  afterEach(() => {
    act(() => root.unmount())
    host.remove()
    captured = null
    fresh()
  })

  /** 渲染一个探针组件；setter 在渲染同步阶段写入 captured。 */
  function mount<K extends keyof typeof DEFAULT_PREFERENCES>(key: K): () => string {
    function Probe() {
      const [value, set] = usePreference(key)
      captured = set as (v: never) => void
      return <span data-testid='v'>{JSON.stringify(value instanceof Set ? [...value] : value)}</span>
    }
    act(() => root.render(<Probe />))
    if (captured === null) throw new Error('probe setter was not captured')
    return () => host.querySelector('[data-testid=v]')?.textContent ?? ''
  }

  function set(value: unknown): void {
    if (captured === null) throw new Error('probe not mounted')
    act(() => (captured as (v: unknown) => void)(value))
  }

  it('setter 写盘后清缓存能读回', () => {
    mount('sortKey')
    set('name')
    const stored = JSON.parse(localStorage.getItem(PREFERENCES_KEY) ?? '{}')
    expect(stored.sortKey).toBe('name')
    resetPreferencesCache()
    expect(readPreferences().sortKey).toBe('name')
  })

  it('expandedGroups 的 Set 往返正确，读回仍是 Set', () => {
    mount('expandedGroups')
    set(new Set(['role:a', 'col:b']))
    const stored = JSON.parse(localStorage.getItem(PREFERENCES_KEY) ?? '{}')
    expect(stored.expandedGroups).toEqual(['role:a', 'col:b'])
    resetPreferencesCache()
    const back = readPreferences().expandedGroups
    expect(back).toBeInstanceOf(Set)
    expect([...back]).toEqual(['role:a', 'col:b'])
  })

  it('函数式更新：基于当前值追加（现有 toggleGroupExpanded 的调用形式）', () => {
    const read = mount('expandedGroups')
    set((prev: Set<string>) => new Set([...prev, 'tag:x']))
    set((prev: Set<string>) => new Set([...prev, 'tag:y']))
    expect(read()).toBe('["tag:x","tag:y"]')
  })

  it('写盘抛异常时不崩（隐私模式），内存值仍更新', () => {
    const read = mount('search')
    // spy 只在渲染后生效，避免影响探针组件自身的挂载。
    const spy = vi.spyOn(Storage.prototype, 'setItem').mockImplementation(() => { throw new Error('blocked') })
    try {
      set('hello')
      expect(read()).toBe('"hello"')
    } finally {
      spy.mockRestore()
    }
  })
})
