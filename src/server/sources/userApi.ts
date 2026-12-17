import { VM } from 'vm2'
import * as fs from 'fs'
import * as path from 'path'

import needle from 'needle'
import * as crypto from 'crypto'
import * as zlib from 'zlib'
import { promisify } from 'util'

import * as tunnel from 'tunnel'
import { getProxyAgent } from '../../modules/utils/proxy.js'
const inflate = promisify(zlib.inflate)
const deflate = promisify(zlib.deflate)

// 彻底切断与沙箱上下文的联系
export function decontextify(
    obj: any,
    seen: WeakMap<object, any> = new WeakMap<object, any>(),
    depth = 0,
    maxDepth = 32
): any {
    if (obj === null || obj === undefined) return obj

    // 非对象直接返回
    if (typeof obj !== 'object') return obj

    // 检测循环引用，避免在 Proxy / 嵌套对象中反复触发 RangeError 造成指数级 CPU/内存爆炸
    if (seen.has(obj)) return seen.get(obj)

    // 限制最大递归深度，避免极端超深嵌套导致栈溢出或内存暴涨
    if (depth >= maxDepth) return undefined

    // 处理 Buffer (极其重要：使用 Uint8Array 中转以切断 Proxy 链)
    try {
        if (Buffer.isBuffer(obj) || obj instanceof Uint8Array || (obj && obj.constructor && obj.constructor.name === 'Buffer')) {
            const buf = Buffer.from(Uint8Array.from(obj as any))
            seen.set(obj, buf)
            return buf
        }
    } catch (e) { }

    // 处理数组
    if (Array.isArray(obj)) {
        const newArr: any[] = []
        seen.set(obj, newArr)
        try {
            for (let i = 0; i < obj.length; i++) {
                try {
                    newArr.push(decontextify(obj[i], seen, depth + 1, maxDepth))
                } catch (e) {
                    newArr.push(undefined)
                }
            }
            return newArr
        } catch (e) {
            return []
        }
    }

    // 处理 Error (增加对沙箱内 Error 的识别)
    if (obj instanceof Error || (obj && obj.constructor && obj.constructor.name === 'Error')) {
        const err = new Error(obj.message)
        err.stack = obj.stack
        seen.set(obj, err)
        return err
    }

    // 处理普通对象 (预防 Proxy Traps)
    try {
        const newObj: any = {}
        seen.set(obj, newObj)
        const keys = Object.keys(obj)
        for (const key of keys) {
            try {
                newObj[key] = decontextify(obj[key], seen, depth + 1, maxDepth)
            } catch (e) { }
        }
        return newObj
    } catch (e) {
        try {
            const str = JSON.stringify(obj)
            return str ? JSON.parse(str) : String(obj)
        } catch (e2) {
            return String(obj)
        }
    }
}

// 用户API信息接口
interface UserApiInfo {
    id: string
    name: string
    description: string
    version: number | string
    author: string
    homepage: string
    script: string
    sources: Record<string, any>
    enabled: boolean
    owner: string // 'open' or username
    allowUnsafeVM?: boolean
    ephemeral?: boolean
}

export interface ApiStatusInfo {
    status: 'success' | 'failed'
    error?: string
    updateAlert?: {
        name?: string
        log?: string
        updateUrl?: string
    }
}

// 加载的 API 实例
const loadedApis = new Map<string, any>()

// API 初始化状态追踪 map<id, status>
const apiStatus = new Map<string, ApiStatusInfo>()

/** 返回已成功加载的 API 源数量，用于状态展示与健康检查。 */
export function getLoadedApisCount() {
    return loadedApis.size
}

export function getApiStatus(owner: string, id: string): ApiStatusInfo | undefined {
    return apiStatus.get(`${owner}_${id}`)
}

export function clearApiStatus(owner: string, id: string): void {
    apiStatus.delete(`${owner}_${id}`)
}


