const { test } = require('node:test')
const assert = require('node:assert/strict')
const Module = require('node:module')
const { readRouting, resolveRoute, sessionProfile, nativeConnection, choiceForConnection } = require('../dist/routing')

const team = { id: 'servers', name: '服务器' }
const profile = Object.freeze({ id: 'host', type: 'ssh', group: team.id, options: Object.freeze({ host: 'example.test' }) })

test('legacy selections, group IDs and explicit direct overrides', () => {
    const store = { groups: [team] }
    const config = readRouting({ host: 'proxy.test', port: 1081, selectedProfileIds: ['host'] })
    assert.equal(resolveRoute(config, profile, store).preset.host, 'proxy.test')
    delete config.profiles.host
    assert.equal(sessionProfile(profile, resolveRoute(config, profile, store)), profile)
    config.groups['group:servers'] = 'default'
    assert.equal(resolveRoute(config, { ...profile, id: 'new' }, store).choice, 'default')
    config.profiles.host = 'direct'
    const native = { ...profile, options: { ...profile.options, socksProxyHost: 'old', httpProxyHost: 'old', proxyCommand: 'custom', jumpHost: 'jump' } }
    const direct = sessionProfile(native, resolveRoute(config, native, store))
    for (const key of ['socksProxyHost', 'httpProxyHost', 'proxyCommand', 'jumpHost']) {
        assert.equal(direct.options[key], null)
        assert.ok(native.options[key])
    }
    config.profiles.host = 'missing'
    assert.throws(() => resolveRoute(config, profile, store), /预设/)
})

function loadSettings () {
    const load = Module._load
    try {
        Module._load = function (id, ...args) {
            if (id === '@angular/core') { return { Component: () => target => target, Inject: () => () => {} } }
            if (id === 'tabby-core' || id === './ssh-proxy.service' || id === './plugin-update.service') { return {} }
            return load.call(this, id, ...args)
        }
        return require('../dist/settings-tab.component').ProxyManagerSettingsComponent
    } finally { Module._load = load }
}

test('native edits match one preset by protocol and endpoint and preserve custom connection methods', () => {
    const config = readRouting()
    const socks = config.presets[0]
    config.presets.push({ ...socks, id: 'web', protocol: 'http-connect' })
    const choice = options => choiceForConnection(config, nativeConnection(options))
    assert.equal(choice({ socksProxyHost: socks.host }), socks.id)
    assert.equal(choice({ httpProxyHost: socks.host, httpProxyPort: socks.port }), 'web')
    assert.equal(choice({ httpProxyHost: 'custom' }), 'native')
    assert.equal(choice({ proxyCommand: 'custom command' }), 'native')
    assert.equal(choice({ jumpHost: 'jump' }), 'native')
    config.presets.push({ ...socks, id: 'second' })
    assert.equal(choice({ socksProxyHost: socks.host }), 'native')
})

test('a failed settings save restores the previous host options and routing document', async () => {
    const manager = { routing: readRouting() }
    const original = manager.routing
    const store = { proxyManager: manager, profiles: [profile] }
    const settings = new (loadSettings())({ store, changed$: { subscribe: () => ({ unsubscribe () {} }) },
        save: async () => {
            assert.equal(store.profiles[0].options.socksProxyHost, '127.0.0.1')
            throw Error('disk full')
        } }, {}, {})
    settings.setRule(settings.draft.groups, 'group:servers', 'default')
    await settings.save()
    assert.equal(settings.message, 'disk full')
    assert.equal(store.profiles[0], profile)
    assert.equal(manager.routing, original)
})

