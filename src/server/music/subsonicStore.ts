import fs from 'node:fs'
import path from 'node:path'
import crypto from 'node:crypto'

export interface SubsonicFileData {
  meta?: any
  scrobbles?: any[]
  playqueue?: any
  bookmarks?: any[]
  preferences?: { addToDefaultList: boolean }
  localState?: { playlists: Record<string, any>; starred: Record<string, string> }
  localRegistry?: { tracks: Record<string, any> }
}

const locks = new Map<string, Promise<unknown>>()

export function userDirPath(user: string): string {
  const { getUserDirname } = require('@/user')
  return path.join(global.lx.userPath, getUserDirname(user))
}

export function subsonicFilePath(user: string): string {
  return path.join(userDirPath(user), 'subsonic.json')
}

export function readSubsonicDataFromDir(dir: string): SubsonicFileData {
  const file = path.join(dir, 'subsonic.json')
  try {
    const parsed = JSON.parse(fs.readFileSync(file, 'utf8'))
    return parsed && typeof parsed === 'object' && !Array.isArray(parsed) ? parsed : {}
  } catch (err: any) {
    if (err?.code === 'ENOENT') return {}
    throw err
  }
}

export function readSubsonicData(user: string): SubsonicFileData {
  return readSubsonicDataFromDir(userDirPath(user))
}

export function writeSubsonicDataToDir(dir: string, data: SubsonicFileData): void {
  const file = path.join(dir, 'subsonic.json')
  fs.mkdirSync(dir, { recursive: true })
  const tmp = `${file}.${crypto.randomUUID()}.tmp`
  fs.writeFileSync(tmp, JSON.stringify(data), 'utf8')
  fs.renameSync(tmp, file)
}

export function writeSubsonicData(user: string, data: SubsonicFileData): void {
  writeSubsonicDataToDir(userDirPath(user), data)
}

export function withSubsonicLock<T>(user: string, task: () => Promise<T>): Promise<T> {
  const prev = locks.get(user) ?? Promise.resolve()
  const run = (): Promise<T> => task()
  const next = prev.then(run, run)
  const tail = next.then(() => undefined, () => undefined)
  locks.set(user, tail)
  tail.then(() => {
    if (locks.get(user) === tail) locks.delete(user)
  })
  return next
}

export function updateSubsonicField<K extends keyof SubsonicFileData>(
  user: string,
  key: K,
  value: SubsonicFileData[K],
): void {
  const data = readSubsonicData(user)
  data[key] = value
  writeSubsonicData(user, data)
}
