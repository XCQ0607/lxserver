export type PlayableSourceId = 'tx' | 'wy' | 'kg' | 'kw' | 'mg'
export type DiscoverSourceId = PlayableSourceId | 'qishui' | 'ytm' | 'apple' | 'deezer' | 'listenbrainz'

export const PLAYABLE_SOURCES: readonly PlayableSourceId[] = ['tx', 'wy', 'kg', 'kw', 'mg']
export const ALL_DISCOVER_SOURCES: readonly DiscoverSourceId[] = ['tx', 'wy', 'kg', 'kw', 'mg', 'qishui', 'ytm', 'apple', 'deezer', 'listenbrainz']

export interface DiscoverSong {
  id: string
  songmid?: string | number
  songId?: string | number
  hash?: string
  copyrightId?: string
  name: string
  singer: string
  albumName?: string
  albumId?: string | number
  albumMid?: string
  interval?: string
  img?: string
  source: string
  meta?: Record<string, any>
  /** True when the track originated from a source without a built-in musicSdk (e.g. qishui) and needs conversion before playback. */
  needsConvert?: boolean
  /** Original discovery platform before cross-source conversion (e.g. 'qishui'). */
  _discoverSource?: string
  /** Alternative playable candidates across other platforms for auto-switch / user selection. */
  _alternates?: DiscoverSong[]
  /** Human-readable recommendation reason (e.g. seed song name for Radar). */
  reason?: string
  /** Which recommendation engine produced this track (e.g. 'tx', 'ytm', 'deezer', 'wy'). */
  _recommendEngine?: string
  [key: string]: any
}

export interface DiscoverPlaylist {
  id: string
  name: string
  author?: string
  img?: string
  desc?: string
  playCount?: string | number
  total?: number
  source: DiscoverSourceId
  tag?: string
}

export interface DiscoverAlbum {
  id: string
  name: string
  singer?: string
  img?: string
  releaseTime?: string
  source: DiscoverSourceId
}

export interface DiscoverScene {
  id: string
  name: string
  group?: string
  img?: string
  source: DiscoverSourceId
}

export interface DiscoverBanner {
  id: string
  title: string
  subtitle?: string
  tag?: string
  img: string
  source: 'wy' | 'tx' | 'kg' | 'kw' | 'qishui'
  targetType: 'album' | 'song' | 'playlist' | 'url'
  targetId: string
  url?: string
  song?: DiscoverSong
}

export interface DiscoverPodcast {
  id: string
  name: string
  author?: string
  desc?: string
  img?: string
  playCount?: number
  source: 'wy' | 'kg'
}

export interface DiscoverTag {
  id: string | number
  name: string
  category?: number
}

export interface DiscoverArtist {
  id: string
  name: string
  img?: string
  albumSize?: number
  musicSize?: number
  source: 'wy' | 'kw' | 'tx' | 'kg' | 'deezer'
}

export interface DiscoverMv {
  id: string
  name: string
  artist?: string
  img?: string
  playCount?: number
  duration?: number
  source: 'wy' | 'kw' | 'tx' | 'ytm'
}

export interface DiscoverToplist {
  id: string
  name: string
  img?: string
  updateFrequency?: string
  tracks: Array<{ name: string; singer: string }>
  source: DiscoverSourceId
}

export interface DiscoverWarning {
  source: string
  section?: string
  message: string
}

export interface DiscoverSeedInput {
  source?: string
  id?: string | number
  songId?: string | number
  songmid?: string | number
  name: string
  singer?: string
  albumName?: string
  interval?: string
}
