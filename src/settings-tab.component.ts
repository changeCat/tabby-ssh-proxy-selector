import { Component, Inject } from '@angular/core'
import { ConfigService, ProfilesService } from 'tabby-core'
import { randomUUID } from 'crypto'
import { SSHProxyService } from './ssh-proxy.service'
import {
    destination, groupAncestry, groupChoice, groupDefinitions, GroupDefinitions, groupKey,
    pathLabel, readRouting, resolveRoute, sessionProfile, syncProfileConnections, validateEndpoint,
} from './routing'
import { testConnection } from './connection-test'
import { storePassword } from './proxy-credentials'
import { Preset, RoutingConfig, usesAuthentication } from './types'
import { styles, template } from './settings-view'
import { PluginUpdateService } from './plugin-update.service'

interface ProfileGroupNode {
    key: string
    parentKey?: string
    followState?: 'all' | 'some' | 'none'
    name: string
    children: ProfileGroupNode[]
    profiles: any[]
    collapsed: boolean
    panelId: string
}

@Component({ selector: 'proxy-manager-settings', standalone: false, template, styles: [styles] })
export class ProxyManagerSettingsComponent {
    draft: RoutingConfig
    editor?: Preset
    readonly endpointLabel = destination
    readonly usesAuthentication = usesAuthentication
    passwordEdits: Record<string, string> = Object.create(null)
    groups: ProfileGroupNode[] = []
    private groupNodes = new Map<string, ProfileGroupNode>()
    private definitions: GroupDefinitions
    private childKeys = new Map<string, string[]>()
    count = 0
    dirty = false
    saving = false
    message = ''
    hasError = false
    active: any
    private fullProfile: any
    temporary = ''
    previewPath = ''
    previewSource = ''
    steps: string[] = []
    actionError = ''
    testing = false
    opening = false
    private revision = 0
    private savedProfileRules: Record<string, string>
    private readonly configChanges: { unsubscribe (): void }

    constructor (
        @Inject(ConfigService) private config: ConfigService,
        @Inject(ProfilesService) private profiles: ProfilesService,
        @Inject(SSHProxyService) public runtime: SSHProxyService,
        @Inject(PluginUpdateService) public updater: PluginUpdateService,
    ) {
        this.draft = readRouting(config.store.proxyManager)
        this.savedProfileRules = { ...this.draft.profiles }
        this.editor = this.draft.presets[0]
        this.refreshGroups()
        this.configChanges = config.changed$.subscribe(() => {
            // A native editor may save while this page has unrelated unsaved changes.
            const latest = readRouting(this.config.store.proxyManager).profiles
            for (const id of new Set([...Object.keys(latest), ...Object.keys(this.savedProfileRules)])) {
                if (this.draft.profiles[id] !== this.savedProfileRules[id]) { continue }
                if (latest[id]) { this.draft.profiles[id] = latest[id] }
                else { delete this.draft.profiles[id] }
            }
            this.savedProfileRules = { ...latest }
            this.refreshGroups()
        })
    }

    ngOnDestroy (): void {
        this.configChanges.unsubscribe()
    }

    groupId (_index: number, group: { key: string }): string { return group.key }
    presetId (_index: number, preset: { id: string }): string { return preset.id }

    get routeChoices (): { id: string, name: string }[] {
        return [{ id: 'direct', name: '不使用代理' }, { id: 'native', name: '按 SSH 配置连接' }, ...this.draft.presets]
    }

    choiceName (id: string, choices: { id: string, name: string }[]): string {
        return choices.find(choice => choice.id === id)?.name ?? '预设缺失'
    }

