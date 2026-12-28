// 插件宿主共享同一个 libmpv 实例：多个常驻插件页（iframe 会话）同时存活时，
// 必须跨组件串行化播放器操作，并明确记录当前原生媒体由哪个插件页持有。
let ownerId = ''
let ownerSeq = 0
let queue: Promise<unknown> = Promise.resolve()

export function nextPluginPlaybackOwnerId(): string {
  ownerSeq += 1
  return `plugin-view-${ownerSeq}`
}

/** 跨插件页串行执行原生播放器相关操作（激活/挂起/切换媒体）。 */
export function runPluginPlaybackOp<T>(operation: () => Promise<T> | T): Promise<T> {
  const task = queue.then(operation, operation)
  queue = task.then(
    () => undefined,
    () => undefined,
  )
  return task
}

export function claimPluginPlaybackOwner(id: string): void {
  ownerId = id
}

export function releasePluginPlaybackOwner(id: string): void {
  if (ownerId === id) ownerId = ''
}

export function isPluginPlaybackOwner(id: string): boolean {
  return ownerId === id
}

export function currentPluginPlaybackOwner(): string {
  return ownerId
}