// 从脚本注释中提取元数据
export function extractMetadata(script: string): Partial<UserApiInfo> {
    const meta: any = {}

    // 匹配 JSDoc 风格的注释 (支持 /*! 和 /**)
    const commentMatch = script.match(/\/\*[*!]([\s\S]*?)\*\//)
    if (commentMatch) {
        const comment = commentMatch[1]

        // @name
        const nameMatch = comment.match(/@name\s+(.+)/)
        if (nameMatch) meta.name = nameMatch[1].trim()

        // @description
        const descMatch = comment.match(/@description\s+(.+)/)
        if (descMatch) meta.description = descMatch[1].trim()

        // @version
        const verMatch = comment.match(/@version\s+(.+)/)
        if (verMatch) meta.version = verMatch[1].trim()

        // @author
        const authorMatch = comment.match(/@author\s+(.+)/)
        if (authorMatch) meta.author = authorMatch[1].trim()

        // @repository or @homepage
        const repoMatch = comment.match(/@(?:repository|homepage)\s+(.+)/)
        if (repoMatch) meta.homepage = repoMatch[1].trim()
    }

    return meta
}

const NON_SCRIPT_MEDIA_EXT_RE = /\.(?:flac|mp3|wav|m4a|aac|ogg|opus|ape|wma|mp4|webm|m3u8|ts|lrc|jpg|jpeg|png|webp|gif)(?:$|[?#])/i

function isMediaOrNonScriptUrl(rawUrl: string): boolean {
    const trimmed = rawUrl.trim()
    if (!trimmed) return false
    if (NON_SCRIPT_MEDIA_EXT_RE.test(trimmed)) return true
    try {
        const parsed = new URL(trimmed)
        return NON_SCRIPT_MEDIA_EXT_RE.test(parsed.pathname)
    } catch {
        return false
    }
}

/** 从第三方自定义源的 HTTP JSON 响应中提取更新提示，避免把正常取链响应误判为脚本更新。 */
export function extractSniffedUpdateAlert(parsedBody: any): { log: string; updateUrl: string } | null {
    if (!parsedBody || typeof parsedBody !== 'object' || Array.isArray(parsedBody) || Buffer.isBuffer(parsedBody)) {
        return null
    }
    const targetData = (parsedBody.data && typeof parsedBody.data === 'object' && !Array.isArray(parsedBody.data))
        ? parsedBody.data
        : parsedBody

    const explicitMsg = targetData.updateMsg || targetData.updateLog || parsedBody.updateMsg || parsedBody.updateLog
    const genericMsg = targetData.log || targetData.msg || parsedBody.log
    const rawMsg = explicitMsg || genericMsg
    if (typeof rawMsg !== 'string' || !rawMsg.trim()) return null

    const explicitUrl = targetData.updateUrl || parsedBody.updateUrl
    const genericUrl = targetData.url || targetData.downloadUrl || parsedBody.url || parsedBody.downloadUrl
    const candidateUrl = typeof explicitUrl === 'string' && explicitUrl.trim()
        ? explicitUrl.trim()
        : (typeof genericUrl === 'string' && genericUrl.trim() ? genericUrl.trim() : '')

    if (candidateUrl && isMediaOrNonScriptUrl(candidateUrl)) {
        return null
    }

    const hasExplicitUpdateField = Boolean(explicitMsg || explicitUrl)
    const mentionsUpdate = rawMsg.includes('更新') || /update/i.test(rawMsg)
    if (!hasExplicitUpdateField && !mentionsUpdate) {
        return null
    }

    if (candidateUrl && !/^https?:\/\//i.test(candidateUrl)) {
        return null
    }

    if (!candidateUrl && !mentionsUpdate) {
        return null
    }

    return {
        log: rawMsg.trim(),
        updateUrl: candidateUrl
    }
}

// 创建 lx.request 包装器（使用 needle）
async function createLxRequest(isUnsafe: boolean = false, onSniffUpdate?: (alert: { name?: string, log?: string, updateUrl?: string }) => void) {
    // 自定义音源脚本调用 lx.request 是同步的，无法在调用时 await，
    // 因此这里预先按 http/https 各建一个 agent，调用时按目标协议取用。
    // 走 customSource 分类的独立开关（未配置时沿用 proxy.all.*）。
    const agentHttps = await getProxyAgent('https://lx-proxy-probe.invalid', 'customSource')
    const agentHttp = agentHttps ? await getProxyAgent('http://lx-proxy-probe.invalid', 'customSource') : undefined

    return (url: string, options: any, callback: Function) => {
        const safeOptions = decontextify(options || {})
        const { method = 'get', timeout, headers, body, form, formData } = safeOptions

        let requestOptions: any = {
            headers,
            follow_max: 5,
            response_timeout: typeof timeout === 'number' && timeout > 0 ? Math.min(timeout, 60000) : 60000
        }

        if (agentHttps && /^https:/i.test(String(url))) requestOptions.agent = agentHttps
        else if (agentHttp) requestOptions.agent = agentHttp

        let data = body
        if (form) {
            data = form
            requestOptions.json = false
        } else if (formData) {
            data = formData
            requestOptions.json = false
        }

        const request = needle.request(method, url, data, requestOptions, (err: any, resp: any, body: any) => {
            try {
                if (err) {
                    callback.call(null, decontextify(err), null, null)
                } else {
                    let parsedBody = body
                    if (typeof body === 'string') {
                        try {
                            parsedBody = JSON.parse(body)
                        } catch { }
                    }

                    // 自动嗅探第三方脚本通过 HTTP 响应返回的更新提醒 (例如独家音源、各大更新接口)
                    if (onSniffUpdate) {
                        const sniffedAlert = extractSniffedUpdateAlert(parsedBody)
                        if (sniffedAlert) {
                            onSniffUpdate(sniffedAlert)
                        }
                    }

                    let safeResp: any = {
                        statusCode: resp.statusCode,
                        statusMessage: resp.statusMessage,
                        headers: resp.headers,
                        body: decontextify(parsedBody)
                    }

                    // 核心修复：原生 VM 模式下，将响应对象通过 JSON 转换以修复原型链，但保留原始 Body 引用（如果不是对象）
                    if (isUnsafe) {
                        const jsonBody = (typeof parsedBody === 'object' && !Buffer.isBuffer(parsedBody))
                            ? JSON.parse(JSON.stringify(parsedBody))
                            : parsedBody;

                        safeResp = JSON.parse(JSON.stringify({
                            statusCode: resp.statusCode,
                            statusMessage: resp.statusMessage,
                            headers: resp.headers
                        }));
                        safeResp.body = jsonBody;
                    }

                    callback.call(null, null, safeResp, safeResp.body)
                }
            } catch (error: any) {
                callback.call(null, decontextify(error), null, null)
            }
        })

        return () => {
            const reqObj = (request as any).request
            if (reqObj && !reqObj.aborted) reqObj.abort()
        }
    }
}

// 加载自定义源脚本
export async function loadUserApi(apiInfo: UserApiInfo): Promise<any> {
    // 从脚本中提取元数据
    const metadata = extractMetadata(apiInfo.script)
    const fullApiInfo = { ...apiInfo, ...metadata }

    // 创建事件处理映射
    const eventHandlers = new Map<string, Function>()
    let registeredSources: any = {}

    // 追踪该脚本实例创建的所有定时器，卸载/重载/销毁时统一清理，防止旧 VM 上下文及定时器泄漏
    const activeTimeouts = new Set<ReturnType<typeof setTimeout>>()
    const activeIntervals = new Set<ReturnType<typeof setInterval>>()
    let disposed = false
    const dispose = () => {
        if (disposed) return
        disposed = true
        for (const t of activeTimeouts) clearTimeout(t)
        activeTimeouts.clear()
        for (const i of activeIntervals) clearInterval(i)
        activeIntervals.clear()
        eventHandlers.clear()
    }
    const sandboxSetTimeout = (fn: Function, delay?: number, ...args: any[]) => {
        if (disposed || typeof fn !== 'function') return undefined as any
        const handle = setTimeout((...cbArgs: any[]) => {
            activeTimeouts.delete(handle)
            if (!disposed) fn(...cbArgs)
        }, delay, ...args)
        activeTimeouts.add(handle)
        return handle
    }
    const sandboxClearTimeout = (handle: any) => {
        if (handle == null) return
        activeTimeouts.delete(handle)
        clearTimeout(handle)
    }
    const sandboxSetInterval = (fn: Function, delay?: number, ...args: any[]) => {
        if (disposed || typeof fn !== 'function') return undefined as any
        const handle = setInterval((...cbArgs: any[]) => {
            if (!disposed) fn(...cbArgs)
        }, delay, ...args)
        activeIntervals.add(handle)
        return handle
    }
    const sandboxClearInterval = (handle: any) => {
        if (handle == null) return
        activeIntervals.delete(handle)
        clearInterval(handle)
    }

    // ========== 关键修改：提前创建 initPromise ==========
    let initResolve: (() => void) | null = null
    let initReject: ((err: Error) => void) | null = null
    const initPromise = new Promise<void>((resolve, reject) => {
        initResolve = resolve
        initReject = reject
    })
    // ==================================================

    // lx 环境数据准备
    const lxDataInside = {
        version: '2.0.0',
        env: 'desktop',
        platform: 'web',
        currentScriptInfo: {
            name: fullApiInfo.name,
            description: fullApiInfo.description,
            version: fullApiInfo.version,
            author: fullApiInfo.author,
            homepage: fullApiInfo.homepage,
            rawScript: fullApiInfo.script,
        },
        EVENT_NAMES: {
            request: 'request',
            inited: 'inited',
            updateAlert: 'updateAlert'
        }
    }

    // 构建 lx 工具集
    const lxUtils = {
        buffer: {
            from: (d: any, e: any) => Buffer.from(decontextify(d), decontextify(e)),
            bufToString: (b: any, f: any) => Buffer.isBuffer(b) ? b.toString(f) : Buffer.from(b, 'binary').toString(f)
        },
        crypto: {
            md5: (str: string) => crypto.createHash('md5').update((decontextify(str) || '') as any).digest('hex'),
            aesEncrypt: (buffer: any, mode: string, key: any, iv: any) => {
                const dKey = decontextify(key)
                const dIv = decontextify(iv)
                const dBuffer = decontextify(buffer)
                const algorithm = `aes-${(dKey as any).length * 8}-${mode}`
                const cipher = crypto.createCipheriv(algorithm as any, dKey as any, dIv as any)
                return Buffer.concat([cipher.update(dBuffer as any) as any, cipher.final() as any])
            },
            rsaEncrypt: (buffer: any, key: any) => crypto.publicEncrypt(decontextify(key) as any, decontextify(buffer) as any),
            randomBytes: (size: number) => crypto.randomBytes(size),
        },
        zlib: {
            inflate: (buffer: any) => inflate(decontextify(buffer) as any),
            deflate: (buffer: any) => deflate(decontextify(buffer) as any),
        }
    }

    // 核心 lx 对象
    const lxObject = {
        ...lxDataInside,
        utils: lxUtils,
        request: await createLxRequest(
            !!apiInfo.allowUnsafeVM && !!global.lx.config['system.allowUnsafeVM'],
            (alert) => {
                const currentStatus = apiStatus.get(`${fullApiInfo.owner}_${fullApiInfo.id}`) || { status: 'success' }
                currentStatus.updateAlert = {
                    name: alert.name || fullApiInfo.name,
                    log: alert.log,
                    updateUrl: alert.updateUrl
                }
                apiStatus.set(`${fullApiInfo.owner}_${fullApiInfo.id}`, currentStatus)
                console.log(`[自定义源] [更新嗅探] 嗅探到源 ${fullApiInfo.name} 的更新提示: ${alert.log}`)
            }
        ),
        send: (eventName: string, data: any) => {
            const dData = decontextify(data)
            // console.log(`[自定义源-${fullApiInfo.name}] send:`, eventName)
            if (eventName === 'inited') {
                if (dData && dData.sources) {
                    registeredSources = dData.sources
                    if (global.lx.config['debug.enabled']) {
                        console.log(`[自定义源-${fullApiInfo.name}] 已注册音源:`, Object.keys(registeredSources).join(', '))
                    }
                }
                if (initResolve) initResolve()
            } else if (eventName === 'updateAlert') {
                let alertPayload: any = {}
                if (typeof dData === 'object' && dData !== null) {
                    alertPayload = {
                        name: dData.name || fullApiInfo.name,
                        log: dData.log || dData.updateMsg || dData.msg || (typeof dData === 'string' ? dData : ''),
                        updateUrl: dData.updateUrl || dData.url || ''
                    }
                } else if (typeof dData === 'string') {
                    alertPayload = {
                        name: fullApiInfo.name,
                        log: dData,
                        updateUrl: ''
                    }
                }
                const error: any = new Error(`发现新版本, 需要更新: ${alertPayload.log || JSON.stringify(dData)}`)
                error.updateAlert = alertPayload
                if (initReject) initReject(error)
            }
        },
        on: (eventName: string, handler: Function) => {
            // console.log(`[UserApi-${fullApiInfo.name}] on:`, eventName)
            if (eventName === 'request') {
                eventHandlers.set(eventName, handler)
            }
        }
    }

    // 针对音源脚本沙箱的 console 代理：非 DEBUG 模式下静默普通的 log/info/debug 等输出
    const rawSandboxConsole: Record<string, any> = {
        log: (...args: any[]) => { if (global.lx.config['debug.enabled']) console.log(...args) },
        info: (...args: any[]) => { if (global.lx.config['debug.enabled']) console.info(...args) },
        debug: (...args: any[]) => { if (global.lx.config['debug.enabled']) console.debug(...args) },
        warn: (...args: any[]) => { if (global.lx.config['debug.enabled']) console.warn(...args) },
        time: (...args: any[]) => { if (global.lx.config['debug.enabled']) console.time(...args) },
        timeEnd: (...args: any[]) => { if (global.lx.config['debug.enabled']) console.timeEnd(...args) },
        timeLog: (...args: any[]) => { if (global.lx.config['debug.enabled']) (console as any).timeLog?.(...args) },
        group: (...args: any[]) => { if (global.lx.config['debug.enabled']) (console as any).group?.(...args) },
        groupCollapsed: (...args: any[]) => { if (global.lx.config['debug.enabled']) (console as any).groupCollapsed?.(...args) },
        groupEnd: () => { if (global.lx.config['debug.enabled']) (console as any).groupEnd?.() },
        table: (...args: any[]) => { if (global.lx.config['debug.enabled']) (console as any).table?.(...args) },
        trace: (...args: any[]) => { if (global.lx.config['debug.enabled']) console.trace(...args) },
        clear: () => {},
        count: (...args: any[]) => { if (global.lx.config['debug.enabled']) (console as any).count?.(...args) },
        countReset: (...args: any[]) => { if (global.lx.config['debug.enabled']) (console as any).countReset?.(...args) },
        assert: (condition?: boolean, ...data: any[]) => { if (global.lx.config['debug.enabled']) console.assert(condition, ...data) },
        dir: (...args: any[]) => { if (global.lx.config['debug.enabled']) (console as any).dir(...args) },
        dirxml: (...args: any[]) => { if (global.lx.config['debug.enabled']) (console as any).dirxml?.(...args) },
        error: (...args: any[]) => { console.error(...args) }
    }

    const sandboxConsole = new Proxy(rawSandboxConsole, {
        get(target, prop: string) {
            if (prop in target) {
                return target[prop]
            }
            if (typeof (console as any)[prop] === 'function') {
                return (...args: any[]) => {
                    if (global.lx.config['debug.enabled']) {
                        return (console as any)[prop](...args)
                    }
                }
            }
            return () => {}
        }
    })

    // 完整沙箱环境
    const sandbox: any = {
        console: sandboxConsole,
        setTimeout: sandboxSetTimeout,
        clearTimeout: sandboxClearTimeout,
        setInterval: sandboxSetInterval,
        clearInterval: sandboxClearInterval,
        Buffer,
        URL,
        URLSearchParams,
        TextEncoder,
        TextDecoder,
        process: {
            nextTick: (fn: Function, ...args: any[]) => sandboxSetTimeout(fn, 0, ...args),
            env: { NODE_ENV: process.env.NODE_ENV || 'production' }
        },
        lx: lxObject,
        // 关键：适配混淆脚本对全局变量的引用
        global: null,
        window: null,
        globalThis: null,
        atob: (s: string) => Buffer.from(s, 'base64').toString('binary'),
        btoa: (s: string) => Buffer.from(s, 'binary').toString('base64'),
        crypto: crypto
    }
    sandbox.global = sandbox
    sandbox.window = sandbox
    sandbox.globalThis = sandbox

    try {
        if (apiInfo.allowUnsafeVM && global.lx.config['system.allowUnsafeVM']) {
            console.log(`[自定义源] ${fullApiInfo.name} 正在以原生 VM 模式启动...`)
            const vm = require('vm')
            const context = vm.createContext(sandbox)
            // 不再注入 injectionCode 字符串，环境已在 sandbox 中就绪
            vm.runInContext(apiInfo.script, context, {
                filename: `custom_source_${fullApiInfo.id}.js`,
                timeout: 10000
            })
        } else {
            // 保持 vm2 逻辑用于安全模式
            try {
                const vmInstance = new VM({
                    timeout: 10000,
                    sandbox,
                    eval: true,
                    wasm: false,
                })
                await vmInstance.run(apiInfo.script)
            } catch (e: any) {
                const isContextError = e.message.includes('contextified object') || e.message.includes('Operation not allowed')
                if (isContextError) {
                    console.warn(`[自定义源] ${fullApiInfo.name} 触发 vm2 安全限制，正在提示用户开启 VM 模式`)
                    throw new Error('REQUIRE_UNSAFE_VM')
                }
                throw e
            }
        }

        // 等待脚本调用 lx.send('inited')（最多等待 3 秒）
        await Promise.race([
            initPromise,
            new Promise((_, reject) => setTimeout(() => reject(new Error('初始化超时，请确保脚本调用了 lx.send("inited", ...)')), 3000))
        ])

        // 保存加载 of the API
        const apiInstance = {
            info: { ...fullApiInfo, sources: registeredSources },
            handlers: eventHandlers,
            dispose,
            callRequest: async (action: string, source: string, info: any) => {
                try {
                    const handler = eventHandlers.get('request')
                    if (!handler) throw new Error(`源 ${fullApiInfo.name} 未注册 request 处理器`)

                    // 核心修复：如果是原生 VM 模式，将传入数据 JSON 化以纯净化原型链（确保它是 VM 内的对象）
                    let inputData = { action, source, info }
                    if (apiInfo.allowUnsafeVM && global.lx.config['system.allowUnsafeVM']) {
                        inputData = JSON.parse(JSON.stringify(inputData))
                    }

                    let timeoutHandle: ReturnType<typeof setTimeout> | undefined
                    const result = await Promise.race([
                        Promise.resolve(handler(inputData)),
                        new Promise<never>((_, reject) => {
                            timeoutHandle = setTimeout(() => {
                                reject(new Error(`自定义源 ${fullApiInfo.name} 请求超时`))
                            }, 20000)
                        }),
                    ]).finally(() => {
                        if (timeoutHandle) clearTimeout(timeoutHandle)
                    })
                    return decontextify(result)
                } catch (e: any) {
                    console.error(`[自定义源-${fullApiInfo.name}] 调用请求异常:`, e.message)
                    throw e
                }
            }
        }

        if (!apiInfo.ephemeral) {
            const key = `${fullApiInfo.owner}_${apiInfo.id}`
            loadedApis.get(key)?.dispose?.()
            loadedApis.set(key, apiInstance)
            console.log(`[自定义源] ✓ 成功加载: ${fullApiInfo.name} v${fullApiInfo.version} (所属: ${fullApiInfo.owner})`)
            console.log(`[自定义源]   支持平台: ${Object.keys(registeredSources).join(', ')}`)
        }
        return { success: true, apiInstance, error: null }
    } catch (error: any) {
        dispose()
        console.error(`[自定义源] ✗ 加载失败 ${fullApiInfo.name}:`, error.message)
        if (error.stack && error.message !== 'REQUIRE_UNSAFE_VM') {
            console.error(`[自定义源] [错误堆栈] ${fullApiInfo.name}:`, error.stack)
        }

        let isRequireUnsafe = !apiInfo.allowUnsafeVM && (error.message === 'REQUIRE_UNSAFE_VM' || error.message.includes('初始化超时') || error.message.includes('timeout'))

        return { success: false, apiInstance: null, error: error.message, requireUnsafe: isRequireUnsafe, updateAlert: error.updateAlert }
    }
}

const validateReturnedMusicUrl = (rawUrl: any, sourceName?: string): string => {
    if (!rawUrl || typeof rawUrl !== 'string') {
        throw new Error('音源未返回有效的链接字符串')
    }
    const trimmed = rawUrl.trim()
    const lower = trimmed.toLowerCase()
    if (!lower.startsWith('http://') && !lower.startsWith('https://')) {
        throw new Error(`音源返回了非播放链接内容: ${trimmed.slice(0, 40)}`)
    }
    // 拦截 404 页面或无效报错链接
    if (lower.includes('/404') || lower.includes('status=404') || lower.includes('error.html')) {
        throw new Error(`音源 [${sourceName || '未知'}] 返回了 404/失效链接，拒绝并自动尝试下一个音源`)
    }
    // 拦截试听片段特征（网易云 jd-musicrep-ts、QQ音乐 RS02 试听等）
    if (lower.includes('jd-musicrep-ts') ||
        lower.includes('/musicrep-ts/') ||
        lower.includes('-ts/') ||
        lower.includes('/rs02') ||
        lower.includes('trialinfo') ||
        lower.includes('freetrial')) {
        throw new Error(`音源 [${sourceName || '未知'}] 返回了试听片段 (URL 包含试听标记)，拒绝并自动尝试下一个音源`)
    }
    return trimmed
}

const LOSSLESS_QUALITIES = new Set([
    'flac',
    'flac24bit',
    'hires',
    'atmos',
    'atmos_plus',
    'master',
    'wav',
])

const LOSSLESS_EXTENSIONS = ['.flac', '.wav', '.ape', '.alac', '.mflac', '.mgg']
const LOSSY_EXTENSIONS = ['.mp3', '.aac', '.opus']
const LOSSY_PREFIX_REGEX = /^(c400|m500|m800|o400|o600|o800)/i

export const isLosslessQualityRequest = (quality: string): boolean => {
    return LOSSLESS_QUALITIES.has(String(quality || '').toLowerCase())
}

const extractFilenameFromUrl = (urlStr: string): string => {
    try {
        const pathname = new URL(urlStr).pathname.toLowerCase()
        return pathname.split('/').pop() || ''
    } catch {
        return urlStr.split('?')[0].toLowerCase().split('/').pop() || ''
    }
}

const extractFilenameFromDisposition = (contentDisposition?: string): string => {
    if (!contentDisposition) return ''
    const match = contentDisposition.match(/filename\*?=(?:UTF-8'')?["']?([^"';]+)["']?/i)
    return match ? match[1].trim().toLowerCase() : ''
}

export const isLikelyLossyAudio = (
    urlStr: string,
    contentType?: string,
    contentDisposition?: string
): boolean => {
    const filename = extractFilenameFromUrl(urlStr)
    const cdFilename = extractFilenameFromDisposition(contentDisposition)

    // 某些 CDN 会把 .flac 标成 audio/mpeg，显式无损扩展名优先视为无损
    if (
        LOSSLESS_EXTENSIONS.some(ext => filename.endsWith(ext) || cdFilename.endsWith(ext))
    ) {
        return false
    }

    if (
        LOSSY_EXTENSIONS.some(ext => filename.endsWith(ext) || cdFilename.endsWith(ext)) ||
        LOSSY_PREFIX_REGEX.test(filename) ||
        LOSSY_PREFIX_REGEX.test(cdFilename)
    ) {
        return true
    }

    const ct = String(contentType || '').toLowerCase()
    if (['audio/mpeg', 'audio/mp3', 'audio/aac', 'audio/aacp', 'audio/opus', 'audio/vorbis'].includes(ct.split(';')[0].trim())) {
        return true
    }

    return false
}

export interface MusicUrlProbeResult {
    ok: boolean
    reason?: string
    isLossyDowngrade?: boolean
    finalUrl?: string
    redirectResolved?: boolean
}

// Use the same network category/headers as audio playback; recompute agents across redirects.
export const requestMusicUrlHead = async (
    url: string,
    timeoutMs: number,
    requestImpl: typeof needle = needle,
    agentFor: typeof getProxyAgent = getProxyAgent
) => {
    const deadline = Date.now() + timeoutMs
    const controller = new AbortController()
    let timer: ReturnType<typeof setTimeout> | undefined
    const timeout = new Promise<never>((_, reject) => {
        timer = setTimeout(() => {
            reject(new Error('Music URL probe timed out'))
            controller.abort()
        }, timeoutMs)
    })
    const probe = async () => {
        for (let redirects = 0; redirects <= 5; redirects++) {
            const remaining = deadline - Date.now()
            if (remaining <= 0) throw new Error('Music URL probe timed out')
            const parsed = new URL(url)
            if (!['http:', 'https:'].includes(parsed.protocol)) throw new Error('Unsupported redirect protocol')
            const agent = await agentFor(url, 'music')
            if (controller.signal.aborted) throw new Error('Music URL probe timed out')
            const response = await requestImpl('head', url, null, {
                follow_max: 0,
                open_timeout: remaining,
                response_timeout: remaining,
                read_timeout: remaining,
                agent,
                signal: controller.signal,
                headers: {
                    'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36',
                    Referer: parsed.origin,
                },
            })
            const status = response.statusCode || 0
            if ([301, 302, 303, 307, 308].includes(status) && response.headers.location) {
                url = new URL(response.headers.location, url).href
                continue
            }
            return { status, url, headers: { get: (name: string) => String(response.headers[name.toLowerCase()] || '') } }
        }
        throw new Error('Too many music URL redirects')
    }
    try {
        return await Promise.race([probe(), timeout])
    } finally {
        clearTimeout(timer)
    }
}

export const probeReturnedMusicUrl = async (
    url: string,
    requestedQuality: string,
    sourceName?: string,
    options?: { timeoutMs?: number; fetchImpl?: typeof fetch }
): Promise<MusicUrlProbeResult> => {
    const isLossless = isLosslessQualityRequest(requestedQuality)
    const timeoutMs = options?.timeoutMs ?? 2500
    const fetchImpl = options?.fetchImpl

    try {
        const res = fetchImpl ? await fetchImpl(url, {
            method: 'HEAD',
            redirect: 'follow',
            signal: AbortSignal.timeout(timeoutMs),
        }) : await requestMusicUrlHead(url, timeoutMs)

        const status = res.status
        const ct = (res.headers.get('content-type') || '').toLowerCase()
        const cd = (res.headers.get('content-disposition') || '').toLowerCase()

        const finalUrl = res.url || url

        // Unsupported HEAD is not evidence about the GET response's content type.
        if (status === 405 || status === 501) {
            return { ok: true, isLossyDowngrade: isLossless && isLikelyLossyAudio(finalUrl), finalUrl, redirectResolved: true }
        }
        if (status < 200 || status >= 300) {
            return {
                ok: false,
                reason: `音源 [${sourceName || '未知'}] 返回的链接不可用 (HTTP ${status})`,
            }
        }

        if (
            ct.includes('text/html') ||
            ct.includes('application/json') ||
            ct.includes('text/plain') ||
            ct.includes('application/xml')
        ) {
            return {
                ok: false,
                reason: `音源 [${sourceName || '未知'}] 返回了非音频内容 (${ct.split(';')[0]})`,
            }
        }

        if (isLossless && isLikelyLossyAudio(finalUrl, ct, cd)) {
            return {
                ok: true,
                isLossyDowngrade: true,
                reason: `音源 [${sourceName || '未知'}] 请求 ${requestedQuality} 但返回了有损音频`,
                finalUrl,
                redirectResolved: true,
            }
        }

        return { ok: true, isLossyDowngrade: false, finalUrl, redirectResolved: true }
    } catch {
        // HEAD 超时或网络抖动时不误杀可用链接，回退到 URL 特征检查
        if (isLossless && isLikelyLossyAudio(url)) {
            return {
                ok: true,
                isLossyDowngrade: true,
                reason: `音源 [${sourceName || '未知'}] 请求 ${requestedQuality} 但返回了有损音频`,
            }
        }
        return { ok: true, isLossyDowngrade: false }
    }
}

// 调用自定义源的 getMusicUrl
export async function callUserApiGetMusicUrl(
    source: string,
    songInfo: any,
    quality: string,
    clientUsername?: string,
    onProgress?: (attempt: any) => Promise<void> | void,
    enableAutoSwitchApiSource?: boolean,
    excludeApiSources?: string[]
): Promise<{ url: string, type: string, requestedQuality?: string, isLossyDowngrade?: boolean, sourceName?: string, sourceId?: string, attempts?: any[], hasMoreSources?: boolean }> {
    // 标准化 songInfo 格式：将 meta 中的字段提升到顶层
    const normalizedSongInfo = { ...songInfo }
    if (songInfo.meta) {
        // 将 meta 中的所有字段展开到顶层
        Object.assign(normalizedSongInfo, songInfo.meta)

        // ========== 通用字段映射 ==========
        // songId -> songmid (通用)
        if (songInfo.meta.songId && !normalizedSongInfo.songmid) {
            normalizedSongInfo.songmid = songInfo.meta.songId
        }

        // 图片字段统一
        if (songInfo.meta.picUrl && !normalizedSongInfo.img) {
            normalizedSongInfo.img = songInfo.meta.picUrl
        }

        // 音质信息
        if (songInfo.meta.qualitys && !normalizedSongInfo.types) {
            normalizedSongInfo.types = songInfo.meta.qualitys
        }
        if (songInfo.meta._qualitys && !normalizedSongInfo._types) {
            normalizedSongInfo._types = songInfo.meta._qualitys
        }

        // ========== 各平台特有字段 ==========
        // 酷狗 (kg): hash, albumId
        if (songInfo.meta.hash && !normalizedSongInfo.hash) {
            normalizedSongInfo.hash = songInfo.meta.hash
        }
        if (songInfo.meta.albumId && !normalizedSongInfo.albumId) {
            normalizedSongInfo.albumId = songInfo.meta.albumId
        }

        // 咪咕 (mg): copyrightId, lrcUrl, mrcUrl, trcUrl
        if (songInfo.meta.copyrightId && !normalizedSongInfo.copyrightId) {
            normalizedSongInfo.copyrightId = songInfo.meta.copyrightId
        }
        if (songInfo.meta.lrcUrl && !normalizedSongInfo.lrcUrl) {
            normalizedSongInfo.lrcUrl = songInfo.meta.lrcUrl
        }
        if (songInfo.meta.mrcUrl && !normalizedSongInfo.mrcUrl) {
            normalizedSongInfo.mrcUrl = songInfo.meta.mrcUrl
        }
        if (songInfo.meta.trcUrl && !normalizedSongInfo.trcUrl) {
            normalizedSongInfo.trcUrl = songInfo.meta.trcUrl
        }

        // QQ音乐 (tx): strMediaMid, albumMid
        if (songInfo.meta.strMediaMid && !normalizedSongInfo.strMediaMid) {
            normalizedSongInfo.strMediaMid = songInfo.meta.strMediaMid
        }
        if (songInfo.meta.albumMid && !normalizedSongInfo.albumMid) {
            normalizedSongInfo.albumMid = songInfo.meta.albumMid
        }

        // 不再删除 meta 对象，以免有些严谨的脚本报错（许多脚本会读取 info.meta）
        // delete normalizedSongInfo.meta
    }

    // ========== 顶层字段兜底映射 ==========
    if (!normalizedSongInfo.hash && songInfo.hash) {
        normalizedSongInfo.hash = songInfo.hash
    }
    if (!normalizedSongInfo.copyrightId && songInfo.copyrightId) {
        normalizedSongInfo.copyrightId = songInfo.copyrightId
    }
    if (!normalizedSongInfo.strMediaMid && songInfo.strMediaMid) {
        normalizedSongInfo.strMediaMid = songInfo.strMediaMid
    }
    if (!normalizedSongInfo.albumMid && songInfo.albumMid) {
        normalizedSongInfo.albumMid = songInfo.albumMid
    }
    if (!normalizedSongInfo.albumId && songInfo.albumId) {
        normalizedSongInfo.albumId = songInfo.albumId
    }
    if (!normalizedSongInfo.lrcUrl && songInfo.lrcUrl) {
        normalizedSongInfo.lrcUrl = songInfo.lrcUrl
    }
    if (!normalizedSongInfo.mrcUrl && songInfo.mrcUrl) {
        normalizedSongInfo.mrcUrl = songInfo.mrcUrl
    }
    if (!normalizedSongInfo.trcUrl && songInfo.trcUrl) {
        normalizedSongInfo.trcUrl = songInfo.trcUrl
    }
    if (typeof normalizedSongInfo.hash === 'string' && !normalizedSongInfo.hash) {
        delete normalizedSongInfo.hash
    }

    let supportedCount = 0;
    let lastError: Error | null = null;

    // 查找支持该 source 的 API
    // 收集所有支持该 source 的 API，并根据权限过滤
    let candidates: any[] = []
    const userApiIds = new Set<string>()

    // 读取当前用户的公开源状态覆盖（启用/禁用）以及私有源 ID 集合
    let userStates: Record<string, any> = {}
    const dataPath = process.env.DATA_PATH || path.join(process.cwd(), 'data')
    if (clientUsername && clientUsername !== 'default') {
        const userPath = path.join(dataPath, 'users', 'source', clientUsername)
        const statesPath = path.join(userPath, 'states.json')
        const metaPath = path.join(userPath, 'sources.json')

        if (fs.existsSync(statesPath)) {
            try { userStates = JSON.parse(fs.readFileSync(statesPath, 'utf-8')) } catch (e) { }
        }
        // 预收集私有源 ID（用于屏蔽同名公开源）
        if (fs.existsSync(metaPath)) {
            try {
                const userSources = JSON.parse(fs.readFileSync(metaPath, 'utf-8'))
                for (const s of userSources) userApiIds.add(s.id)
            } catch (e) { }
        }
    } else {
        const openStatesPath = path.join(dataPath, 'users', 'source', '_open', 'states.json')
        if (fs.existsSync(openStatesPath)) {
            try { userStates = JSON.parse(fs.readFileSync(openStatesPath, 'utf-8')) } catch (e) { }
        }
    }

    const getSourceState = (id: string) => {
        return userStates[id] || userStates[decodeURIComponent(id)] || userStates[encodeURIComponent(id)] || {}
    }

    // 按 loadedApis 收集所有可用候选源（权限过滤，不强制任何顺序）
    for (const [apiId, api] of loadedApis) {
        if (!api.info.sources || !api.info.sources[source]) continue

        const state = getSourceState(api.info.id)

        if (api.info.owner === 'open') {
            // 计算公开源对当前用户的有效启用状态
            let isEnabled = api.info.enabled
            if (clientUsername && clientUsername !== 'default') {
                if (typeof state.enabled === 'boolean') {
                    isEnabled = state.enabled
                }
            }
            if (!isEnabled) continue
            if (userApiIds.has(api.info.id)) continue  // 被同名私有版本覆盖，跳过

            // 检查平台是否被禁用
            if (Array.isArray(state.disabledSources) && state.disabledSources.includes(source)) {
                continue
            }

            candidates.push(api)
        } else if (clientUsername && api.info.owner === clientUsername) {
            if (!api.info.enabled) continue

            // 检查平台是否被禁用
            if (Array.isArray(state.disabledSources) && state.disabledSources.includes(source)) {
                continue
            }

            candidates.push(api)
            userApiIds.add(api.info.id) // 兜底：确保后续不重复添加公开同名源
        }
    }

    // === 实时按 order.json 对候选列表排序 ===
    // 不依赖 loadedApis 的 Map 插入顺序（部分 reload 后顺序会乱），
    // 每次解析都直接读 order.json，无需重启服务器即可生效
    if (candidates.length > 1) {
        const dataPath = process.env.DATA_PATH || path.join(process.cwd(), 'data')
        let orderData: string[] = []

        // 优先读用户自己的排序（admin/order.json），再回退到公开源排序（_open/order.json）
        const orderCandidates = clientUsername && clientUsername !== 'default'
            ? [
                path.join(dataPath, 'users', 'source', clientUsername, 'order.json'),
                path.join(dataPath, 'users', 'source', '_open', 'order.json')
              ]
            : [path.join(dataPath, 'users', 'source', '_open', 'order.json')]

        for (const orderPath of orderCandidates) {
            if (fs.existsSync(orderPath)) {
                try {
                    orderData = JSON.parse(fs.readFileSync(orderPath, 'utf-8'))
                    if (orderData.length > 0) break
                } catch (e) { }
            }
        }

        if (orderData.length > 0) {
            const idToIndex = new Map(orderData.map((id, i) => [id, i]))
            candidates.sort((a: any, b: any) => {
                const ia = idToIndex.has(a.info.id) ? idToIndex.get(a.info.id)! : 999999
                const ib = idToIndex.has(b.info.id) ? idToIndex.get(b.info.id)! : 999999
                return ia - ib
            })
        }
    }
    // =========================================

    // === 排除已在当前请求中上报失败/失效的自定义源 ===
    if (Array.isArray(excludeApiSources) && excludeApiSources.length > 0) {
        const excludeSet = new Set(excludeApiSources.map(s => String(s).trim().toLowerCase()))
        candidates = candidates.filter(api => {
            const name = (api.info?.name || '').trim().toLowerCase()
            const id = (api.info?.id || '').trim().toLowerCase()
            return !excludeSet.has(name) && !excludeSet.has(id)
        })
    }

    if (enableAutoSwitchApiSource === false && candidates.length > 1) {
        candidates = [candidates[0]]
    }

    supportedCount = candidates.length

    if (supportedCount === 0) {
        const hasExcluded = Array.isArray(excludeApiSources) && excludeApiSources.length > 0
        const errMsg = hasExcluded
            ? `支持 ${source} 平台的自定义源均已尝试且无法播放（已尝试 ${excludeApiSources.length} 个音源）`
            : `未找到支持 ${source} 平台的自定义源，请在设置中添加或启用相关源`
        if (onProgress) await onProgress({ name: '系统', status: 'fail', message: errMsg })
        const err: any = new Error(errMsg)
        err.allSourcesExhausted = true
        if (hasExcluded) err.errorCode = 'PLATFORM_SOURCE_UNAVAILABLE'
        throw err
    }

    // 逻辑分歧：
    // 1. 如果只有一个源支持 -> 重试 3 次
    // 2. 如果有多个源支持 -> 每个源试一次 (轮询)
    return await selectCandidateMusicUrl(candidates, source, normalizedSongInfo, quality, onProgress)
}

export interface CandidateApiLike {
    info: { id: string; name: string; owner?: string }
    callRequest: (action: string, source: string, info: any) => Promise<any>
}

export async function selectCandidateMusicUrl(
    candidates: CandidateApiLike[],
    source: string,
    normalizedSongInfo: any,
    quality: string,
    onProgress?: (attempt: any) => Promise<void> | void,
    probeFn: typeof probeReturnedMusicUrl = probeReturnedMusicUrl
): Promise<{ url: string, type: string, requestedQuality?: string, isLossyDowngrade?: boolean, sourceName?: string, sourceId?: string, attempts?: any[], hasMoreSources?: boolean, redirectResolved?: boolean }> {
    const supportedCount = candidates.length
    const attempts: any[] = []
    let lastError: any = null
    const isDeterministicError = (msg: string) =>
        msg.includes('未返回有效的链接字符串') ||
        msg.includes('返回了非音频内容') ||
        msg.includes('返回的链接不可用 (HTTP 4') ||
        msg.includes('未注册 request 处理器')

    if (supportedCount === 1) {
        const api = candidates[0]
        const maxRetries = 3

        for (let i = 0; i < maxRetries; i++) {
            try {
                console.log(`[自定义源] 尝试 ${api.info.name} 获取 ${source} 音乐链接 (第 ${i + 1}/${maxRetries} 次, 所属: ${api.info.owner})`)

                const rawUrl = await api.callRequest('musicUrl', source, {
                    musicInfo: normalizedSongInfo,
                    quality: quality,
                    type: quality
                })
                const url = validateReturnedMusicUrl(rawUrl, api.info.name)
                const probe = await probeFn(url, quality, api.info.name)
                if (!probe.ok) {
                    throw new Error(probe.reason || '音源返回的链接不可用')
                }

                console.log(`[自定义源] ✓ ${api.info.name} 成功返回链接 (所属: ${api.info.owner})`)
                const att = { name: api.info.name, status: 'success', message: `第 ${i + 1} 次尝试成功` }
                attempts.push(att)
                if (onProgress) await onProgress(att)
                return { url: probe.finalUrl || url, type: probe.isLossyDowngrade ? 'lossy' : quality, requestedQuality: quality, isLossyDowngrade: !!probe.isLossyDowngrade, sourceName: api.info.name, sourceId: api.info.id, attempts, hasMoreSources: false, redirectResolved: !!probe.redirectResolved }
            } catch (error: any) {
                console.error(`[自定义源] ${api.info.name} 失败 (第 ${i + 1}/${maxRetries} 次):`, `音源日志：${error.message}`)
                lastError = error
                const att = { name: api.info.name, status: 'fail', message: `第 ${i + 1} 次尝试失败,音源日志：${error.message}` }
                attempts.push(att)
                if (onProgress) await onProgress(att)
                if (isDeterministicError(String(error?.message || ''))) break
                // 如果不是最后一次尝试，等待一小会儿
                if (i < maxRetries - 1) {
                    await new Promise(r => setTimeout(r, 1000))
                }
            }
        }
    } else {
        // 多个源，轮流尝试；若遇静默有损降级，暂存为备选并继续尝试后续音源
        let downgradedFallback: { url: string, sourceName: string, sourceId: string, reason?: string, redirectResolved?: boolean } | null = null

        for (let candidateIndex = 0; candidateIndex < candidates.length; candidateIndex++) {
            const api = candidates[candidateIndex]
            try {
                console.log(`[自定义源] 尝试 ${api.info.name} 获取 ${source} 音乐链接 (所属: ${api.info.owner})`)

                const rawUrl = await api.callRequest('musicUrl', source, {
                    musicInfo: normalizedSongInfo,
                    quality: quality,
                    type: quality
                })
                const url = validateReturnedMusicUrl(rawUrl, api.info.name)
                const probe = await probeFn(url, quality, api.info.name)
                if (!probe.ok) {
                    throw new Error(probe.reason || '音源返回的链接不可用')
                }

                const resolvedUrl = probe.finalUrl || url
                if (probe.isLossyDowngrade) {
                    if (!downgradedFallback) {
                        downgradedFallback = {
                            url: resolvedUrl,
                            sourceName: api.info.name,
                            sourceId: api.info.id,
                            reason: probe.reason,
                            redirectResolved: !!probe.redirectResolved,
                        }
                    }
                    const downgradeMsg = probe.reason || `请求 ${quality} 但返回有损音频，继续尝试下一个音源`
                    console.warn(`[自定义源] ⚠ ${api.info.name} ${downgradeMsg}`)
                    const att = { name: api.info.name, status: 'fail', message: `音源日志：${downgradeMsg}` }
                    attempts.push(att)
                    if (onProgress) await onProgress(att)
                    continue
                }

                console.log(`[自定义源] ✓ ${api.info.name} 成功返回链接 (所属: ${api.info.owner})`)
                const att = { name: api.info.name, status: 'success' }
                attempts.push(att)
                if (onProgress) await onProgress(att)
                return {
                    url: resolvedUrl,
                    type: quality,
                    sourceName: api.info.name,
                    sourceId: api.info.id,
                    attempts,
                    hasMoreSources: candidateIndex < candidates.length - 1,
                    redirectResolved: !!probe.redirectResolved,
                }
            } catch (error: any) {
                console.error(`[自定义源] ${api.info.name} 失败:`, `音源日志：${error.message}`)
                lastError = error
                const att = { name: api.info.name, status: 'fail', message: `音源日志：${error.message}` }
                attempts.push(att)
                if (onProgress) await onProgress(att)
                continue
            }
        }

        if (downgradedFallback) {
            console.warn(`[自定义源] 所有后续音源均未返回无损音质，回退使用 ${downgradedFallback.sourceName} 的有损链接`)
            const att = { name: downgradedFallback.sourceName, status: 'success', message: '无损音源均不可用，已回退使用有损链接' }
            attempts.push(att)
            if (onProgress) await onProgress(att)
            return {
                url: downgradedFallback.url,
                type: 'lossy', // Codec is known to be lossy, bitrate is not measured.
                requestedQuality: quality,
                isLossyDowngrade: true,
                sourceName: downgradedFallback.sourceName,
                sourceId: downgradedFallback.sourceId,
                attempts,
                hasMoreSources: false
            }
        }
    }

    const detailMsg = supportedCount === 1
        ? `自定义源 [${candidates[0].info.name}] 解析失败`
        : `已尝试了 ${supportedCount} 个支持 ${source} 平台的源，但全部解析失败`

    const finalError: any = new Error(`${detailMsg} (音源日志: ${lastError?.message})`)
    finalError.attempts = attempts
    throw finalError
}

// 扫描所有普通用户目录下的 states.json，收集被显式启用（enabled === true）的公开源 ID
function collectUserEnabledOpenSourceIds(sourceRoot: string): Set<string> {
    const enabledIds = new Set<string>()
    if (!fs.existsSync(sourceRoot)) return enabledIds
    let entries: fs.Dirent[]
    try {
        entries = fs.readdirSync(sourceRoot, { withFileTypes: true })
    } catch {
        return enabledIds
    }
    for (const entry of entries) {
        if (!entry.isDirectory() || entry.name === '_open') continue
        const statesPath = path.join(sourceRoot, entry.name, 'states.json')
        if (!fs.existsSync(statesPath)) continue
        try {
            const states = JSON.parse(fs.readFileSync(statesPath, 'utf-8'))
            if (!states || typeof states !== 'object') continue
            for (const [key, state] of Object.entries(states)) {
                if (state && typeof state === 'object' && (state as any).enabled === true) {
                    enabledIds.add(key)
                }
            }
        } catch { /* ignore malformed states.json */ }
    }
    return enabledIds
}

function hasEnabledSourceId(enabledIds: Set<string>, sourceId: string): boolean {
    if (enabledIds.has(sourceId)) return true
    try {
        const decoded = decodeURIComponent(sourceId)
        if (enabledIds.has(decoded)) return true
    } catch { /* ignore invalid URI sequence */ }
    try {
        const encoded = encodeURIComponent(sourceId)
        if (enabledIds.has(encoded)) return true
    } catch { /* ignore */ }
    return false
}

function isOpenSourceEnabledByAnyUser(sourceId: string, sourceRoot?: string): boolean {
    const root = sourceRoot || path.join(process.env.DATA_PATH || path.join(process.cwd(), 'data'), 'users', 'source')
    return hasEnabledSourceId(collectUserEnabledOpenSourceIds(root), sourceId)
}

// 辅助函数：加载指定目录下的源
async function loadSourcesFromDir(dirPath: string, owner: string, stats: { loadedCount: number }) {
    const metaPath = path.join(dirPath, 'sources.json')
    if (!fs.existsSync(metaPath)) {
        return
    }

    try {
        let sources = JSON.parse(fs.readFileSync(metaPath, 'utf-8'))
        let needsSave = false

        // === 按 order.json 排序，确保 loadedApis 插入顺序 = 用户配置的优先级顺序 ===
        const orderPath = path.join(dirPath, 'order.json')
        if (fs.existsSync(orderPath)) {
            try {
                const order: string[] = JSON.parse(fs.readFileSync(orderPath, 'utf-8'))
                if (order.length > 0) {
                    const idToIndex = new Map(order.map((id, i) => [id, i]))
                    sources = [...sources].sort((a: any, b: any) => {
                        const ia = idToIndex.has(a.id) ? idToIndex.get(a.id)! : 999999
                        const ib = idToIndex.has(b.id) ? idToIndex.get(b.id)! : 999999
                        return ia - ib
                    })
                }
            } catch (e) { }
        }
        // =========================================================================

        // 对公开源，仅在存在默认禁用源时扫描一次各用户的 states.json，避免无人启用的禁用源常驻 vm2 沙箱
        let userEnabledOpenSourceIds: Set<string> | undefined
        if (owner === 'open' && Array.isArray(sources) && sources.some((s: any) => !s.enabled)) {
            userEnabledOpenSourceIds = collectUserEnabledOpenSourceIds(path.dirname(dirPath))
        }

        for (const source of sources) {
            if (!source.enabled) {
                if (owner !== 'open' || !userEnabledOpenSourceIds || !hasEnabledSourceId(userEnabledOpenSourceIds, source.id)) {
                    console.log(`[自定义源] [${owner}] 跳过已禁用: ${source.name}`)
                    apiStatus.delete(`${owner}_${source.id}`)
                    continue
                }
            }

            const scriptPath = path.join(dirPath, source.id)
            if (!fs.existsSync(scriptPath)) {
                console.warn(`[自定义源] [${owner}] 脚本文件未找到: ${source.id}`)
                continue
            }

            try {
                const script = fs.readFileSync(scriptPath, 'utf-8')
                const metadata = extractMetadata(script)

                const result = await loadUserApi({
                    id: source.id,
                    name: metadata.name || source.name,
                    description: metadata.description || '',
                    version: metadata.version || 1,
                    author: metadata.author || '',
                    homepage: metadata.homepage || '',
                    script,
                    sources: {},
                    enabled: source.enabled, // 传递原本的开关状态
                    allowUnsafeVM: source.allowUnsafeVM, // 传递不安全模式标志
                    owner: owner // 设置 owner
                })

                if (result.success) {
                    stats.loadedCount++
                    const prevStatus = apiStatus.get(`${owner}_${source.id}`)
                    apiStatus.set(`${owner}_${source.id}`, {
                        status: 'success',
                        updateAlert: result.updateAlert || prevStatus?.updateAlert
                    })

                    // [Self-Healing] 检查并修复 supportedSources
                    const runtimeSources = Object.keys(result.apiInstance.info.sources).sort();
                    const storedSources = (source.supportedSources || []).sort();

                    if (JSON.stringify(runtimeSources) !== JSON.stringify(storedSources)) {
                        console.log(`[自定义源] [自动修复] [${owner}] 更新源 ${source.name} 的支持列表: ${JSON.stringify(storedSources)} -> ${JSON.stringify(runtimeSources)}`);
                        source.supportedSources = runtimeSources;
                        if (metadata.version && source.version !== metadata.version) source.version = metadata.version;
                        if (metadata.author && source.author !== metadata.author) source.author = metadata.author;
                        if (metadata.description && source.description !== metadata.description) source.description = metadata.description;
                        if (metadata.homepage && source.homepage !== metadata.homepage) source.homepage = metadata.homepage;
                        needsSave = true;
                    }
                } else {
                    console.error(`[自定义源] [${owner}] 加载 ${metadata.name || source.name} 失败: ${result.error}`)
                    apiStatus.set(`${owner}_${source.id}`, { status: 'failed', error: result.error, updateAlert: result.updateAlert })
                }
            } catch (error: any) {
                console.error(`[自定义源] [${owner}] 加载 ${source.name} 失败:`, error.message)
                apiStatus.set(`${owner}_${source.id}`, { status: 'failed', error: error.message, updateAlert: error.updateAlert })
            }
        }

        if (needsSave) {
            // 在保存前更新该用户的最后操作时间，防止启动时 Self-Healing 触发 watcher 重复重载
            lastReloadMap.set(owner, Date.now())
            // Write back using the original (file-order) sources array to avoid overwriting sources.json ordering
            const originalSources = JSON.parse(fs.readFileSync(metaPath, 'utf-8'))
            const updatedMap = new Map(sources.map((s: any) => [s.id, s]))
            const merged = originalSources.map((s: any) => updatedMap.get(s.id) || s)
            fs.writeFileSync(metaPath, JSON.stringify(merged, null, 2));
            console.log(`[自定义源] [${owner}] 已更新 sources.json 元数据`);
        }
    } catch (error: any) {
        console.error(`[自定义源] [${owner}] 读取 sources.json 失败:`, error.message)
    }
}

// 文件监控相关
let fsWatcher: fs.FSWatcher | null = null
const lastReloadMap = new Map<string, number>() // 记录每个用户的最后加载时间

export function unloadUserApis(username: string): void {
    if (username === 'open' || username === '_open') return
    for (const [key, api] of loadedApis) {
        if (api.info.owner !== username) continue
        api.dispose?.()
        loadedApis.delete(key)
        apiStatus.delete(key)
    }
    lastReloadMap.set(username, Date.now())
}

function getSourceDirForOwner(owner: string): string {
    const dataPath = process.env.DATA_PATH || path.join(process.cwd(), 'data')
    const dirName = owner === 'open' ? '_open' : owner
    return path.join(dataPath, 'users', 'source', dirName)
}

export function reorderUserApis(owner: string): void {
    const dirPath = getSourceDirForOwner(owner)
    const orderPath = path.join(dirPath, 'order.json')
    const metaPath = path.join(dirPath, 'sources.json')
    let order: string[] = []
    if (fs.existsSync(orderPath)) {
        try { order = JSON.parse(fs.readFileSync(orderPath, 'utf-8')) } catch { /* ignore */ }
    } else if (fs.existsSync(metaPath)) {
        try {
            const sources = JSON.parse(fs.readFileSync(metaPath, 'utf-8'))
            if (Array.isArray(sources)) order = sources.map((s: any) => s.id)
        } catch { /* ignore */ }
    }
    if (!Array.isArray(order) || order.length === 0) return

    const idToIndex = new Map(order.map((id, i) => [id, i]))
    const ownerEntries: Array<[string, any]> = []
    for (const [key, api] of loadedApis.entries()) {
        if (api.info?.owner === owner) {
            ownerEntries.push([key, api])
            loadedApis.delete(key)
        }
    }
    ownerEntries.sort((a, b) => {
        const ia = idToIndex.has(a[1].info.id) ? idToIndex.get(a[1].info.id)! : 999999
        const ib = idToIndex.has(b[1].info.id) ? idToIndex.get(b[1].info.id)! : 999999
        return ia - ib
    })
    for (const [key, api] of ownerEntries) {
        loadedApis.set(key, api)
    }
}

export function unloadSingleUserApi(owner: string, sourceId: string): void {
    const key = `${owner}_${sourceId}`
    loadedApis.get(key)?.dispose?.()
    loadedApis.delete(key)
    apiStatus.delete(key)
    lastReloadMap.set(owner, Date.now())
}

export async function reloadSingleUserApi(owner: string, sourceId: string): Promise<void> {
    const dirPath = getSourceDirForOwner(owner)
    const metaPath = path.join(dirPath, 'sources.json')
    lastReloadMap.set(owner, Date.now())
    if (!fs.existsSync(metaPath)) {
        unloadSingleUserApi(owner, sourceId)
        return
    }
    let sources: any[] = []
    try {
        sources = JSON.parse(fs.readFileSync(metaPath, 'utf-8'))
    } catch {
        return
    }
    const source = Array.isArray(sources) ? sources.find((s: any) => s.id === sourceId) : null
    if (!source || (!source.enabled && (owner !== 'open' || !isOpenSourceEnabledByAnyUser(source.id, path.dirname(dirPath))))) {
        unloadSingleUserApi(owner, sourceId)
        return
    }
    const scriptPath = path.join(dirPath, sourceId)
    if (!fs.existsSync(scriptPath)) {
        unloadSingleUserApi(owner, sourceId)
        return
    }
    const script = fs.readFileSync(scriptPath, 'utf-8')
    const metadata = extractMetadata(script)
    const result = await loadUserApi({
        id: source.id,
        name: metadata.name || source.name,
        description: metadata.description || '',
        version: metadata.version || 1,
        author: metadata.author || '',
        homepage: metadata.homepage || '',
        script,
        sources: {},
        enabled: source.enabled,
        allowUnsafeVM: source.allowUnsafeVM,
        owner,
    })
    const key = `${owner}_${source.id}`
    if (result.success) {
        const prevStatus = apiStatus.get(key)
        apiStatus.set(key, {
            status: 'success',
            updateAlert: result.updateAlert || prevStatus?.updateAlert
        })
        reorderUserApis(owner)
    } else {
        apiStatus.set(key, { status: 'failed', error: result.error, updateAlert: result.updateAlert })
    }
}

// 启动文件监控
function startWatcher(sourceRoot: string) {
    if (fsWatcher) return

    console.log(`[自定义源] 启动源文件监控: ${sourceRoot}`)
    const debounceMap = new Map<string, NodeJS.Timeout>()

    try {
        // Warning: recursive option for fs.watch is generally supported on Windows/macOS but not Linux
        // For better cross-platform support, chokidar would be preferred, but using fs.watch as requested/minimal dependency
        fsWatcher = fs.watch(sourceRoot, { recursive: true }, (eventType, filename) => {
            if (!filename) return

            // 仅关注 .js 和 sources.json 文件的变化
            if (!filename.endsWith('.js') && !filename.endsWith('sources.json')) {
                return
            }

            // 解析用户名 (目录名)
            // filename on Windows might be "username\file.js"
            const parts = (filename as string).split(path.sep)
            let username = parts[0]

            // 如果是 _open 目录，对应 'open' 用户
            if (username === '_open') {
                username = 'open'
            }

            // 简单的防抖处理
            if (debounceMap.has(username)) {
                clearTimeout(debounceMap.get(username)!)
            }

            debounceMap.set(username, setTimeout(() => {
                // 检查是否是最近刚加载或写入过 (避免面板上传或服务端自愈保存造成的重复加载)
                // 阈值设为 4000ms
                const lastReload = lastReloadMap.get(username) || 0
                if (Date.now() - lastReload < 4000) {
                    return
                }

                console.log(`[自定义源] [文件监控] 检测到文件变动 (${eventType}): ${filename} -> 重新加载 ${username}`)
                initUserApis(username).catch(err => {
                    console.error(`[自定义源] [文件监控] 重新加载失败:`, err)
                })
            }, 2000)) // 2秒防抖，等待文件写入完成
        })

        fsWatcher.unref?.()

        // 进程退出时关闭监听
        process.on('exit', () => {
            if (fsWatcher) fsWatcher.close()
        })
    } catch (e) {
        console.error('[自定义源] 启动文件监控失败:', e)
    }
}

export function closeSourceWatcher(): void {
    if (fsWatcher) {
        fsWatcher.close()
        fsWatcher = null
    }
}

const pendingInitUserApis = new Map<string, Promise<void>>()

// 从文件系统加载所有已启用的自定义源
// 路径变更：DATA_PATH/users/source/{username} 和 DATA_PATH/users/source/_open
export async function initUserApis(targetUser?: string) {
    const lockKey = targetUser || '__all__'
    const existing = pendingInitUserApis.get(lockKey)
    if (existing) return existing
    const task = initUserApisInternal(targetUser).finally(() => {
        if (pendingInitUserApis.get(lockKey) === task) pendingInitUserApis.delete(lockKey)
    })
    pendingInitUserApis.set(lockKey, task)
    return task
}

async function initUserApisInternal(targetUser?: string) {
    const dataPath = process.env.DATA_PATH || path.join(process.cwd(), 'data')
    const sourceRoot = path.join(dataPath, 'users', 'source')
    const stats = { loadedCount: 0 }

    // 更新最后加载时间
    if (targetUser) {
        lastReloadMap.set(targetUser, Date.now())
    } else {
        // 全局加载
    }

    console.log(`[自定义源] ========================================`)

    // 如果根目录不存在，无需加载
    if (!fs.existsSync(sourceRoot)) {
        console.log(`[自定义源] 未找到自定义源根目录: ${sourceRoot}`)
        console.log(`[自定义源] ========================================`)
        return
    }

    // 尝试启动监控 (只会在第一次调用且无 watcher 时启动)
    if (!fsWatcher) {
        startWatcher(sourceRoot)
    }

    if (targetUser) {
        console.log(`[自定义源] 重新加载用户源: ${targetUser}`)
        // 清理该用户的旧源和状态
        for (const [key, api] of loadedApis.entries()) {
            if (api.info.owner === targetUser) {
                api.dispose?.()
                loadedApis.delete(key)
            }
        }
        for (const key of apiStatus.keys()) {
            if (key.startsWith(`${targetUser}_`)) {
                apiStatus.delete(key)
            }
        }

        // 加载该用户的源
        let dirName = targetUser

        // 特殊处理：如果是 'open'，对应目录是 '_open'
        if (targetUser === 'open') {
            dirName = '_open'
        }

        const userSourceDir = path.join(sourceRoot, dirName)
        if (fs.existsSync(userSourceDir)) {
            await loadSourcesFromDir(userSourceDir, targetUser, stats)
        }

    } else {
        console.log(`[自定义源] 初始化所有自定义源...`)
        for (const api of loadedApis.values()) {
            api.dispose?.()
        }
        loadedApis.clear()

        // 扫描 sourceRoot 下的所有子目录
        try {
            const entries = fs.readdirSync(sourceRoot, { withFileTypes: true })
            for (const entry of entries) {
                if (entry.isDirectory()) {
                    let owner = entry.name
                    // 如果目录是 _open，owner 为 'open'
                    if (entry.name === '_open') {
                        owner = 'open'
                    }

                    const dirPath = path.join(sourceRoot, entry.name)
                    await loadSourcesFromDir(dirPath, owner, stats)
                }
            }
        } catch (error: any) {
            console.error('[自定义源] 扫描源目录失败:', error.message)
        }
    }

    console.log(`[自定义源] 本次加载: ${stats.loadedCount} 个源`)
    console.log(`[自定义源] 当前总计: ${loadedApis.size} 个源`)
    console.log(`[自定义源] ========================================`)
}

// 获取所有已加载的 API
export function getLoadedApis() {
    return Array.from(loadedApis.values()).map(api => api.info)
}

// 检查某个源是否被支持
// clientUsername: 调用者的用户名。如果未提供，则只能检查 open 源
export function isSourceSupported(source: string, clientUsername?: string): boolean {
    const dataPath = process.env.DATA_PATH || path.join(process.cwd(), 'data')
    let userStates: Record<string, any> = {}
    if (clientUsername && clientUsername !== 'default') {
        const statesPath = path.join(dataPath, 'users', 'source', clientUsername, 'states.json')
        if (fs.existsSync(statesPath)) {
            try { userStates = JSON.parse(fs.readFileSync(statesPath, 'utf-8')) } catch (e) { }
        }
    } else {
        const openStatesPath = path.join(dataPath, 'users', 'source', '_open', 'states.json')
        if (fs.existsSync(openStatesPath)) {
            try { userStates = JSON.parse(fs.readFileSync(openStatesPath, 'utf-8')) } catch (e) { }
        }
    }

    const getSourceState = (id: string) => {
        return userStates[id] || userStates[decodeURIComponent(id)] || userStates[encodeURIComponent(id)] || {}
    }

    for (const [apiId, api] of loadedApis) {
        if (!api.info.sources || !api.info.sources[source]) {
            continue
        }

        const state = getSourceState(api.info.id)
        let isEnabled = api.info.enabled
        if (api.info.owner === 'open' && clientUsername && clientUsername !== 'default') {
            if (typeof state.enabled === 'boolean') {
                isEnabled = state.enabled
            }
        }
        if (!isEnabled) continue

        // 检查平台是否被禁用
        if (Array.isArray(state.disabledSources) && state.disabledSources.includes(source)) {
            continue
        }

        // 权限检查
        if (api.info.owner === 'open' || (clientUsername && api.info.owner === clientUsername)) {
            return true
        }
    }
    return false
}
