/**
 * Plugin display metadata guard: the locale dictionaries, the icon and the
 * detail documents that dsh reads without activating the plugin. These files
 * are only reachable through the manifest's `exports`/`files`, so a rename or
 * a forgotten entry breaks the plugin page in the GUI with no type error.
 */
import { readFileSync, statSync } from 'node:fs'
import { describe, expect, it } from 'vitest'

const root = new URL('../', import.meta.url)
const readJson = (path: string): unknown => JSON.parse(readFileSync(new URL(path, root), 'utf8'))
const manifest = readJson('package.json') as {
  exports: Record<string, unknown>
  files: string[]
  engines: Record<string, string>
}

/** Every `locale/<language>.json` the manifest exports, keyed by language id. */
function locales(): Array<{ language: string; meta: Record<string, unknown> }> {
  return ['en', 'zh'].map((language) => {
    const file = readJson('locale/' + language + '.json') as { meta: Record<string, unknown> }
    return { language, meta: file.meta }
  })
}

describe('plugin display metadata', () => {
  it('exports the locale dictionaries and the icon', () => {
    expect(manifest.exports['./locale/*.json']).toBe('./locale/*.json')
    expect(manifest.exports['./icon']).toBe('./icon.svg')
  })

  it('ships the locales, icon and detail documents', () => {
    for (const entry of ['locale/*.json', 'icon.svg', 'DETAIL.md', 'DETAIL.zh.md', 'preview-real.png']) {
      expect(manifest.files).toContain(entry)
    }
  })

  it('gives every locale a non-empty title and description', () => {
    for (const { language, meta } of locales()) {
      expect(typeof meta.title, language).toBe('string')
      expect((meta.title as string).trim(), language).not.toBe('')
      expect(typeof meta.description, language).toBe('string')
      expect((meta.description as string).trim(), language).not.toBe('')
    }
  })

  it('names a detail document that exists beside the package root', () => {
    for (const { language, meta } of locales()) {
      const detail = meta.detail as string
      expect(detail.endsWith('.md'), language).toBe(true)
      expect(detail.includes('\\'), language).toBe(false)
      expect(statSync(new URL(detail, root)).isFile(), language).toBe(true)
    }
  })

  it('points every detail document at exactly one real screenshot', () => {
    // 详情页只放一张真实界面截图：`preview-real.png`。示意图 `preview.svg`
    // 已退役，两个语言版本都必须只剩这一张，且文件存在、非空。
    for (const { language, meta } of locales()) {
      const detail = readFileSync(new URL(meta.detail as string, root), 'utf8')
      const images = [...detail.matchAll(/!\[[^\]]*\]\(([^)]+)\)/g)].map((match) => match[1])
      expect(images, language).toEqual(['preview-real.png'])
      for (const image of images) {
        expect(statSync(new URL(image, root)).size, language + ':' + image).toBeGreaterThan(0)
      }
    }
  })

  it('declares the dsh range the peer dependencies already express', () => {
    // `engines.dsh`, once present, alone decides compatibility, so it must stay
    // as wide as the peer ranges: a narrower floor would refuse older hosts.
    // 与 peerDependencies 的范围保持一致，并且必须覆盖当前运行的宿主
    // （0.3.0-rc.1），否则宿主会按 incompatible-version 拒收整个 bundle。
    expect(manifest.engines.dsh).toBe('>=0.2.2-rc.3 <0.4.0-0')
  })
})