test('settings keep the group preset through save and inherit it for newly added profiles', async () => {
    const Settings = loadSettings()
    const listeners = new Set()
    const store = { profiles: [profile], proxyManager: {} }
    let saved
    const config = {
        store,
        changed$: { subscribe (listener) {
            listeners.add(listener)
            return { unsubscribe: () => listeners.delete(listener) }
        } },
        async save () {
            saved = JSON.stringify(store.proxyManager)
            for (const listener of listeners) { listener() }
        },
    }
    const settings = new Settings(config, {}, {})
    const group = settings.groups[0].key
    settings.setRule(settings.draft.groups, group, 'default')
    assert.equal(settings.connectionChoice(profile.id, group), 'default')
    await settings.save()
    assert.equal(JSON.parse(saved).routing.groups[group], 'default')
    assert.equal(store.profiles[0].options.socksProxyHost, '127.0.0.1')
    assert.equal(store.profiles[0].options.socksProxyPort, 1080)
    settings.ngOnDestroy()
    store.proxyManager = JSON.parse(saved)

    const reopened = new Settings(config, {}, {})
    assert.equal(reopened.connectionChoice(profile.id, group), 'default')
    reopened.setRule(reopened.draft.profiles, profile.id, 'direct')
    reopened.groups[0].collapsed = true
    store.profiles.push({ ...profile, id: 'new' })
    for (const listener of listeners) { listener() }
    assert.equal(reopened.count, 2)
    assert.equal(reopened.groups[0].collapsed, true)
    assert.equal(reopened.draft.profiles.new, undefined)
    assert.equal(reopened.connectionChoice('new', group), 'default')
    assert.equal(reopened.connectionChoice(profile.id, group), 'direct')
    reopened.ngOnDestroy()
    assert.equal(listeners.size, 0)
})

test('settings nest SSH groups by parent ID and retain nested collapse state on refresh', () => {
    const Settings = loadSettings()
    const groups = [
        { id: 'east', name: '华东', parentGroupId: 'company' },
        { id: 'prod', name: '生产', parentGroupId: 'east' },
        { id: 'other-prod', name: '生产', parentGroupId: 'other' },
        { id: 'other', name: '个人' }, { id: 'company', name: '公司' },
        { id: 'empty', name: '无 SSH 连接' },
    ]
    const profiles = [
        { ...profile, id: 'a', group: 'prod' }, { ...profile, id: 'b', group: 'east' },
        { ...profile, id: 'c', group: 'other-prod' }, { ...profile, id: 'd', group: null },
        { id: 'local', type: 'local', group: 'empty' },
    ]
    let refresh
    const settings = new Settings({
        store: { groups, profiles },
        changed$: { subscribe (fn) { refresh = fn; return { unsubscribe () {} } } },
    }, {}, {})
    assert.equal(settings.count, 4)
    assert.deepEqual(settings.groups.map(node => node.name), ['未分组', ...['公司', '个人'].sort((a, b) => a.localeCompare(b))])
    const [ungrouped] = settings.groups
    const company = settings.groups.find(node => node.key === 'group:company')
    const other = settings.groups.find(node => node.key === 'group:other')
    const [east] = company.children
    assert.equal(east.name, '华东')
    assert.deepEqual(company.profiles, [])
    assert.deepEqual(east.profiles, [profiles[1]])
    assert.deepEqual(east.children.map(node => node.name), ['生产'])
    assert.equal(east.children[0].key, 'group:prod')
    assert.deepEqual(east.children[0].profiles, [profiles[0]])
    assert.deepEqual(other.children[0].profiles, [profiles[2]])
    assert.deepEqual(ungrouped.profiles, [profiles[3]])

    east.collapsed = true
    groups[0].parentGroupId = 'other'
    refresh()
    const moved = settings.groups.find(node => node.key === 'group:other').children
    assert.equal(moved.find(node => node.key === 'group:east').collapsed, true)
    assert.ok(!settings.groups.some(node => node.key === 'group:company'))
})

test('nested SSH routes use the nearest group rule, including explicit native and direct choices', () => {
    const store = { profileGroups: [{ id: 'root', name: 'OCI' }], groups: [
        { id: 'lon', name: 'LON', parentGroupId: 'root' },
        { id: 'prod', name: '生产', parentGroupId: 'lon' },
        { id: 'orphan', parentGroupId: 'missing' },
        { id: 'a', parentGroupId: 'b' }, { id: 'b', parentGroupId: 'a' },
    ] }
    const routing = readRouting()
    const host = { ...profile, group: 'prod' }
    const route = (p = host) => resolveRoute(routing, p, store)
    routing.groups['group:root'] = 'default'
    assert.equal(route().source, '分组 · OCI')
    assert.equal(route().choice, 'default')
    routing.groups['group:lon'] = 'native'
    assert.equal(route().source, '分组 · LON')
    assert.equal(route().choice, 'native')
    routing.groups['group:prod'] = 'direct'
    assert.equal(route().choice, 'direct')
    routing.profiles[host.id] = 'native'
    assert.equal(route().source, '单机规则')
    assert.equal(resolveRoute(routing, host, store, 'default').source, '仅本次')
    delete routing.profiles[host.id]
    for (const group of [null, 'orphan', 'a']) { assert.equal(route({ ...host, group }).source, '默认线路') }
    routing.groups['group:b'] = 'default'
    assert.equal(route({ ...host, group: 'a' }).choice, 'default')
})

