
import { httpFetch } from '../../../request'
import { zzcSign } from './crypto'

export const signRequest = async(data) => {
  // console.log(data)
  const sign = await zzcSign(JSON.stringify(data))
  // console.log('sign', sign)
  const hosts = ['u.y.qq.com', 'u6.y.qq.com']
  let lastRes = null
  let lastErr = null
  for (const host of hosts) {
    try {
      const res = await httpFetch(`https://${host}/cgi-bin/musics.fcg?sign=${sign}`, {
        method: 'post',
        headers: {
          'User-Agent': 'QQMusic 14090508(android 12)',
        },
        body: data,
      }).promise
      if (res?.body && res.body.code === 0) return res
      lastRes = res
    } catch (err) {
      lastErr = err
    }
  }
  if (lastRes) return lastRes
  throw lastErr || new Error('tx signRequest failed')
}
