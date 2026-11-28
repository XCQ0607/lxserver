const NON_SCRIPT_CONTENT_TYPE_RE = /^(?:audio|video|image)\//i
const BINARY_MAGIC_PREFIXES = ['fLaC', 'ID3', 'OggS', 'RIFF']

/** 校验远程下载的脚本响应，拦截音频、二进制流或 HTML 网页，防止非 JS 内容传入沙箱执行。 */
export function validateDownloadedScript(raw: Buffer | string, contentType?: string): string {
    const normalizedType = String(contentType || '').split(';')[0].trim().toLowerCase()
    if (normalizedType) {
        if (NON_SCRIPT_CONTENT_TYPE_RE.test(normalizedType)) {
            throw new Error(`下载的内容为媒体文件 (${normalizedType}) 而非 JS 脚本`)
        }
        if (normalizedType === 'text/html' || normalizedType === 'application/xhtml+xml') {
            throw new Error('下载的内容是网页 (HTML) 而非脚本文件，请检查地址是否为直链')
        }
        if (normalizedType === 'application/octet-stream' || normalizedType === 'application/zip' || normalizedType === 'application/pdf') {
            throw new Error(`下载的内容为二进制文件 (${normalizedType}) 而非 JS 脚本`)
        }
    }

    const buf = Buffer.isBuffer(raw) ? raw : Buffer.from(raw, 'utf-8')
    const headAscii = buf.subarray(0, 16).toString('latin1')
    if (BINARY_MAGIC_PREFIXES.some(prefix => headAscii.startsWith(prefix))) {
        throw new Error('下载的内容为音频/二进制文件而非 JS 脚本，请检查更新地址')
    }
    if (buf.subarray(0, 512).includes(0)) {
        throw new Error('下载的内容包含二进制空字节，不是有效的文本脚本文件')
    }

    const text = buf.toString('utf-8')
    const trimmedStart = text.trimStart()
    if (/^<!doctype\s+html/i.test(trimmedStart) || /^<html[\s>]/i.test(trimmedStart)) {
        throw new Error('下载的内容是网页 (HTML) 而非脚本文件，请检查地址是否为直链')
    }
    return text
}
