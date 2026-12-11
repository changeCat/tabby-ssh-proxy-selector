import { Component, Inject, InjectionToken, Type, ViewChild, ViewContainerRef } from '@angular/core'
import { ProfilesService } from 'tabby-core'
import { SSHProxyService } from './ssh-proxy.service'

interface NativeEditor {
    profile: any
    save? (): void
}

export const NATIVE_SSH_EDITOR = new InjectionToken<Type<NativeEditor>>('Native SSH profile editor')

@Component({
    selector: 'ssh-proxy-profile-editor', standalone: false,
    template: `
        <p *ngIf="routeLabel" class="small text-muted mb-2">SSH 代理管理 · {{ routeLabel }}</p>
        <ng-container #fields></ng-container>`,
    styles: [':host { display: block; min-width: 0; } p { overflow-wrap: anywhere; }'],
})
export class SSHProxyProfileEditorComponent {
    profile: any
    routeLabel = ''
    @ViewChild('fields', { read: ViewContainerRef, static: true }) fields: ViewContainerRef
    private editor: NativeEditor

    constructor (
        @Inject(NATIVE_SSH_EDITOR) private editorType: Type<NativeEditor>,
        @Inject(SSHProxyService) private runtime: SSHProxyService,
    ) {}

    ngOnInit (): void {
        this.editor = this.fields.createComponent(this.editorType).instance
        this.editor.profile = this.profile
        if (!this.profile.id) { return }
        try {
            const { choice, source, preset } = this.runtime.savedRoute(this.profile)
            if (choice === 'native') { return }
            const label = preset ? preset.name + ' · ' + (preset.protocol === 'socks5' ? 'SOCKS5' : 'HTTP CONNECT') : '直连'
            this.routeLabel = '已保存线路：' + label + '（' + source + '）'
        } catch (error) {
            this.routeLabel = '线路配置错误：' + error.message
        }
    }

    save (): void { this.editor.save?.() }
}

export function registerSSHProfileEditor (profiles: ProfilesService, runtime: SSHProxyService): Type<NativeEditor> | undefined {
    const provider = profiles.providerForProfile?.({ type: 'ssh' })
    const native = provider?.settingsComponent
    if (runtime.supported && native) { provider.settingsComponent = SSHProxyProfileEditorComponent }
    return native
}
