import test from 'node:test'
import assert from 'node:assert/strict'
import {
  rewriteDiscoverCovers,
  shouldProxyCoverUrl,
  toProxiedCoverUrl,
} from '../../src/server/media/coverProxy'

test('shouldProxyCoverUrl and toProxiedCoverUrl respect proxy.cover.auto and source/domain rules', () => {
  const g = global as any
  const prevLx = g.lx
  try {
    g.lx = { config: { 'proxy.cover.auto': true } }

    // Overseas discover sources are proxied
    assert.equal(shouldProxyCoverUrl('https://lh3.googleusercontent.com/abc=w544-h544-l90-rj', 'ytm'), true)
    assert.equal(
      toProxiedCoverUrl('https://lh3.googleusercontent.com/abc=w544-h544-l90-rj', 'ytm'),
      '/api/music/cover?url=' + encodeURIComponent('https://lh3.googleusercontent.com/abc=w544-h544-l90-rj')
    )

    // Overseas hostnames are proxied even if source was converted to tx/wy
    assert.equal(shouldProxyCoverUrl('https://i.ytimg.com/vi/xyz/hqdefault.jpg', 'tx'), true)
    assert.equal(shouldProxyCoverUrl('https://cdn-images.dzcdn.net/images/cover/123/500x500.jpg', 'wy'), true)

    // Domestic direct sources & domains remain direct
    assert.equal(shouldProxyCoverUrl('https://y.gtimg.cn/music/photo_new/T002R300x300M000abc.jpg', 'tx'), false)
    assert.equal(
      toProxiedCoverUrl('https://p1.music.126.net/abc/123.jpg', 'wy'),
      'https://p1.music.126.net/abc/123.jpg'
    )

    // Disabling proxy.cover.auto turns off cover proxying immediately
    g.lx = { config: { 'proxy.cover.auto': false } }
    assert.equal(shouldProxyCoverUrl('https://lh3.googleusercontent.com/abc', 'ytm'), false)
    assert.equal(
      toProxiedCoverUrl('https://lh3.googleusercontent.com/abc', 'ytm'),
      'https://lh3.googleusercontent.com/abc'
    )
  } finally {
    g.lx = prevLx
  }
})

test('rewriteDiscoverCovers rewrites overseas covers without mutating cached objects', () => {
  const g = global as any
  const prevLx = g.lx
  try {
    g.lx = { config: { 'proxy.cover.auto': true } }
    const cached = {
      playlists: [
        { id: '1', source: 'ytm', img: 'https://lh3.googleusercontent.com/cover1' },
        { id: '2', source: 'tx', img: 'https://y.gtimg.cn/cover2.jpg' },
      ],
    }

    const rewritten = rewriteDiscoverCovers(cached)
    assert.equal(
      rewritten.playlists[0].img,
      '/api/music/cover?url=' + encodeURIComponent('https://lh3.googleusercontent.com/cover1')
    )
    assert.equal(rewritten.playlists[1].img, 'https://y.gtimg.cn/cover2.jpg')
    // Original cached object must remain untouched
    assert.equal(cached.playlists[0].img, 'https://lh3.googleusercontent.com/cover1')
  } finally {
    g.lx = prevLx
  }
})
