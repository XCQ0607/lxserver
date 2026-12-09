import test from 'node:test'
import assert from 'node:assert/strict'
import { getFfmpegPlatformAsset, getGenericFfmpegName, FFMPEG_PLATFORMS } from '../../src/server/utils/ffmpeg'

test('ffmpeg platform asset mapping covers major desktop and container architectures', () => {
  assert.equal(getFfmpegPlatformAsset('linux', 'x64')?.assetName, 'ffmpeg-linux-x64.gz')
  assert.equal(getFfmpegPlatformAsset('linux', 'arm64')?.assetName, 'ffmpeg-linux-arm64.gz')
  assert.equal(getFfmpegPlatformAsset('win32', 'x64')?.assetName, 'ffmpeg-win32-x64.gz')
  assert.equal(getFfmpegPlatformAsset('darwin', 'arm64')?.assetName, 'ffmpeg-darwin-arm64.gz')
  assert.equal(getFfmpegPlatformAsset('darwin', 'x64')?.assetName, 'ffmpeg-darwin-x64.gz')
  assert.equal(getFfmpegPlatformAsset('freebsd' as NodeJS.Platform, 'x64'), null)
  assert.equal(getGenericFfmpegName('win32'), 'ffmpeg.exe')
  assert.equal(getGenericFfmpegName('linux'), 'ffmpeg')
  assert.ok(FFMPEG_PLATFORMS.every(item => item.assetName.endsWith('.gz')))
})

test('download-binary exports optional downloadFfmpeg without side effects on require', () => {
  const mod = require('../../scripts/download-binary.js')
  assert.equal(typeof mod.downloadFfmpeg, 'function')
  assert.ok(Array.isArray(mod.FFMPEG_PLATFORMS) && mod.FFMPEG_PLATFORMS.length >= 5)
})
