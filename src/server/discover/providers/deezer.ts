import { formatPlayTime } from '@/modules/utils/index.js'
import type { DiscoverAlbum, DiscoverArtist, DiscoverPlaylist, DiscoverSong, DiscoverToplist } from '../types'
import { fetchJsonWithAppProxy, safeCoverUrl } from './shared'

const DEEZER_API = 'https://api.deezer.com'

function normalizeDeezerTrack(t: any): DiscoverSong | null {
  if (!t?.id || !(t?.title || t?.title_short)) return null
  const durationSec = Number(t.duration || 0)
  return {
    id: `deezer_${t.id}`,
    songId: String(t.id),
    name: String(t.title || t.title_short || ''),
    singer: String(t.artist?.name || ''),
    albumName: String(t.album?.title || ''),
    ...(t.album?.id ? { albumId: String(t.album.id) } : {}),
    interval: durationSec > 0 ? formatPlayTime(durationSec) : '',
    img: safeCoverUrl(t.album?.cover_big || t.album?.cover_medium || t.artist?.picture_big || t.artist?.picture_medium || ''),
    source: 'deezer',
    needsConvert: true,
    _discoverSource: 'deezer',
    ...(t.link ? { url: String(t.link) } : {}),
  }
}

export async function fetchDeezerNewSongs(limit = 30): Promise<DiscoverSong[]> {
  const safeLimit = Math.min(Math.max(Number(limit) || 30, 1), 100)
  const { statusCode, body } = await fetchJsonWithAppProxy(`${DEEZER_API}/chart/0/tracks?limit=${safeLimit}`, 10000)
  if (statusCode !== 200 || !Array.isArray(body?.data)) return []
  return body.data.map(normalizeDeezerTrack).filter((s: DiscoverSong | null): s is DiscoverSong => s !== null)
}

export async function fetchDeezerNewAlbums(limit = 20): Promise<DiscoverAlbum[]> {
  const safeLimit = Math.min(Math.max(Number(limit) || 20, 1), 100)
  const { statusCode, body } = await fetchJsonWithAppProxy(`${DEEZER_API}/chart/0/albums?limit=${safeLimit}`, 10000)
  if (statusCode !== 200 || !Array.isArray(body?.data)) return []
  return body.data
    .map((a: any): DiscoverAlbum => ({
      id: String(a.id || ''),
      name: String(a.title || ''),
      singer: String(a.artist?.name || ''),
      img: safeCoverUrl(a.cover_big || a.cover_medium || ''),
      releaseTime: a.release_date ? String(a.release_date) : undefined,
      source: 'deezer',
    }))
    .filter((a: DiscoverAlbum) => a.id && a.name)
}

export async function fetchDeezerToplists(limit = 15): Promise<DiscoverToplist[]> {
  const safeLimit = Math.min(Math.max(Number(limit) || 15, 1), 50)
  const { statusCode, body } = await fetchJsonWithAppProxy(`${DEEZER_API}/chart/0/playlists?limit=${safeLimit}`, 10000)
  if (statusCode !== 200 || !Array.isArray(body?.data)) return []
  return body.data
    .map((p: any): DiscoverToplist => ({
      id: String(p.id || ''),
      name: String(p.title || ''),
      img: safeCoverUrl(p.picture_big || p.picture_medium || ''),
      updateFrequency: p.nb_tracks ? `${p.nb_tracks} 首` : '每日更新',
      tracks: [],
      source: 'deezer',
    }))
    .filter((t: DiscoverToplist) => t.id && t.name)
}

export async function fetchDeezerArtists(limit = 24): Promise<DiscoverArtist[]> {
  const safeLimit = Math.min(Math.max(Number(limit) || 24, 1), 100)
  const { statusCode, body } = await fetchJsonWithAppProxy(`${DEEZER_API}/chart/0/artists?limit=${safeLimit}`, 10000)
  if (statusCode !== 200 || !Array.isArray(body?.data)) return []
  return body.data
    .map((a: any): DiscoverArtist => ({
      id: String(a.id || ''),
      name: String(a.name || ''),
      img: safeCoverUrl(a.picture_big || a.picture_medium || ''),
      albumSize: Number(a.nb_album || 0) || undefined,
      source: 'deezer',
    }))
    .filter((a: DiscoverArtist) => a.id && a.name)
}

export async function fetchDeezerArtistSongs(artistId: string, limit = 30): Promise<DiscoverSong[]> {
  const id = String(artistId || '').trim()
  if (!id) return []
  const safeLimit = Math.min(Math.max(Number(limit) || 30, 1), 50)
  const { statusCode, body } = await fetchJsonWithAppProxy(`${DEEZER_API}/artist/${encodeURIComponent(id)}/top?limit=${safeLimit}`, 10000)
  if (statusCode !== 200 || !Array.isArray(body?.data)) return []
  return body.data.map(normalizeDeezerTrack).filter((s: DiscoverSong | null): s is DiscoverSong => s !== null)
}

export async function fetchDeezerAlbumSongs(albumId: string): Promise<DiscoverSong[]> {
  const id = String(albumId || '').trim()
  if (!id) return []
  const { statusCode, body } = await fetchJsonWithAppProxy(`${DEEZER_API}/album/${encodeURIComponent(id)}/tracks?limit=50`, 10000)
  if (statusCode !== 200 || !Array.isArray(body?.data)) return []
  return body.data.map(normalizeDeezerTrack).filter((s: DiscoverSong | null): s is DiscoverSong => s !== null)
}

export async function fetchDeezerPlaylistDetail(playlistId: string): Promise<{ info: DiscoverPlaylist; list: DiscoverSong[] }> {
  const id = String(playlistId || '').trim()
  if (!id) throw new Error('Missing Deezer playlist id')
  const { statusCode, body } = await fetchJsonWithAppProxy(`${DEEZER_API}/playlist/${encodeURIComponent(id)}`, 10000)
  if (statusCode !== 200 || !body?.id) throw new Error(`Deezer playlist ${id} failed`)
  const list: DiscoverSong[] = (body.tracks?.data || [])
    .map(normalizeDeezerTrack)
    .filter((s: DiscoverSong | null): s is DiscoverSong => s !== null)
  return {
    info: {
      id: String(body.id),
      name: String(body.title || ''),
      author: String(body.creator?.name || 'Deezer'),
      img: safeCoverUrl(body.picture_big || body.picture_medium || ''),
      desc: String(body.description || ''),
      total: Number(body.nb_tracks || list.length),
      source: 'deezer',
    },
    list,
  }
}

export async function searchDeezerTracks(query: string, limit = 12): Promise<DiscoverSong[]> {
  const q = String(query || '').trim()
  if (!q) return []
  const safeLimit = Math.min(Math.max(Number(limit) || 12, 1), 30)
  const { statusCode, body } = await fetchJsonWithAppProxy(`${DEEZER_API}/search?q=${encodeURIComponent(q)}&limit=${safeLimit}`, 8000)
  if (statusCode !== 200 || !Array.isArray(body?.data)) return []
  return body.data.map(normalizeDeezerTrack).filter((s: DiscoverSong | null): s is DiscoverSong => s !== null)
}