test('saving a top-level rule reaches nested SSH profiles and tracks newly added or moved groups', async () => {
    const store = { proxyManager: {}, groups: [{ id: 'oci', name: 'OCI' }, { id: 'other', name: 'Other' },
        { id: 'lon', name: 'LON', parentGroupId: 'oci' }, { id: 'prod', name: 'Production', parentGroupId: 'lon' }],
        profiles: [{ ...profile, group: 'prod' }, { ...profile, id: 'outside', group: 'other' },
            { ...profile, id: 'exception', group: 'prod' }, { ...profile, id: 'middle', group: 'lon' }] }
    let refresh
    const config = { store, changed$: { subscribe (fn) { refresh = fn; return { unsubscribe () {} } } },
        save: async () => refresh() }
    const settings = new (loadSettings())(config, { getConfigProxyForProfile: p => p }, {})
    const root = settings.groups.find(g => g.key === 'group:oci')
    assert.equal(root.profiles.length, 0)
    assert.equal(root.children[0].parentKey, root.key)
    settings.inspect(store.profiles[0])
    settings.draft.groups['group:prod'] = 'direct'
    settings.draft.groups['group:lon'] = 'native'
    settings.draft.groups['group:other'] = 'native'
    settings.draft.profiles.exception = 'direct'
    settings.draft.profiles.middle = 'native'
    settings.draft.profiles.outside = 'native'
    settings.setRule(settings.draft.groups, root.key, 'default')
    assert.equal(settings.connectionChoice('exception', 'group:prod'), 'direct')
    assert.equal(settings.groupRouteChoice('group:lon'), 'native')
    settings.setGroupFollow(root, true)
    assert.equal(settings.previewSource, '分组 · OCI')
    assert.equal(settings.groupRouteChoice('group:lon'), 'default')
    assert.equal(settings.groupRouteChoice('group:prod'), 'default')
    assert.equal(settings.connectionChoice('host', 'group:prod'), 'default')
    assert.equal(settings.connectionChoice('exception', 'group:prod'), 'default')
    assert.equal(settings.connectionChoice('middle', 'group:lon'), 'default')
    await settings.save()
    assert.equal(store.profiles[0].options.socksProxyHost, '127.0.0.1')
    assert.equal(store.profiles[1].options.socksProxyHost, undefined)
    assert.deepEqual({ ...store.proxyManager.routing.groups }, { 'group:other': 'native', 'group:oci': 'default' })
    assert.deepEqual({ ...store.proxyManager.routing.profiles }, { outside: 'native' })
    for (const p of store.profiles.filter(p => p.id !== 'outside')) {
        assert.equal(p.options.socksProxyHost, '127.0.0.1')
    }

    const lon = root.children[0]
    settings.setGroupFollow(lon, false)
    settings.setRule(settings.draft.groups, lon.key, 'direct')
    assert.equal(settings.connectionChoice('host', 'group:prod'), 'default')
    settings.setGroupFollow(lon.children[0], true)
    assert.equal(settings.previewSource, '分组 · LON')
    assert.equal(settings.connectionChoice('host', 'group:prod'), 'direct')
    assert.equal(settings.groupRouteChoice('group:prod'), 'direct')
    settings.setGroupFollow(lon, true)
    assert.equal(settings.draft.groups['group:lon'], undefined)
    assert.equal(settings.groupRouteChoice('group:prod'), 'default')
    assert.equal(settings.previewSource, '分组 · OCI')
    store.groups.push({ id: 'sin', name: 'SIN', parentGroupId: 'oci' })
    store.profiles.push({ ...profile, id: 'new', group: 'sin' })
    store.groups.find(g => g.id === 'lon').parentGroupId = 'other'
    refresh()
    assert.equal(settings.connectionChoice('new', 'group:sin'), 'default')
    assert.equal(settings.connectionChoice('host', 'group:prod'), 'native')
    assert.equal(resolveRoute(store.proxyManager.routing, store.profiles.at(-1), store).source, '分组 · OCI')
})

