import type { DiscoverSong } from '@/server/discover/types'

export type ExtendedSearchSourceId = 'local' | 'apple' | 'deezer' | 'ytm' | 'qishui' | 'spotify'

export const ALL_EXTENDED_SEARCH_SOURCES: readonly ExtendedSearchSourceId[] = [
  'local',
  'apple',
  'deezer',
  'ytm',
  'qishui',
  'spotify',
]

export interface ExtendedSearchCapabilities {
  song: boolean
  singer: boolean
  album: boolean
}

export interface ExtendedSearchContext {
  username?: string
  appleCountry?: string
}

export interface ExtendedSingerItem {
  id: string
  name: string
  picUrl: string
  alias?: string[]
  albumSize?: number
  musicSize?: number
  source: ExtendedSearchSourceId
  /** Optional metadata note when fields are missing from upstream API */
  metaNote?: string
}

export interface ExtendedAlbumItem {
  id: string
  name: string
  picUrl: string
  artistName: string
  artistId?: string
  size?: number
  publishTime?: string
  source: ExtendedSearchSourceId
}

export interface ExtendedArtistDetail {
  source: ExtendedSearchSourceId
  id: string
  name: string
  desc: string
  avatar: string
  musicSize: number
  albumSize: number
}

export interface ExtendedArtistAlbumItem {
  id: string
  name: string
  img: string
  singer: string
  publishTime?: string
  total?: number
  source: ExtendedSearchSourceId
}

export interface ExtendedAlbumSongsResult {
  list: DiscoverSong[]
  total: number
  name?: string
  artistName?: string
  artistId?: string
  desc?: string
  img?: string
  picUrl?: string
  publishTime?: string
  source: ExtendedSearchSourceId
}

export interface ExtendedSearchListResult<T> {
  list: T[]
  total: number
  allPage: number
  pageSize: number
  fetchedPages: number
  hasMore: boolean
  source: ExtendedSearchSourceId
}

export interface ExtendedSearchSourceDescriptor {
  id: ExtendedSearchSourceId
  name: string
  shortName: string
  playable: boolean
  requiresProxy: boolean
  requiresCredentials: boolean
  capabilities: ExtendedSearchCapabilities
  missingFieldsNote?: string
  available: boolean
  unavailableReason?: string
}

export interface ExtendedSearchProvider {
  id: ExtendedSearchSourceId
  name: string
  shortName: string
  playable: boolean
  requiresProxy: boolean
  requiresCredentials: boolean
  capabilities: ExtendedSearchCapabilities
  missingFieldsNote?: string
  checkAvailability(ctx: ExtendedSearchContext): Promise<{ available: boolean; reason?: string }>
  searchSongs?(
    keyword: string,
    page: number,
    limit: number,
    ctx: ExtendedSearchContext
  ): Promise<ExtendedSearchListResult<DiscoverSong>>
  searchSingers?(
    keyword: string,
    page: number,
    limit: number,
    ctx: ExtendedSearchContext
  ): Promise<ExtendedSearchListResult<ExtendedSingerItem>>
  searchAlbums?(
    keyword: string,
    page: number,
    limit: number,
    ctx: ExtendedSearchContext
  ): Promise<ExtendedSearchListResult<ExtendedAlbumItem>>
  getArtistDetail?(id: string, ctx: ExtendedSearchContext): Promise<ExtendedArtistDetail>
  getArtistAlbums?(
    id: string,
    page: number,
    limit: number,
    ctx: ExtendedSearchContext
  ): Promise<{ source: ExtendedSearchSourceId; list: ExtendedArtistAlbumItem[]; total: number }>
  getArtistSongs?(
    id: string,
    page: number,
    limit: number,
    order: string,
    ctx: ExtendedSearchContext
  ): Promise<{ source: ExtendedSearchSourceId; list: DiscoverSong[]; total: number }>
  getAlbumSongs?(id: string, ctx: ExtendedSearchContext): Promise<ExtendedAlbumSongsResult>
}