    private refreshGroups (): void {
        const store = this.config.store
        const ssh = (store.profiles || []).filter(p => p.type === 'ssh' && p.id)
        this.count = ssh.length
        const definitions = groupDefinitions(store)
        this.definitions = definitions
        this.childKeys.clear()
        for (const [key, group] of definitions) {
            if (!group.parentGroupId) { continue }
            const parent = 'group:' + group.parentGroupId
            const children = this.childKeys.get(parent) ?? []
            children.push(key)
            this.childKeys.set(parent, children)
        }
        const nodes = new Map<string, ProfileGroupNode>()
        const roots: ProfileGroupNode[] = []
        for (const profile of ssh) {
            const leaf = groupKey(profile)
            const branch: ProfileGroupNode[] = []
            let parent: ProfileGroupNode | undefined
            for (const key of groupAncestry(leaf, definitions)) {
                parent = nodes.get(key)
                if (parent) { break }
                const group = definitions.get(key)
                branch.push({
                    key, name: group?.name || (key === 'ungrouped' ? '未分组' : key.slice(6)),
                    profiles: [], children: [], collapsed: this.groupNodes.get(key)?.collapsed ?? false,
                    panelId: 'ssh-proxy-group-' + encodeURIComponent(key),
                })
            }
            for (const node of branch.reverse()) {
                node.parentKey = parent?.key
                const siblings = parent?.children ?? roots
                siblings.push(node)
                nodes.set(node.key, node)
                parent = node
            }
            nodes.get(leaf)!.profiles.push(profile)
        }
        // Match Profiles & Connections even when profiles arrive in a different order after sync.
        const groupOrder = new Map(Array.from(definitions.keys(), (key, index) => [key, index] as const))
        const priority = (key: string): number => key === 'ungrouped' ? 0 : key === 'group:built-in' ? 2 : 1
        const compareGroups = (a: ProfileGroupNode, b: ProfileGroupNode): number =>
            priority(a.key) - priority(b.key) || a.name.localeCompare(b.name) ||
            (groupOrder.get(a.key) ?? definitions.size) - (groupOrder.get(b.key) ?? definitions.size)
        roots.sort(compareGroups)
        for (const node of nodes.values()) {
            node.children.sort(compareGroups)
            node.profiles.sort((a, b) => String(a.name).localeCompare(String(b.name)))
        }
        this.groupNodes = nodes
        this.groups = roots
        this.updateRootFollowStates()
        if (this.active) {
            this.active = ssh.find(p => p.id === this.active.id)
            this.fullProfile = this.active ? this.profiles.getConfigProxyForProfile(this.active) : null
            this.refreshPreview()
        }
    }

    connectionChoice (profileId: string, group: string): string {
        return this.draft.profiles[profileId] || this.groupRouteChoice(group)
    }

    groupRouteChoice (group: string): string {
        return groupChoice(this.draft, group, this.definitions)
    }

    useTemporary (choice: string): void {
        this.temporary = choice
        this.refreshPreview()
    }

    changed (): void {
        this.dirty = true
        this.message = ''
        this.updateRootFollowStates()
        this.refreshPreview()
    }

    setRule (rules: Record<string, string>, key: string, choice: string): void {
        if (choice) { rules[key] = choice }
        else { delete rules[key] }
        this.changed()
    }

    // Include empty subgroups so their next new host resolves the same saved rule.
    private * branchRules (root: ProfileGroupNode) {
        const pending = [root.key]
        const seen = new Set<string>()
        while (pending.length) {
            const key = pending.pop()!
            if (seen.has(key)) { continue }
            seen.add(key)
            if (key !== root.key || root.parentKey) {
                yield { rules: this.draft.groups, id: key, group: key }
            }
            for (const profile of this.groupNodes.get(key)?.profiles ?? []) {
                yield { rules: this.draft.profiles, id: profile.id, group: key }
            }
            for (const child of this.childKeys.get(key) ?? []) { pending.push(child) }
        }
    }

    private updateRootFollowStates (): void {
        for (const root of this.groups) {
            let following = false
            let independent = false
            for (const { rules, id } of this.branchRules(root)) {
                if (rules[id]) { independent = true } else { following = true }
                if (following && independent) { break }
            }
            root.followState = independent ? (following ? 'some' : 'none') : 'all'
        }
    }

    setGroupFollow (group: ProfileGroupNode, follow: boolean): void {
        for (const { rules, id, group: key } of this.branchRules(group)) {
            if (follow) { delete rules[id] }
            else { rules[id] ||= this.groupRouteChoice(key) }
        }
        this.changed()
    }

    addPreset (): void {
        this.editor = { id: randomUUID(), name: '新代理', protocol: 'socks5', host: '127.0.0.1', port: '1080' }
        this.draft.presets.push(this.editor)
        this.changed()
        const id = this.editor.id
        requestAnimationFrame(() => document.getElementById('ssh-proxy-editor-' + id)?.querySelector('input')?.focus())
    }

