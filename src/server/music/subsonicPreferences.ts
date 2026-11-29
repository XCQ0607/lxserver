import { readSubsonicData, withSubsonicLock, writeSubsonicData } from './subsonicStore'

export interface SubsonicPreferences {
  addToDefaultList: boolean
}

export function readSubsonicPreferences(user: string): SubsonicPreferences {
  try {
    const data = readSubsonicData(user)
    return { addToDefaultList: data.preferences?.addToDefaultList === true }
  } catch {
    console.warn('[Subsonic设置] 用户设置无法读取，播放加入默认列表暂按关闭处理:', user)
    return { addToDefaultList: false }
  }
}

export function saveSubsonicPreferences(user: string, value: unknown): SubsonicPreferences {
  if (typeof value !== 'boolean') throw new Error('addToDefaultList must be boolean')
  const prefs: SubsonicPreferences = { addToDefaultList: value }
  const data = readSubsonicData(user)
  data.preferences = prefs
  writeSubsonicData(user, data)
  return prefs
}
