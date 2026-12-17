import type { DiscoverSong } from '@/server/discover/types'
import { fetchQishuiArtistDetailAndTracks, searchQishui } from '@/server/discover/qishuiClient'
import type {
  ExtendedArtistDetail,
  ExtendedSearchContext,
  ExtendedSearchListResult,
  ExtendedSearchProvider,
} from '../types'

export const qishuiSearchProvider: ExtendedSearchProvider = {
  id: 'qishui',
  name: '汽水音乐',
  shortName: '汽水',
  playable: false,
  requiresProxy: false,
  requiresCredentials: false,
  capabilities: { song: true, singer: false, album: false },
  missingFieldsNote: '仅支持搜索歌曲',

  async checkAvailability() {
    return { available: true }
  },

  async searchSongs(
    keyword: string,
    page: number,
    limit: number,
    ctx: ExtendedSearchContext
  ): Promise<ExtendedSearchListResult<DiscoverSong>> {
    const safePage = Math.max(1, Number(page) || 1)
    const safeLimit = Math.max(1, Number(limit) || 20)
    const cursor = (safePage - 1) * safeLimit
    const res = await searchQishui(keyword, { type: 'track', cursor, username: ctx.username })
    const list = res.tracks || []
    return {
      list,
      total: res.hasMore ? cursor + list.length + safeLimit : cursor + list.length,
      allPage: res.hasMore ? safePage + 1 : safePage,
      pageSize: safeLimit,
      fetchedPages: safePage,
      hasMore: Boolean(res.hasMore && list.length > 0),
      source: 'qishui',
    }
  },

  async getArtistDetail(id, ctx): Promise<ExtendedArtistDetail> {
    const { artist, tracks } = await fetchQishuiArtistDetailAndTracks(id, ctx.username)
    return {
      source: 'qishui',
      id: artist.id,
      name: artist.name,
      desc: artist.desc || '汽水音乐歌手',
      avatar: artist.avatar || '',
      musicSize: tracks.length,
      albumSize: 0,
    }
  },

  async getArtistSongs(id, page, _limit, _order, ctx) {
    if (page > 1) return { source: 'qishui', list: [], total: 0 }
    const { tracks } = await fetchQishuiArtistDetailAndTracks(id, ctx.username)
    return { source: 'qishui', list: tracks, total: tracks.length }
  },
}