test('group follow toggles cascade, preserve per-host routes on opt-out, and survive reopening', async () => {
    const routing = readRouting()
    routing.groups['group:oci'] = 'default'
    routing.groups['group:lon'] = 'native'
    routing.profiles.manual = 'direct'
    const store = { proxyManager: { routing }, groups: [{ id: 'oci', name: 'OCI' }, { id: 'lon', name: 'LON', parentGroupId: 'oci' }],
        profiles: ['following', 'manual'].map(id => ({ ...profile, id, group: 'lon' })) }
    const config = { store, changed$: { subscribe: () => ({ unsubscribe () {} }) }, save: async () => {} }
    const Settings = loadSettings()
    const settings = new Settings(config, {}, {})
    const [root] = settings.groups
    assert.equal(root.followState, 'some')
    assert.equal(settings.connectionChoice('following', 'group:lon'), 'native')
    settings.setGroupFollow(root, false)
    assert.equal(root.followState, 'none')
    assert.equal(settings.draft.groups['group:oci'], 'default')
    assert.deepEqual({ ...settings.draft.profiles }, { following: 'native', manual: 'direct' })
    settings.setRule(settings.draft.groups, root.key, 'direct')
    assert.equal(settings.groupRouteChoice('group:lon'), 'native')
    await settings.save()
    assert.equal(settings.hasError, false)
    const reopened = new Settings(config, {}, {})
    assert.equal(reopened.groups[0].followState, 'none')
    reopened.setGroupFollow(reopened.groups[0], true)
    assert.equal(reopened.groups[0].followState, 'all')
    assert.deepEqual({ ...reopened.draft.groups }, { 'group:oci': 'direct' })
    assert.deepEqual({ ...reopened.draft.profiles }, {})
    reopened.setRule(reopened.draft.groups, 'group:oci', 'default')
    await reopened.save()
    for (const host of store.profiles) {
        assert.equal(reopened.connectionChoice(host.id, 'group:lon'), 'default')
        assert.equal(host.options.socksProxyHost, '127.0.0.1')
    }
})

test('sync reordering profiles preserves native group, subgroup and connection display order', () => {
    const groups = [{ id: 'root', name: 'Team' }, { id: 'z', name: 'Zulu', parentGroupId: 'root' },
        { id: 'a', name: 'Alpha', parentGroupId: 'root' }]
    const profiles = [{ ...profile, id: 'z2', name: 'ZZ', group: 'z' }, { ...profile, id: 'a1', name: 'A', group: 'a' },
        { ...profile, id: 'z1', name: 'AA', group: 'z' }, { ...profile, id: 'none', group: null }]
    let refresh
    const settings = new (loadSettings())({ store: { groups, profiles },
        changed$: { subscribe (fn) { refresh = fn; return { unsubscribe () {} } } } }, {}, {})
    function verify() {
        assert.deepEqual(settings.groups.map(g => g.key), ['ungrouped', 'group:root'])
        assert.deepEqual(settings.groups[1].children.map(g => g.key), ['group:a', 'group:z'])
        assert.deepEqual(settings.groups[1].children[1].profiles.map(p => p.id), ['z1', 'z2'])
    }
    verify()
    profiles.reverse()
    refresh()
    verify()
})

