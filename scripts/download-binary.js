const fs = require('fs');
const path = require('path');
const os = require('os');
const https = require('https');
const http = require('http');
const zlib = require('zlib');
const { execSync, spawnSync } = require('child_process');
const unzipper = require('unzipper');

/**
 * 自动下载 Chromaprint fpcalc 二进制文件，并支持通过 --ffmpeg 按需下载静态 ffmpeg
 * 目标目录: /public/music/bin/
 */

const TARGET_DIR = path.join(__dirname, '../public/music/bin');
const GITHUB_RELEASES_URL = 'https://github.com/acoustid/chromaprint/releases/latest';
const FFMPEG_RELEASE_BASE = 'https://github.com/eugeneware/ffmpeg-static/releases/latest/download';

const FFMPEG_PLATFORMS = [
    { id: 'win-x64', platform: 'win32', arch: 'x64', assetName: 'ffmpeg-win32-x64.gz', target: 'ffmpeg-win-x64.exe' },
    { id: 'linux-x64', platform: 'linux', arch: 'x64', assetName: 'ffmpeg-linux-x64.gz', target: 'ffmpeg-linux-x64' },
    { id: 'linux-arm64', platform: 'linux', arch: 'arm64', assetName: 'ffmpeg-linux-arm64.gz', target: 'ffmpeg-linux-arm64' },
    { id: 'linux-arm', platform: 'linux', arch: 'arm', assetName: 'ffmpeg-linux-arm.gz', target: 'ffmpeg-linux-arm' },
    { id: 'linux-ia32', platform: 'linux', arch: 'ia32', assetName: 'ffmpeg-linux-ia32.gz', target: 'ffmpeg-linux-ia32' },
    { id: 'macos-arm64', platform: 'darwin', arch: 'arm64', assetName: 'ffmpeg-darwin-arm64.gz', target: 'ffmpeg-darwin-arm64' },
    { id: 'macos-x64', platform: 'darwin', arch: 'x64', assetName: 'ffmpeg-darwin-x64.gz', target: 'ffmpeg-darwin-x64' },
];

const PLATFORMS = [
    { id: 'win-x64', platform: 'win32', arch: 'x64', fileNamePart: 'windows-x86_64.zip', target: 'fpcalc-win-x64.exe' },
    { id: 'linux-x64', platform: 'linux', arch: 'x64', fileNamePart: 'linux-x86_64.tar.gz', target: 'fpcalc-linux-x64' },
    { id: 'linux-arm64', platform: 'linux', arch: 'arm64', fileNamePart: 'linux-arm64.tar.gz', target: 'fpcalc-linux-arm64' },
    { id: 'linux-arm', platform: 'linux', arch: 'arm', fileNamePart: 'linux-armhf.tar.gz', target: 'fpcalc-linux-arm' },
    { id: 'macos', platform: 'darwin', arch: 'any', fileNamePart: 'macos-universal.tar.gz', target: 'fpcalc-macos' },
];

// 获取最新版本号
function getLatestVersion() {
    return new Promise((resolve, reject) => {
        https.get(GITHUB_RELEASES_URL, (res) => {
            if (res.statusCode === 302 || res.statusCode === 301) {
                const location = res.headers.location;
                const versionMatch = location.match(/tag\/(v[\d.]+)/);
                if (versionMatch) {
                    resolve(versionMatch[1]);
                } else {
                    reject(new Error('无法解析最新版本号: ' + location));
                }
            } else {
                reject(new Error('获取最新版本失败，状态码: ' + res.statusCode));
            }
        }).on('error', reject);
    });
}

// 下载文件
function downloadFile(url, dest) {
    return new Promise((resolve, reject) => {
        https.get(url, (res) => {
            if (res.statusCode === 302 || res.statusCode === 301) {
                downloadFile(res.headers.location, dest).then(resolve).catch(reject);
                return;
            }
            if (res.statusCode !== 200) {
                reject(new Error(`下载失败，状态码: ${res.statusCode}`));
                return;
            }
            const file = fs.createWriteStream(dest);
            res.pipe(file);
            file.on('finish', () => {
                file.close(() => resolve());
            });
            file.on('error', (err) => {
                fs.unlink(dest, () => reject(err));
            });
        }).on('error', reject);
    });
}

async function extractZip(filePath, destDir) {
    return new Promise((resolve, reject) => {
        fs.createReadStream(filePath)
            .pipe(unzipper.Extract({ path: destDir }))
            .on('close', resolve)
            .on('error', reject);
    });
}

