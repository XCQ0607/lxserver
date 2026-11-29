import type { DiscoverSong } from './types'
import { fetchAppleAlbumSongs } from './providers/apple'
import { fetchDeezerAlbumSongs } from './providers/deezer'
import { fetchKgAlbumSongs } from './providers/kg'
import { fetchTxAlbumSongs } from './providers/tx'
import { fetchWyAlbumSongs } from './providers/wy'
import { fetchYtmPlaylistDetail } from './ytmClient'

export * from './providers/wy'
export * from './providers/tx'
export * from './providers/kg'
export * from './providers/kw'
export * from './providers/mg'
export * from './providers/apple'
export * from './providers/deezer'
export * from './providers/bili'
export { fetchQishuiFeed, fetchQishuiFeedModes, fetchQishuiPlaylists } from './qishuiClient'

export async function fetchDiscoverAlbumSongs(source: string, id: string, country = 'cn'): Promise<DiscoverSong[]> {
  if (!id) return []
  if (source === 'apple') return fetchAppleAlbumSongs(id, country)
  if (source === 'deezer') return fetchDeezerAlbumSongs(id)
  if (source === 'wy') return fetchWyAlbumSongs(id)
  if (source === 'tx') return fetchTxAlbumSongs(id)
  if (source === 'kg') return fetchKgAlbumSongs(id)
  if (source === 'ytm') return (await fetchYtmPlaylistDetail(id, 50)).list
  return []
}