    clearAuthentication (preset: Preset): void {
        preset.authEnabled = false
        delete preset.username
        delete preset.encryptedPassword
        delete this.passwordEdits[preset.id]
        this.changed()
    }

    private applyPasswordEdit (preset: Preset): void {
        const password = this.passwordEdits[preset.id]
        if (password) { storePassword(preset, password) }
        if (usesAuthentication(preset) && (!preset.username || !preset.encryptedPassword)) {
            throw new Error('请同时填写代理用户名和密码')
        }
    }

    removePreset (): void {
        const id = this.editor!.id
        if ([...Object.values(this.draft.groups), ...Object.values(this.draft.profiles)].includes(id)) {
            this.message = '仍有规则使用此预设。请先更改对应线路，再移除预设。'
            this.hasError = true
            return
        }
        this.draft.presets = this.draft.presets.filter(p => p.id !== id)
        delete this.passwordEdits[id]
        this.editor = this.draft.presets[0]
        if (this.temporary === id) { this.temporary = '' }
        this.changed()
    }

    inspect (profile: any): void {
        this.active = this.active === profile ? null : profile
        this.fullProfile = this.active ? this.profiles.getConfigProxyForProfile(this.active) : null
        this.temporary = ''
        this.refreshPreview()
    }

    private currentRoute () {
        return resolveRoute(this.draft, this.active, this.config.store, this.temporary)
    }

    private connectionRoute () {
        const route = this.currentRoute()
        if (route.preset) {
            route.preset = { ...route.preset }
            validateEndpoint(route.preset)
            if (usesAuthentication(route.preset)) { this.applyPasswordEdit(route.preset) }
        }
        return route
    }

    refreshPreview (): void {
        ++this.revision
        this.steps = []
        this.actionError = ''
        this.previewSource = ''
        if (!this.active) { return }
        try {
            const route = this.currentRoute()
            this.previewSource = route.source
            this.previewPath = pathLabel(sessionProfile(this.fullProfile, route).options, route.preset)
        } catch (error) {
            this.previewPath = error.message
        }
    }

    async test (): Promise<void> {
        if (this.testing) { return }
        this.testing = true
        this.refreshPreview()
        const revision = this.revision
        try {
            const route = this.connectionRoute()
            const options = sessionProfile(this.fullProfile, route).options
            await testConnection(options, step => {
                if (revision === this.revision) { this.steps.push(step) }
            }, route.preset)
        } catch (error) {
            if (revision === this.revision) {
                const step = this.steps[this.steps.length - 1]
                this.actionError = (step ? step + '失败 · ' : '') + error.message
            }
        } finally {
            this.testing = false
        }
    }

    async open (): Promise<void> {
        if (this.opening) { return }
        this.opening = true
        this.actionError = ''
        try {
            await this.runtime.openOnce(this.active, this.connectionRoute())
        } catch (error) {
            this.actionError = error.message
        } finally { this.opening = false }
    }

    async save (): Promise<void> {
        if (this.saving) { return }
        this.saving = true
        this.hasError = false
        try {
            const routing = readRouting({ routing: this.draft })
            const names = new Set<string>()
            for (const preset of routing.presets) {
                preset.name = preset.name.trim()
                preset.host = preset.host.trim()
                preset.port = String(preset.port).trim()
                if (!preset.name || names.has(preset.name)) { throw new Error('请为每个预设填写不同的名称') }
                validateEndpoint(preset)
                this.applyPasswordEdit(preset)
                names.add(preset.name)
            }
            const manager = this.config.store.proxyManager
            const previous = manager.routing
            const undoConnections = syncProfileConnections(this.config.store, routing)
            manager.routing = routing
            try {
                await this.config.save()
            } catch (error) {
                undoConnections()
                manager.routing = previous
                throw error
            }
            const editorId = this.editor?.id
            this.draft = readRouting(manager)
            this.savedProfileRules = { ...this.draft.profiles }
            this.editor = this.draft.presets.find(p => p.id === editorId)
            this.passwordEdits = Object.create(null)
            this.dirty = false
            this.refreshPreview()
            this.message = '已保存。新连接将使用更新后的线路。'
        } catch (error) {
            this.hasError = true
            this.message = error.message
        } finally { this.saving = false }
    }
}
