/**
 * 统一本地文件变更事件总线（Domain File Mutation Bus）。
 *
 * 所有本地音频/歌词文件的移动、重命名、洗版替换、删除与根路径切换入口均通过
 * emitFileMutation() 广播标准化事件，由 Subsonic、OpenList、WebDAV 等下游订阅者
 * 统一消费，避免在每个业务路由中散落重复联动逻辑或双云端漏通知。
 */

export type FileMutationKind = 'moved' | 'replaced' | 'deleted' | 'location_switched'
export type FileMutationFolder = 'cache' | 'music' | 'custom'

export interface FileMutationItem {
  oldFilename?: string
  newFilename?: string
  oldLocalPath?: string
  newLocalPath?: string
  oldSubPath?: string
  newSubPath?: string
  contentChanged?: boolean
  isLyric?: boolean
}

export interface FileMutationEvent {
  kind: FileMutationKind
  username: string
  folder: FileMutationFolder
  /** 对应根目录的物理路径（如 music/<user>、cache/<user> 或 customMusicDir） */
  dir: string
  /** 可选：跨目录/跨根位置移动时的目标目录物理路径 */
  targetDir?: string
  targetFolder?: FileMutationFolder
  /** 发起来源，供订阅者按需避免自触发循环（如 'openlistRenameSync'） */
  source?: string
  items: FileMutationItem[]
}

export type FileMutationListener = (event: FileMutationEvent) => void | Promise<void>

const listeners = new Set<FileMutationListener>()

export const onFileMutation = (listener: FileMutationListener): (() => void) => {
  listeners.add(listener)
  return () => {
    listeners.delete(listener)
  }
}

export const emitFileMutation = (event: FileMutationEvent): void => {
  if (!event || !Array.isArray(event.items) || event.items.length === 0) return
  for (const listener of Array.from(listeners)) {
    try {
      const ret = listener(event)
      if (ret && typeof (ret as Promise<void>).catch === 'function') {
        ;(ret as Promise<void>).catch(err => {
          console.error(`[FileMutationBus] async listener error (${event.kind}/${event.source || 'unknown'}):`, err?.message || err)
        })
      }
    } catch (err: any) {
      console.error(`[FileMutationBus] listener error (${event.kind}/${event.source || 'unknown'}):`, err?.message || err)
    }
  }
}

export const clearFileMutationListeners = (): void => {
  listeners.clear()
}
