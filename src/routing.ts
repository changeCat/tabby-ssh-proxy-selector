import { Preset, ProxyEndpoint, RoutingConfig } from './types'

export function readRouting (saved: any = {}): RoutingConfig {
    if (saved.routing) {
        const { presets, groups, profiles } = saved.routing
        if (!Array.isArray(presets)) { throw new Error('代理预设配置无效') }
        return {
            presets: presets.map(p => ({ ...p })),
            groups: Object.assign(Object.create(null), groups),
            profiles: Object.assign(Object.create(null), profiles),
        }
    }
    const profiles = Object.create(null)
    for (const id of Array.isArray(saved.selectedProfileIds) ? saved.selectedProfileIds : []) { profiles[id] = 'default' }
    return {
        presets: [{
            id: 'default', name: '默认代理', protocol: saved.protocol === 'http-connect' ? 'http-connect' : 'socks5',
            host: saved.host || '127.0.0.1', port: String(saved.port || '1080'),
        }],
        groups: Object.create(null), profiles,
    }
}

function groupValue (value: any): string {
    if (typeof value === 'string') { return value.trim() }
    if (Array.isArray(value)) { return value.map(groupValue).filter(Boolean).join(' / ') }
    return value ? groupValue(value.id || value.path || value.name) : ''
}

export function groupKey (p: any): string {
    const key = groupValue(p.group ?? p.grouping ?? p.groupPath ?? p.options?.group)
    return key ? 'group:' + key : 'ungrouped'
}

export type GroupDefinitions = Map<string, { name: string, parentGroupId?: string }>

export function groupDefinitions (store: any): GroupDefinitions {
    const definitions: GroupDefinitions = new Map()
    const groups = Array.isArray(store.groups) ? store.groups : []
    const legacy = Array.isArray(store.profileGroups) ? store.profileGroups : []
    for (const group of [...legacy, ...groups]) { definitions.set('group:' + group.id, group) }
    return definitions
}

export function * groupAncestry (key: string, definitions: GroupDefinitions): Generator<string> {
    const visited = new Set<string>()
    while (!visited.has(key)) {
        yield key
        visited.add(key)
        const parent = definitions.get(key)?.parentGroupId
        if (!parent || !definitions.has('group:' + parent)) { return }
        key = 'group:' + parent
    }
}

function ruleGroup (config: RoutingConfig, group: string, definitions: GroupDefinitions): string | undefined {
    for (const key of groupAncestry(group, definitions)) {
        if (config.groups[key]) { return key }
    }
}

export interface Route {
    choice: string
    source: string
    preset?: Preset
}

export function groupChoice (config: RoutingConfig, group: string, definitions: GroupDefinitions): string {
    const key = ruleGroup(config, group, definitions)
    return key ? config.groups[key] : 'native'
}

export function resolveRoute (config: RoutingConfig, profile: any, store: any, temporary?: string, definitions = groupDefinitions(store)): Route {
    const own = config.profiles[profile.id]
    const group = ruleGroup(config, groupKey(profile), definitions)
    const choice = temporary || own || (group && config.groups[group]) || 'native'
    const label = group === 'ungrouped' ? '未分组' : definitions.get(group)?.name || group?.slice(6)
    const source = temporary ? '仅本次' : own ? '单机规则' : group ? '分组 · ' + label : '默认线路'
    const preset = config.presets.find(item => item.id === choice)
    if (choice !== 'native' && choice !== 'direct' && !preset) { throw new Error('找不到所选代理预设，请重新选择线路') }
    return { choice, source, preset }
}

export function validateEndpoint (endpoint: ProxyEndpoint): void {
    if (endpoint.protocol !== 'socks5' && endpoint.protocol !== 'http-connect') { throw new Error('不支持的代理协议') }
    if (!endpoint.host.trim() || /[\s\/]/.test(endpoint.host) || !/^\d+$/.test(endpoint.port)
        || +endpoint.port < 1 || +endpoint.port > 65535) {
        throw new Error('请填写有效的代理主机和 1–65535 之间的端口')
    }
}

export function connectionFields (route: Route) {
    if (route.choice === 'native') { return undefined }
    const preset = route.preset
    if (preset) { validateEndpoint(preset) }
    const socks = preset?.protocol === 'socks5'
    const http = preset?.protocol === 'http-connect'
    return {
        proxyCommand: null, jumpHost: null,
        socksProxyHost: socks ? preset.host : null, socksProxyPort: socks ? Number(preset.port) : null,
        httpProxyHost: http ? preset.host : null, httpProxyPort: http ? Number(preset.port) : null,
    }
}

export function sessionProfile (profile: any, route: Route): any {
    const fields = connectionFields(route)
    return fields ? { ...profile, options: { ...profile.options, ...fields } } : profile
}

export function nativeConnection (options: any) {
    if (options.proxyCommand) { return { mode: 'command', host: options.proxyCommand } }
    if (options.jumpHost) { return { mode: 'jump', host: options.jumpHost } }
    if (options.socksProxyHost) { return { mode: 'socks5', host: options.socksProxyHost, port: Number(options.socksProxyPort || 1080) } }
    if (options.httpProxyHost) { return { mode: 'http-connect', host: options.httpProxyHost, port: Number(options.httpProxyPort || 8080) } }
    return { mode: 'direct' }
}

export function choiceForConnection (routing: RoutingConfig, connection: ReturnType<typeof nativeConnection>): string {
    if (connection.mode === 'direct') { return 'direct' }
    const matches = routing.presets.filter(p => p.protocol === connection.mode &&
        p.host === connection.host && Number(p.port) === connection.port)
    return matches.length === 1 ? matches[0].id : 'native'
}

// Stage all changes before updating any profile so a broken rule cannot partially apply a group.
export function syncProfileConnections (store: any, routing: RoutingConfig): () => void {
    const profiles: any[] = store.profiles || []
    const definitions = groupDefinitions(store)
    const edits = []
    for (const [index, profile] of profiles.entries()) {
        if (profile.type !== 'ssh' || !profile.id) { continue }
        const fields = connectionFields(resolveRoute(routing, profile, store, undefined, definitions))
        if (fields && Object.entries(fields).some(([key, value]) => profile.options?.[key] !== value)) {
            edits.push({ index, profile, next: { ...profile, options: { ...profile.options, ...fields } } })
        }
    }
    for (const { index, next } of edits) { profiles[index] = next }
    return () => {
        for (const { profile, next } of edits) {
            const index = profiles.indexOf(next)
            if (index >= 0) { profiles[index] = profile }
        }
    }
}

export function destination (options: any): string {
    const host = options.host || '?'
    return (host.includes(':') && !host.startsWith('[') ? '[' + host + ']' : host) + ':' + (options.port || 22)
}

export function proxyLabel (options: any, preset?: Preset): string {
    if (options.proxyCommand) { return 'SSH 代理命令' }
    if (options.jumpHost) { return 'SSH 跳板 · ' + options.jumpHost }
    const socks = !!options.socksProxyHost
    if (!socks && !options.httpProxyHost) { return '' }
    const host = socks ? options.socksProxyHost : options.httpProxyHost
    const port = socks ? options.socksProxyPort || 1080 : options.httpProxyPort || 8080
    const matches = preset && preset.host === host && +preset.port === +port && (preset.protocol === 'socks5') === socks
    const label = matches ? preset.name : socks ? 'SOCKS5' : 'HTTP CONNECT'
    return label + ' (' + destination({ host, port }) + ')'
}

export function pathLabel (options: any, preset?: Preset): string {
    return (proxyLabel(options, preset) || '直连') + ' → ' + destination(options)
}
