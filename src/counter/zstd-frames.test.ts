import { describe, it, expect } from 'vitest'
import { zstdCompressSync, zstdDecompressSync } from 'node:zlib'
import { decompressZstdFrames, zstdFrameOffsets } from './zstd-frames.ts'

describe('multi-frame zstd', () => {
  it('concatenates every frame, not just the first', () => {
    // 会话日志正是逐帧追加的：每批事件一帧。
    const frames = ['alpha', 'beta', 'gamma'].map((s) => zstdCompressSync(Buffer.from(s, 'utf8')))
    const joined = Buffer.concat(frames)
    expect(zstdFrameOffsets(joined)).toHaveLength(3)
    expect(decompressZstdFrames(joined).toString('utf8')).toBe('alphabetagamma')
  })

  it('handles a single-frame buffer', () => {
    const one = zstdCompressSync(Buffer.from('solo', 'utf8'))
    expect(decompressZstdFrames(one).toString('utf8')).toBe('solo')
  })

  it('skips a corrupt frame but keeps the healthy ones', () => {
    const good1 = zstdCompressSync(Buffer.from('first', 'utf8'))
    const good2 = zstdCompressSync(Buffer.from('last', 'utf8'))
    const corrupt = Buffer.concat([Buffer.from([0x28, 0xb5, 0x2f, 0xfd]), Buffer.alloc(8, 0)])
    const out = decompressZstdFrames(Buffer.concat([good1, corrupt, good2])).toString('utf8')
    expect(out).toBe('firstlast')
  })

  /**
   * 回归：损坏帧必须**单独成片**，不能和前一个健康帧合并。
   *
   * 现场：`zstdFrameOffsets` 在损坏帧起点解析长度失败后，直接跳到下一个魔数，
   * 没有把该位置记为帧起点。于是 `first` 与损坏帧被切进同一片，解压时一起
   * 抛错 —— 好帧 `first` 被连累丢掉，只剩 `last`。
   */
  it('gives a corrupt frame its own slice so the frame before it survives', () => {
    const good1 = zstdCompressSync(Buffer.from('first', 'utf8'))
    const good2 = zstdCompressSync(Buffer.from('last', 'utf8'))
    const corrupt = Buffer.concat([Buffer.from([0x28, 0xb5, 0x2f, 0xfd]), Buffer.alloc(8, 0)])
    const joined = Buffer.concat([good1, corrupt, good2])

    // 三个帧起点都要被识别出来（损坏帧起点也算）。
    expect(zstdFrameOffsets(joined)).toEqual([0, good1.length, good1.length + corrupt.length])

    // 而且第一个健康帧必须能单独解出来。
    const firstSlice = joined.subarray(0, good1.length)
    expect(zstdDecompressSync(firstSlice).toString('utf8')).toBe('first')
  })

  it('keeps every healthy frame when several are corrupt', () => {
    const parts: Buffer[] = []
    const corrupt = (): Buffer => Buffer.concat([Buffer.from([0x28, 0xb5, 0x2f, 0xfd]), Buffer.alloc(8, 0)])
    for (const text of ['a', 'b', 'c', 'd']) {
      parts.push(zstdCompressSync(Buffer.from(text, 'utf8')))
      if (text !== 'd') parts.push(corrupt())
    }
    expect(decompressZstdFrames(Buffer.concat(parts)).toString('utf8')).toBe('abcd')
  })
})
