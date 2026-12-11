const { test } = require('node:test')
const assert = require('node:assert/strict')
const { checkUpdate, download } = require('../dist/plugin-update')
const { EventEmitter } = require('node:events')

const name = 'tabby-ssh-proxy-selector-0.0.10.zip'
const url = 'https://github.com/changeCat/tabby-ssh-proxy-selector/releases/download/v0.0.10/' + name
const asset = { name, browser_download_url: url, state: 'uploaded', size: 42, digest: 'sha256:' + 'a'.repeat(64) }

test('限流时从正式发布页检查，只接受匹配 ZIP 的 SHA-256', async () => {
    const base = 'https://github.com/changeCat/tabby-ssh-proxy-selector/releases'
    const latest = base + '/latest'
    const assets = base + '/expanded_assets/v0.0.10'
    const page = '<head><meta property="og:url" content="/changeCat/tabby-ssh-proxy-selector/releases/tag/v0.0.10"></head>'
    const checksum = '<clipboard-copy value="' + asset.digest + '"></clipboard-copy>'
    const zip = '<a href="' + new URL(url).pathname + '">ZIP</a>'
    const other = '<li><a href="/other.zip">Other</a>' + checksum + '</li>'
    let rows = other + '<li>' + zip + checksum + '</li>'
    let status = 403
    const calls = []
    const get = async (endpoint, limit, redirects) => {
        if (endpoint.startsWith('https://api.github.com/')) throw Object.assign(new Error('HTTP ' + status), { status })
        assert.equal(redirects, true)
        calls.push(endpoint)
        assert.ok(endpoint === latest || endpoint === assets)
        const bytes = Buffer.from(endpoint === latest ? page : rows)
        return bytes
    }
    const check = current => checkUpdate(current, get)
    assert.deepEqual(await check('0.0.1'), { version: '0.0.10', digest: asset.digest })
    assert.deepEqual(calls, [latest, assets])
    calls.length = 0
    status = 429
    assert.equal(await check('0.0.10'), null)
    assert.deepEqual(calls, [latest])
    rows = other + '<li>' + zip + '</li>'
    await assert.rejects(check('0.0.1'), /SHA-256/)
    status = 500
    await assert.rejects(check('0.0.1'), /HTTP 500/)
})


test('a short Electron response can finish as soon as its data listener is attached', { timeout: 2000 }, async () => {
    const request = new EventEmitter()
    const response = new EventEmitter()
    response.statusCode = 200
    response.on = function (event, listener) {
        EventEmitter.prototype.on.call(this, event, listener)
        if (event === 'data') { this.emit('data', Buffer.from('ok')); this.emit('end') }
        return this
    }
    request.end = () => request.emit('response', response)
    const electron = { net: { request: () => request }, getCurrentWebContents: () => ({ session: {} }) }
    assert.equal((await download(url, 16, false, electron)).toString(), 'ok')
})
function check (current, overrides = {}) {
    return checkUpdate(current, async (url, limit, redirects) => {
        assert.equal(url, 'https://api.github.com/repos/changeCat/tabby-ssh-proxy-selector/releases/latest')
        assert.equal(redirects, false)
        return Buffer.from(JSON.stringify({ tag_name: 'v0.0.10', assets: [asset], ...overrides }))
    })
}

test('offer only a newer stable release and compare version numbers numerically', async () => {
    assert.deepEqual(await check('0.0.9'), { version: '0.0.10', size: 42, digest: asset.digest })
    assert.equal(await check('0.0.10'), null)
    assert.equal(await check('0.1.0'), null)
    for (const invalid of [{ prerelease: true }, { draft: true }, { tag_name: 'v0.1.0-beta' }]) {
        await assert.rejects(check('0.0.9', invalid), /正式版本/)
    }
})

test('require an uploaded archive with the expected origin, filename, size and SHA-256', async () => {
    for (const assets of [[], [{ ...asset, digest: null }], [{ ...asset, size: 0 }],
        [{ ...asset, state: 'new' }], [{ ...asset, browser_download_url: 'https://example.com/package.zip' }]]) {
        await assert.rejects(check('0.0.9', { assets }), /安装包/)
    }
})
