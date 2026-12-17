import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'

const bootstrapTmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'lx-ext-bootstrap-'))
if (!(global as any).lx) {
  ;(global as any).lx = {
    dataPath: bootstrapTmpDir,
    userPath: bootstrapTmpDir,
    config: { users: [], 'proxy.cover.auto': true },
  }
}

test('extended search registry lists all 6 providers with accurate capability flags', async () => {
  const { getExtendedSearchProvider, isExtendedSearchSource, listExtendedSearchSources } = await import('@/server/search')

  assert.equal(isExtendedSearchSource('local'), true)
  assert.equal(isExtendedSearchSource('apple'), true)
  assert.equal(isExtendedSearchSource('deezer'), true)
  assert.equal(isExtendedSearchSource('ytm'), true)
  assert.equal(isExtendedSearchSource('qishui'), true)
  assert.equal(isExtendedSearchSource('spotify'), true)
  assert.equal(isExtendedSearchSource('wy'), false)

  const qishui = getExtendedSearchProvider('qishui')
  assert.ok(qishui)
  assert.deepEqual(qishui.capabilities, { song: true, singer: false, album: false })

  const list = await listExtendedSearchSources({})
  assert.equal(list.length, 6)
  const localDesc = list.find((s) => s.id === 'local')
  assert.ok(localDesc)
  assert.equal(localDesc.available, false) // no logged-in username
  const spotifyDesc = list.find((s) => s.id === 'spotify')
  assert.ok(spotifyDesc)
  assert.equal(spotifyDesc.requiresCredentials, false)
  assert.equal(spotifyDesc.available, true)
})

test('scoreCandidate strictly rejects instrument/cover variants and unrelated artists while honoring per-user tolerance', async () => {
  const { scoreCandidate, normalizeConvertMatchOptions, isVariantTrackName } = await import('@/server/discover/songConverter')

  assert.equal(isVariantTrackName('青花瓷 (古筝版)'), true)
  assert.equal(isVariantTrackName('青花瓷（钢琴版）'), true)
  assert.equal(isVariantTrackName('青花瓷'), false)

  const targetPengFang = {
    id: 'apple_1',
    name: '青花瓷',
    singer: 'Peng Fang',
    albumName: '纯色角5',
    interval: '04:05',
    source: 'apple',
  }
  const candGuzheng = {
    id: 'kg_1',
    name: '青花瓷 (古筝版)',
    singer: '音诗小筑',
    albumName: '古筝精选',
    interval: '04:03',
    source: 'kg',
  }
  // Regression: must NEVER match original track to (古筝版) under strict or balanced
  assert.equal(scoreCandidate(candGuzheng, targetPengFang, true, normalizeConvertMatchOptions({ mode: 'balanced' })), -1)
  assert.equal(scoreCandidate(candGuzheng, targetPengFang, true, normalizeConvertMatchOptions({ mode: 'strict' })), -1)

  // Same-script unrelated Chinese artist must NEVER match even with identical title and duration
  const targetChinese = { id: 'apple_2', name: '青花瓷', singer: '吴英仔', interval: '04:05', source: 'apple' }
  const candUnrelatedChinese = { id: 'kg_2', name: '青花瓷', singer: '音诗小筑', interval: '04:05', source: 'kg' }
  assert.equal(scoreCandidate(candUnrelatedChinese, targetChinese, true, normalizeConvertMatchOptions({ mode: 'balanced' })), -1)

  // Legitimate cross-script match (Jay Chou vs 周杰伦) with tight duration succeeds in balanced, rejected in strict
  const targetJay = { id: 'spotify_1', name: '青花瓷', singer: 'Jay Chou', interval: '03:59', source: 'spotify' }
  const candJay = { id: 'tx_1', name: '青花瓷', singer: '周杰伦', interval: '03:59', source: 'tx' }
  assert.ok(scoreCandidate(candJay, targetJay, true, normalizeConvertMatchOptions({ mode: 'balanced' })) > 0)
  assert.equal(scoreCandidate(candJay, targetJay, true, normalizeConvertMatchOptions({ mode: 'strict' })), -1)

  // User-configured loose/variant override allows matching when explicitly enabled
  assert.ok(
    scoreCandidate(
      candGuzheng,
      targetPengFang,
      true,
      normalizeConvertMatchOptions({ mode: 'loose', allowVariant: true, allowCrossLangArtist: true, maxDurationDiff: 10 })
    ) > 0
  )
})

test('coverProxy rewrites img, cover, picUrl, and avatar for extended sources including spotify', async () => {
  const { rewriteDiscoverCovers, shouldProxyCoverUrl } = await import('@/server/media/coverProxy')
  const prevConfig = (global as any).lx.config
  ;(global as any).lx.config = { ...prevConfig, 'proxy.cover.auto': true }
  try {
    assert.equal(shouldProxyCoverUrl('https://i.scdn.co/image/ab67616d0000b2731234', 'spotify'), true)
    assert.equal(shouldProxyCoverUrl('https://cdn-images.dzcdn.net/images/artist/abc/500x500.jpg', 'deezer'), true)

    const payload = {
      source: 'spotify',
      list: [
        {
          id: 'sp1',
          name: 'Artist',
          picUrl: 'https://i.scdn.co/image/artist1',
          avatar: 'https://i.scdn.co/image/artist2',
          img: 'https://i.scdn.co/image/album1',
        },
      ],
    }
    const rewritten = rewriteDiscoverCovers(payload, 'spotify')
    assert.ok(rewritten.list[0].picUrl.startsWith('/api/music/cover?url='))
    assert.ok(rewritten.list[0].avatar.startsWith('/api/music/cover?url='))
    assert.ok(rewritten.list[0].img.startsWith('/api/music/cover?url='))
  } finally {
    ;(global as any).lx.config = prevConfig
  }
})

