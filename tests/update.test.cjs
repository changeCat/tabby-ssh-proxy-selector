const { test } = require('node:test')
const assert = require('node:assert/strict')
const { checkUpdate } = require('../dist/plugin-update')

const name = 'tabby-ssh-proxy-selector-0.0.10.zip'
const url = 'https://github.com/changeCat/tabby-ssh-proxy-selector/releases/download/v0.0.10/' + name
const asset = { name, browser_download_url: url, state: 'uploaded', size: 42, digest: 'sha256:' + 'a'.repeat(64) }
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