test('optional proxy credentials survive blank password edits and require a complete pair', async () => {
    const Settings = loadSettings()
    const config = { store: { proxyManager: {} }, changed$: { subscribe: () => ({ unsubscribe () {} }) }, save: async () => {} }
    const settings = new Settings(config, {}, {})
    settings.editor.authEnabled = true
    settings.passwordEdits[settings.editor.id] = 'draft-password'
    await settings.save()
    assert.equal(settings.hasError, true)
    assert.equal(config.store.proxyManager.routing, undefined)

    settings.clearAuthentication(settings.editor)
    settings.editor.authEnabled = true
    settings.editor.username = 'alice'
    await settings.save()
    assert.equal(settings.hasError, true)
    settings.editor.encryptedPassword = 'previously-encrypted'
    await settings.save()
    assert.equal(settings.hasError, false)
    const saved = config.store.proxyManager.routing.presets[0]
    assert.equal(saved.encryptedPassword, 'previously-encrypted')
    settings.editor.authEnabled = false
    await settings.save()
    const reopened = new Settings(config, {}, {})
    assert.equal(reopened.usesAuthentication(reopened.editor), false)
    assert.equal(reopened.editor.username, 'alice')
    assert.equal(reopened.editor.encryptedPassword, saved.encryptedPassword)
    reopened.ngOnDestroy()
    settings.editor.authEnabled = true
    settings.editor.username = ''
    await settings.save()
    assert.equal(settings.hasError, true)
    assert.equal(saved.username, 'alice')

    settings.clearAuthentication(settings.editor)
    await settings.save()
    assert.equal(settings.hasError, false)
    assert.equal(config.store.proxyManager.routing.presets[0].encryptedPassword, undefined)
    assert.equal(config.store.proxyManager.routing.presets[0].username, undefined)
})

test('normal login, retries and concurrent temporary tabs stay isolated', async () => {
    class Tab {
        async initializeSession (failFirst = false) {
            this.failNext = failFirst
            if (failFirst) { await this.setupOneSession(null, this.profile).catch(() => {}) }
            return this.setupOneSession(null, this.profile)
        }
        async setupOneSession (_, received, multiplex = true) {
            await new Promise(resolve => setImmediate(resolve))
            this.paths.push(received.options.httpProxyHost || received.options.socksProxyHost || 'direct')
            this.multiplex = multiplex
            if (this.failNext) {
                this.failNext = false
                throw Error('retry')
            }
            return { profile: received }
        }
    }
    const angular = { Injectable: () => target => target, Inject: () => () => {} }
    const load = Module._load
    let Service
    try {
        Module._load = function (id, ...args) {
            if (id === '@angular/core') { return angular }
            if (id === 'tabby-ssh') { return { SSHTabComponent: Tab } }
            if (id === 'tabby-core') { return {} }
            return load.call(this, id, ...args)
        }
        Service = require('../dist/ssh-proxy.service').SSHProxyService
    } finally { Module._load = load }

    const tabs = []
    const app = { openNewTab: ({ inputs }) => {
        const tab = Object.assign(new Tab(), inputs, { paths: [] })
        tabs.push(tab)
        return tab
    } }
    const profiles = {
        newTabParametersForProfile: async p => ({ inputs: { profile: { ...p } } }),
        getConfigProxyForProfile: p => ({ ...p, options: { ...p.options } }),
        newProfile: async p => { p.id = 'new-host'; store.profiles.push(p) },
        writeProfile: async p => { store.profiles[store.profiles.findIndex(saved => saved.id === p.id)] = p },
    }
    const routing = readRouting()
    routing.groups['group:servers'] = 'default'
    const store = { proxyManager: { routing }, profiles: [profile], groups: [team] }
    const service = new Service({ store }, profiles, app)
    const native = { ...profile, id: 'outside', group: 'other' }
    const normal = app.openNewTab(await profiles.newTabParametersForProfile(native))
    await service.openOnce(profile, { choice: 'direct' })
    await service.openOnce(profile, { choice: 'default', preset: { ...routing.presets[0], host: 'temp' } })
    await Promise.all(tabs.map(tab => tab.initializeSession(true)))
    assert.deepEqual(normal.paths, ['direct', 'direct'])
    assert.deepEqual(tabs[1].paths, ['direct', 'direct'])
    assert.deepEqual(tabs[2].paths, ['temp', 'temp'])
    assert.equal(tabs[2].multiplex, false)
    assert.equal(normal.multiplex, true)
    await tabs[1].initializeSession()
    assert.deepEqual(tabs[1].paths, ['direct', 'direct', '127.0.0.1'])
    routing.profiles.host = 'direct'
    await tabs[1].initializeSession()
    assert.equal(tabs[1].paths.at(-1), 'direct')
    assert.match(service.recent.get('host').path, /^直连/)
    assert.deepEqual(profile.options, { host: 'example.test' })

    // A newly added host uses the group preset even with a native direct connection.
    const added = { ...profile, id: '', options: { ...profile.options } }
    await profiles.newProfile(added)
    assert.equal(added.options.socksProxyHost, '127.0.0.1')
    const addedTab = app.openNewTab(await profiles.newTabParametersForProfile(added))
    await addedTab.initializeSession()
    assert.deepEqual(addedTab.paths, ['127.0.0.1'])
    assert.equal(service.recent.get(added.id).source, '分组 · 服务器')
    const edit = { ...added, options: { host: 'example.test' } }
    service.stageConnectionEdit(profiles.getConfigProxyForProfile(edit), { mode: 'direct' })
    assert.equal(service.savedRoute(added).choice, 'default')
    await profiles.writeProfile(edit)
    assert.equal(service.savedRoute(edit).choice, 'direct')
    assert.equal(store.proxyManager.routing.groups['group:servers'], 'default')
    assert.equal(edit.options.socksProxyHost, null)
    await addedTab.initializeSession()
    assert.equal(addedTab.paths.at(-1), 'direct')
})