test('localSearchProvider searches songs/singers/albums and matchLocalTrack matches NAS tracks', async () => {
  const { getExtendedSearchProvider, matchLocalTrack } = await import('@/server/search')
  const { customIndexManager } = await import('@/server/music/customMusicManager')

  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'lx-ext-local-'))
  const username = 'ext_test_user'
  const prevConfig = (global as any).lx.config
  const origGetAll = customIndexManager.getAll.bind(customIndexManager)

  const sampleItems = [
    {
      id: 'custom_1',
      name: 'カタオモイ',
      singer: 'Aimer',
      album: 'daydream',
      interval: '03:27',
      source: 'custom',
      quality: 'flac',
      filename: 'Aimer/daydream/Kataomoi.flac',
      folder: 'custom' as const,
      mtime: Date.now(),
      size: 25_000_000,
      ext: 'flac',
      hasCover: true,
      coverType: 'embedded' as const,
    },
    {
      id: 'custom_2',
      name: 'カタオモイ (Live)',
      singer: 'Aimer',
      album: 'Live Tour',
      interval: '04:05',
      source: 'custom',
      quality: 'flac',
      filename: 'Aimer/Live/Kataomoi_Live.flac',
      folder: 'custom' as const,
      mtime: Date.now(),
      size: 30_000_000,
      ext: 'flac',
      hasCover: false,
      coverType: 'none' as const,
    },
    {
      id: 'tx_001',
      songmid: '001',
      name: '晴天',
      singer: '周杰伦',
      album: '叶惠美',
      interval: '04:29',
      source: 'tx',
      quality: 'flac',
      filename: 'Jay/QingTian.flac',
      folder: 'custom' as const,
      mtime: Date.now(),
      size: 28_000_000,
      ext: 'flac',
      hasCover: true,
      coverType: 'embedded' as const,
    },
  ]

  ;(global as any).lx.config = {
    ...prevConfig,
    users: [{ name: username, enableCustomMusicDir: true, customMusicDir: tmpDir }],
  }
  ;(customIndexManager as any).getAll = (u: string) => (u === username ? sampleItems : [])

  try {
    const provider = getExtendedSearchProvider('local')!
    const avail = await provider.checkAvailability({ username })
    assert.equal(avail.available, true)

    const songRes = await provider.searchSongs!('Aimer', 1, 20, { username })
    assert.equal(songRes.list.length, 2)
    assert.equal(songRes.list[0].isLocal, true)
    assert.ok(songRes.list[0].url?.startsWith('/api/music/custom/file?'))
    assert.ok(songRes.list[0].img?.startsWith('/api/music/custom/cover?'))

    const singerRes = await provider.searchSingers!('Aimer', 1, 20, { username })
    assert.equal(singerRes.list.length, 1)
    assert.equal(singerRes.list[0].name, 'Aimer')
    assert.equal(singerRes.list[0].musicSize, 2)
    assert.equal(singerRes.list[0].albumSize, 2)

    const artistDetail = await provider.getArtistDetail!(singerRes.list[0].id, { username })
    assert.equal(artistDetail.name, 'Aimer')
    assert.equal(artistDetail.musicSize, 2)

    const artistAlbums = await provider.getArtistAlbums!(singerRes.list[0].id, 1, 20, { username })
    assert.equal(artistAlbums.list.length, 2)

    const albumRes = await provider.searchAlbums!('daydream', 1, 20, { username })
    assert.equal(albumRes.list.length, 1)
    const albumSongs = await provider.getAlbumSongs!(albumRes.list[0].id, { username })
    assert.equal(albumSongs.list.length, 1)
    assert.equal(albumSongs.list[0].name, 'カタオモイ')

    // Fallback matcher should pick studio version over Live version when target is studio
    const matched = await matchLocalTrack(
      {
        id: 'apple_999',
        name: 'カタオモイ',
        singer: 'Aimer',
        albumName: 'daydream',
        interval: '03:28',
        source: 'apple',
        needsConvert: true,
      },
      username
    )
    assert.ok(matched)
    assert.equal(matched._convertedFromLocal, true)
    assert.equal(matched._localFilename, 'Aimer/daydream/Kataomoi.flac')
    assert.equal(matched._discoverSource, 'apple')
  } finally {
    ;(customIndexManager as any).getAll = origGetAll
    ;(global as any).lx.config = prevConfig
    fs.rmSync(tmpDir, { recursive: true, force: true })
  }
})

test.after(() => {
  fs.rmSync(bootstrapTmpDir, { recursive: true, force: true })
})
