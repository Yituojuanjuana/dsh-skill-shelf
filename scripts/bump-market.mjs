#!/usr/bin/env node
/**
 * Keep market/index.json in step with package.json.
 *
 * Reads the version and engines.dsh from package.json and moves the plugin's
 * newest versions[] entry to match. Idempotent: running it twice for the same
 * version only refreshes engines, never duplicates the entry.
 */
import { readFileSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'

const root = join(dirname(fileURLToPath(import.meta.url)), '..')
const pkg = JSON.parse(readFileSync(join(root, 'package.json'), 'utf8'))
const indexPath = join(root, 'market', 'index.json')
const index = JSON.parse(readFileSync(indexPath, 'utf8'))

const plugin = (index.plugins ?? []).find((row) => row.name === pkg.name)
if (plugin === undefined) throw new Error(`market/index.json has no plugin named ${pkg.name}`)

const dshEngine = pkg.engines?.dsh
if (typeof dshEngine !== 'string' || dshEngine === '') throw new Error('package.json engines.dsh is missing')

const versions = Array.isArray(plugin.versions) ? plugin.versions : []
const head = versions[0]

if (head?.version === pkg.version) {
  head.engines = { ...(head.engines ?? {}), dsh: dshEngine }
  console.log(`market index already at ${pkg.version} (engines.dsh=${dshEngine})`)
} else {
  versions.unshift({
    version: pkg.version,
    publishTimestamp: Math.floor(Date.now() / 1000),
    source: { type: 'npm' },
    engines: { dsh: dshEngine },
  })
  plugin.versions = versions
  console.log(`market index -> ${pkg.version} (engines.dsh=${dshEngine})`)
}

writeFileSync(indexPath, `${JSON.stringify(index, null, 2)}\n`)
