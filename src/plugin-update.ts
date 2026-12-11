import { createHash } from 'crypto'
import { execFile } from 'child_process'
import { copyFile, lstat, mkdtemp, realpath, rm, writeFile } from 'fs/promises'
import { createRequire } from 'module'
import { tmpdir } from 'os'
import { join, resolve } from 'path'
import { promisify } from 'util'

const run = promisify(execFile)
const { name, version: runningVersion } = require('../package.json')
const repository = 'changeCat/tabby-ssh-proxy-selector'
const latestRelease = 'https://api.github.com/repos/' + repository + '/releases/latest'
const stableTag = /^v(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)$/
const maxArchive = 32 * 1024 * 1024

export interface PluginUpdate {
    version: string
    size?: number
    digest: string
}

function downloadURL (version: string): string {
    return 'https://github.com/' + repository + '/releases/download/v' + version + '/' + name + '-' + version + '.zip'
}

function tabbyNetwork () {
    const resources = (process as NodeJS.Process & { resourcesPath: string }).resourcesPath
    return createRequire(join(resources, 'app.asar', 'package.json'))('@electron/remote')
}

export async function download (url: string, limit: number, followRedirects: boolean, electron = tabbyNetwork()): Promise<Buffer> {
    const req = electron.net.request({
        url, session: electron.getCurrentWebContents().session, credentials: 'omit',
        redirect: followRedirects ? 'follow' : 'error', cache: 'no-store',
        headers: { 'User-Agent': name },
    })
    let timer: ReturnType<typeof setTimeout>
    try {
        return await new Promise<Buffer>((resolve, reject) => {
            const stop = (message: string, status?: number) => { reject(Object.assign(new Error(message), { status })); req.abort() }
            timer = setTimeout(() => stop('连接 GitHub 超时，请重试。'), 60000)
            req.on('error', reject)
            req.on('response', response => {
                response.on('error', reject)
                response.on('aborted', () => reject(new Error('下载中断，请重试。')))
                if (response.statusCode !== 200) { stop('GitHub 返回 HTTP ' + response.statusCode, response.statusCode); return }
                const chunks: Buffer[] = []
                let size = 0
                // Adding a data listener starts the remote stream immediately.
                response.on('end', () => resolve(Buffer.concat(chunks)))
                response.on('data', chunk => {
                    size += chunk.length
                    if (size > limit) { stop('GitHub 响应超过大小限制。'); return }
                    chunks.push(Buffer.from(chunk))
                })
            })
            req.end()
        })
    } finally { clearTimeout(timer) }
}

function isNewer (tag: string, current: string): boolean {
    const currentParts = current.split('.').map(Number)
    const difference = tag.slice(1).split('.').map((part, index) => Number(part) - currentParts[index]).find(value => value !== 0)
    return difference > 0
}

async function checkReleasePage (current: string, readPage: (url: string) => Promise<string>): Promise<PluginUpdate | null> {
    const base = 'https://github.com/' + repository + '/releases'
    const page = await readPage(base + '/latest')
    const head = page.split(/<\/head>/i, 1)[0]
    const href = /<meta\b[^>]*\bproperty="og:url"[^>]*\bcontent="([^"]+)"/i.exec(head)?.[1]
    const tag = href?.split('/').pop()
    if (!tag || !stableTag.test(tag) || new URL(href, base).href !== base + '/tag/' + tag) {
        throw new Error('无法从 GitHub 发布页确认正式版本。')
    }
    if (!isNewer(tag, current)) return null
    const assetPath = '/' + repository + '/releases/download/' + tag + '/' + name + '-' + tag.slice(1) + '.zip'
    const assets = await readPage(base + '/expanded_assets/' + tag)
    const rows = assets.match(/<li\b[^>]*>[\s\S]*?<\/li>/gi) || []
    const row = rows.find(item => item.includes('href="' + assetPath + '"'))
    const digest = row && /<clipboard-copy\b[^>]*\bvalue="(sha256:[a-f0-9]{64})"/i.exec(row)?.[1]
    if (!digest) throw new Error('发布页缺少该安装包的 SHA-256，请稍后重试。')
    return { version: tag.slice(1), digest }
}

export async function checkUpdate (current = runningVersion, get = download): Promise<PluginUpdate | null> {
    let release
    try {
        release = JSON.parse((await get(latestRelease, 1024 * 1024, false)).toString('utf8'))
    } catch (error) {
        if (error.status !== 403 && error.status !== 429) { throw error }
        return checkReleasePage(current, async url => (await get(url, 1024 * 1024, true)).toString('utf8'))
    }
    const tag = release.tag_name
    if (release.draft || release.prerelease || !stableTag.test(tag)) { throw new Error('GitHub 正式版本信息无效。') }
    const version = tag.slice(1)
    if (!isNewer(tag, current)) { return null }
    const asset = release.assets?.find(item => item.name === name + '-' + version + '.zip' && item.state === 'uploaded')
    if (asset?.browser_download_url !== downloadURL(version) || !/^sha256:[a-f0-9]{64}$/.test(asset.digest) ||
        !Number.isSafeInteger(asset.size) || asset.size <= 0 || asset.size > maxArchive) {
        throw new Error('该版本缺少可校验的安装包，请稍后重新检查。')
    }
    return { version, size: asset.size, digest: asset.digest }
}

export async function installUpdate (plugins: string, update: PluginUpdate, get = download): Promise<void> {
    const windows = process.platform === 'win32'
    if (!windows && process.platform !== 'darwin') { throw new Error('插件内安装目前支持 Windows 和 macOS。') }
    const target = join(plugins, 'node_modules', name)
    const running = resolve(__dirname, '..')
    if (!(await lstat(target)).isDirectory() || await realpath(target) !== await realpath(running)) {
        throw new Error('当前插件来自其他位置，请在原安装目录更新。')
    }
    const bytes = await get(downloadURL(update.version), update.size ?? maxArchive, true)
    if ((update.size !== undefined && bytes.length !== update.size) || 'sha256:' + createHash('sha256').update(bytes).digest('hex') !== update.digest) {
        throw new Error('安装包 SHA-256 校验失败，请重新检查更新。')
    }
    const temp = await mkdtemp(join(tmpdir(), 'tabby-ssh-proxy-update-'))
    try {
        const zip = join(temp, 'release.zip')
        await writeFile(zip, bytes)
        const tar = windows ? join(process.env.SystemRoot, 'System32', 'tar.exe') : '/usr/bin/tar'
        const archive = name + '.tgz'
        const payload = await run(tar, ['-xOf', zip, archive], { encoding: 'buffer', maxBuffer: maxArchive, windowsHide: true })
        if (!payload.stdout.length) { throw new Error('发布包缺少插件文件。') }
        await writeFile(join(temp, archive), payload.stdout)

        // Run the currently installed helper from outside the directory it replaces.
        const script = windows ? 'install.cmd' : 'install.command'
        await copyFile(join(running, 'scripts', script), join(temp, script))
        const shell = windows ? join(process.env.SystemRoot, 'System32', 'cmd.exe') : '/bin/sh'
        await run(shell, windows ? ['/d', '/c', script] : [script], {
            cwd: temp, windowsHide: true, env: {
                ...process.env, TABBY_PROXY_UPDATE_PLUGINS: plugins,
                TABBY_PROXY_UPDATE_VERSION: update.version, TABBY_PROXY_RUNNING_VERSION: runningVersion,
            },
        })
    } finally { await rm(temp, { recursive: true, force: true }) }
}