/**
 * 递归查找文件名
 */
function findFile(dir, fileName) {
    const files = fs.readdirSync(dir);
    for (const file of files) {
        const fullPath = path.join(dir, file);
        const stat = fs.statSync(fullPath);
        if (stat.isDirectory()) {
            const found = findFile(fullPath, fileName);
            if (found) return found;
        } else if (file === fileName || (file === 'fpcalc.exe' && fileName === 'fpcalc')) {
            return fullPath;
        }
    }
    return null;
}

async function downloadPlatform(platformInfo, version, customTargetName) {
    const v = version.replace('v', '');
    const fileName = `chromaprint-fpcalc-${v}-${platformInfo.fileNamePart}`;
    const downloadUrl = `https://github.com/acoustid/chromaprint/releases/download/${version}/${fileName}`;
    const tempFilePath = path.join(TARGET_DIR, `temp-${platformInfo.id}-${fileName}`);

    console.log(`正在下载 [${platformInfo.id}]: ${fileName}...`);
    await downloadFile(downloadUrl, tempFilePath);

    const tempDir = path.join(TARGET_DIR, `extract-${platformInfo.id}`);
    if (!fs.existsSync(tempDir)) fs.mkdirSync(tempDir);

    if (fileName.endsWith('.zip')) {
        await extractZip(tempFilePath, tempDir);
    } else {
        execSync(`tar -xzf "${tempFilePath}" -C "${tempDir}"`);
    }

    const binaryBaseName = platformInfo.platform === 'win32' ? 'fpcalc.exe' : 'fpcalc';
    const fpcalcPath = findFile(tempDir, binaryBaseName);

    if (fpcalcPath) {
        const targetName = customTargetName || platformInfo.target;
        const finalPath = path.join(TARGET_DIR, targetName);
        fs.renameSync(fpcalcPath, finalPath);
        if (platformInfo.platform !== 'win32') {
            fs.chmodSync(finalPath, '755');
        }
        console.log(`成功安装: ${targetName}`);
    } else {
        throw new Error(`在解压后的文件中未找到 ${binaryBaseName}`);
    }

    // 清理
    fs.unlinkSync(tempFilePath);
    fs.rmSync(tempDir, { recursive: true, force: true });
}

function downloadGunzipFile(url, dest, redirectsLeft = 5) {
    return new Promise((resolve, reject) => {
        const client = url.startsWith('https:') ? https : http;
        const req = client.get(url, {
            headers: { 'User-Agent': 'lx-music-sync-server' },
            timeout: 120000,
        }, (res) => {
            const status = res.statusCode || 0;
            if ((status === 301 || status === 302 || status === 303 || status === 307 || status === 308) && res.headers.location) {
                res.resume();
                if (redirectsLeft <= 0) {
                    reject(new Error('ffmpeg 下载重定向次数过多'));
                    return;
                }
                const nextUrl = new URL(res.headers.location, url).toString();
                downloadGunzipFile(nextUrl, dest, redirectsLeft - 1).then(resolve, reject);
                return;
            }
            if (status !== 200) {
                res.resume();
                reject(new Error(`下载失败，状态码: ${status}`));
                return;
            }
            const gunzip = zlib.createGunzip();
            const file = fs.createWriteStream(dest);
            let settled = false;
            const fail = (err) => {
                if (settled) return;
                settled = true;
                file.destroy();
                gunzip.destroy();
                res.destroy();
                try { fs.unlinkSync(dest); } catch { /* ignore */ }
                reject(err);
            };
            res.on('error', fail);
            gunzip.on('error', fail);
            file.on('error', fail);
            file.on('finish', () => {
                if (settled) return;
                settled = true;
                resolve();
            });
            res.pipe(gunzip).pipe(file);
        });
        req.on('timeout', () => req.destroy(new Error('下载超时')));
        req.on('error', (err) => {
            try { fs.unlinkSync(dest); } catch { /* ignore */ }
            reject(err);
        });
    });
}