test('the SSH editor keeps the native connection picker and saves native edits under a group rule', () => {
    const load = Module._load
    let registerSSHProfileEditor
    try {
        Module._load = function (id, ...args) {
            if (id === '@angular/core') {
                return { Component: () => target => target, Inject: () => () => {}, ViewChild: () => () => {}, InjectionToken: class {} }
            }
            if (id === 'tabby-core' || id === './ssh-proxy.service') { return {} }
            return load.call(this, id, ...args)
        }
        registerSSHProfileEditor = require('../dist/ssh-profile-editor.component').registerSSHProfileEditor
    } finally { Module._load = load }

    class NativeEditor {
        mode = 'SOCKS proxy'
        getConnectionDropdownTitle () { return this.mode }
        save () { if (this.mode === 'Direct') { this.profile.options.socksProxyHost = null } }
    }
    const provider = { settingsComponent: NativeEditor }
    const routing = readRouting()
    routing.groups['group:servers'] = 'default'
    const edits = []
    const runtime = { supported: true, savedRoute: p => resolveRoute(routing, p, { groups: [team] }),
        stageConnectionEdit: (p, connection) => edits.push([p.id, connection]) }
    const nativeType = registerSSHProfileEditor({ providerForProfile: () => provider }, runtime)
    assert.equal(nativeType, NativeEditor)
    const native = new NativeEditor()
    const open = profile => {
        const wrapper = new provider.settingsComponent(nativeType, runtime)
        wrapper.profile = profile
        wrapper.fields = { createComponent (type) {
            assert.equal(type, NativeEditor)
            return { instance: native }
        } }
        wrapper.ngOnInit()
        return wrapper
    }
    const edited = { ...profile, options: { ...profile.options, socksProxyHost: 'native.test' } }
    const wrapper = open(edited)
    assert.match(wrapper.routeLabel, /默认代理 · SOCKS5（分组 · 服务器）/)
    assert.equal(edited.options.socksProxyHost, '127.0.0.1')
    assert.equal(native.getConnectionDropdownTitle(), 'SOCKS proxy')
    wrapper.save()
    assert.deepEqual(edits, [])
    native.mode = 'Direct'
    wrapper.save()
    assert.equal(native.getConnectionDropdownTitle(), 'Direct')
    assert.equal(edited.options.socksProxyHost, null)
    assert.deepEqual(edits, [[edited.id, { mode: 'direct' }]])
    assert.equal(runtime.savedRoute(edited).choice, 'default')
    routing.profiles[edited.id] = 'direct'
    assert.match(open(edited).routeLabel, /直连（单机规则）/)
    routing.profiles[edited.id] = 'native'
    assert.equal(open(edited).routeLabel, '')
    assert.equal(open({ ...edited, id: '' }).routeLabel, '')
})
