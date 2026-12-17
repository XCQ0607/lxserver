import fs from 'node:fs'
import path from 'node:path'
import { resolveContainedPath } from '../auth/security'
import { parseLyrics } from '@/utils/lrcTool'
import * as fileCache from './fileCache'
import { getCustomMusicDir, checkCustomLyricCache } from './customMusicManager'
const { MusicTagger } = require('music-tag-native')

/** All roots are resolved from the authenticated user, never from a supplied absolute path. */
export function lookupLocalLyrics(song: any, user: string): { exists: boolean; content?: any } {
  if (song.filename) {
    if (!['cache', 'music', 'custom'].includes(song.folder || 'cache')) throw new Error('歌词目录无效')
    const roots = song.folder === 'custom'
      ? [getCustomMusicDir(user)].filter(Boolean) as string[]
      : (typeof fileCache.getCacheLocations === 'function' ? fileCache.getCacheLocations(user) : [undefined])
          .map(loc => fileCache.getCacheDir(user, song.folder === 'music', loc, false))
          .filter(Boolean)
    if (!roots.length) return { exists: false }
    for (const root of roots) {
      const audio = resolveContainedPath(root, song.filename)
      if (!fs.existsSync(audio)) continue
      const relative = song.filename.slice(0, song.filename.length - path.extname(song.filename).length) + '.lrc'
      const lyric = resolveContainedPath(root, relative)
      if (fs.existsSync(lyric)) {
        const content = parseLyrics(fs.readFileSync(lyric, 'utf8').replace(/^\uFEFF/, ''))
        if (content.lyric?.trim()) return { exists: true, content }
      }
      if (song.includeEmbedded) {
        let tagger: any
        try {
          tagger = new MusicTagger()
          tagger.loadPath(audio)
          if (tagger.lyrics?.trim()) return { exists: true, content: parseLyrics(tagger.lyrics) }
        } catch { /* ignore unreadable tags */ }
        finally { try { tagger?.dispose() } catch { /* ignore */ } }
      }
      return { exists: false }
    }
    return { exists: false }
  }
  const cached = fileCache.checkLyricCache(song, user)
  if (cached.exists && (cached.content?.lyric || cached.content?.lrc)?.trim()) return cached
  const custom = checkCustomLyricCache(song, user)
  if (custom.exists) return custom
  return song.includeEmbedded ? fileCache.readCachedEmbeddedLyrics(song, user) : { exists: false }
}