async function downloadFfmpeg(options = {}) {
    const isAll = Boolean(options.all);
    const targetDir = options.targetDir || TARGET_DIR;
    const platform = options.platform || os.platform();
    const arch = options.arch || os.arch();
    const genericName = platform === 'win32' ? 'ffmpeg.exe' : 'ffmpeg';

    if (!isAll && !options.force) {
        if (fs.existsSync(path.join(targetDir, genericName))) {
            console.log(`检测到 ${genericName} 已存在，跳过自动下载。`);
            return { ok: true, skipped: true, path: path.join(targetDir, genericName) };
        }
        const checkGlobal = spawnSync(platform === 'win32' ? 'where' : 'which', ['ffmpeg'], { encoding: 'utf8' });
        if (checkGlobal.status === 0) {
            console.log('检测到系统中已安装 ffmpeg，跳过自动下载。');
            return { ok: true, skipped: true, path: 'ffmpeg' };
        }
    }

    if (!fs.existsSync(targetDir)) {
        fs.mkdirSync(targetDir, { recursive: true });
    }

    const targets = isAll
        ? FFMPEG_PLATFORMS
        : FFMPEG_PLATFORMS.filter(item => item.platform === platform && item.arch === arch);

    if (!targets.length) {
        console.log(`未找到匹配当前平台 (${platform}-${arch}) 的预编译 ffmpeg 文件。`);
        return { ok: false, skipped: false };
    }

    let lastPath = null;
    for (const p of targets) {
        const finalName = isAll ? p.target : genericName;
        const finalPath = path.join(targetDir, finalName);
        const tmpPath = `${finalPath}.tmp-${process.pid}-${Date.now()}`;
        const url = `${FFMPEG_RELEASE_BASE}/${p.assetName}`;
        console.log(`正在下载 ffmpeg [${p.id}]: ${p.assetName}...`);
        await downloadGunzipFile(url, tmpPath);
        if (p.platform !== 'win32') {
            fs.chmodSync(tmpPath, 0o755);
        }
        fs.renameSync(tmpPath, finalPath);
        console.log(`成功安装 ffmpeg: ${finalName}`);
        lastPath = finalPath;
    }

    return { ok: true, skipped: false, path: lastPath };
}

async function main() {
    const isAll = process.argv.includes('--all');
    const wantFfmpeg = process.argv.includes('--ffmpeg');
    const wantFpcalc = !wantFfmpeg || process.argv.includes('--fpcalc');

    try {
        if (wantFfmpeg) {
            await downloadFfmpeg({ all: isAll });
            if (!wantFpcalc) {
                console.log('ffmpeg 任务完成！');
                return;
            }
        }

        if (!isAll) {
            // 环境检查：如果不是下载所有，则检查当前平台
            const platform = os.platform();
            const genericName = platform === 'win32' ? 'fpcalc.exe' : 'fpcalc';
            if (fs.existsSync(path.join(TARGET_DIR, genericName))) {
                console.log(`检测到 ${genericName} 已存在，跳过自动下载。`);
                return;
            }
            const checkGlobal = spawnSync(platform === 'win32' ? 'where' : 'which', ['fpcalc'], { encoding: 'utf8' });
            if (checkGlobal.status === 0) {
                console.log('检测到系统中已安装 fpcalc，跳过自动下载。');
                return;
            }
        }

        if (!fs.existsSync(TARGET_DIR)) {
            fs.mkdirSync(TARGET_DIR, { recursive: true });
        }

        console.log('正在查询最新版本...');
        const version = await getLatestVersion();
        console.log(`最新版本: ${version}`);

        if (isAll) {
            console.log('模式: 下载所有平台二进制文件');
            for (const p of PLATFORMS) {
                try {
                    await downloadPlatform(p, version); // 使用默认的平台特定名称
                } catch (err) {
                    console.error(`下载 ${p.id} 失败: ${err.message}`);
                }
            }
        } else {
            const platform = os.platform();
            const arch = os.arch();
            const p = PLATFORMS.find(item => item.platform === platform && (item.arch === 'any' || item.arch === arch));
            if (p) {
                // 单平台下载：使用通用名称 (fpcalc.exe / fpcalc)
                const genericName = platform === 'win32' ? 'fpcalc.exe' : 'fpcalc';
                await downloadPlatform(p, version, genericName);
            } else {
                console.log(`未找到匹配当前平台 (${platform}-${arch}) 的预编译文件。`);
            }
        }

        console.log('任务完成！');

    } catch (error) {
        console.error('任务失败:', error.message);
        process.exit(1);
    }
}

module.exports = {
    downloadFfmpeg,
    FFMPEG_PLATFORMS,
};

if (require.main === module) {
    main();
}
