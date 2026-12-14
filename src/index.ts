import { Inject, NgModule } from '@angular/core'
import { CommonModule } from '@angular/common'
import { FormsModule } from '@angular/forms'
import { NgbDropdownModule } from '@ng-bootstrap/ng-bootstrap'
import { ConfigProvider, ProfilesService } from 'tabby-core'
import { SettingsTabProvider } from 'tabby-settings'
import { SSHProxySelectorConfigProvider } from './config'
import { ProxyManagerSettingsComponent } from './settings-tab.component'
import { ProxyManagerSettingsProvider } from './settings.provider'
import { SSHProxyService } from './ssh-proxy.service'
import { NATIVE_SSH_EDITOR, registerSSHProfileEditor, SSHProxyProfileEditorComponent } from './ssh-profile-editor.component'
import { RouteScrollDirective } from './route-scroll.directive'
import { PluginUpdateService } from './plugin-update.service'

@NgModule({
    imports: [
        CommonModule,
        FormsModule,
        NgbDropdownModule,
    ],
    declarations: [
        ProxyManagerSettingsComponent,
        SSHProxyProfileEditorComponent,
        RouteScrollDirective,
    ],
    providers: [
        {
            provide: ConfigProvider,
            useClass: SSHProxySelectorConfigProvider,
            multi: true,
        },
        {
            provide: SettingsTabProvider,
            useClass: ProxyManagerSettingsProvider,
            multi: true,
        },
        SSHProxyService,
        { provide: NATIVE_SSH_EDITOR, useFactory: registerSSHProfileEditor, deps: [ProfilesService, SSHProxyService] },
        PluginUpdateService,
    ],
})
export default class SSHProxySelectorModule {
    constructor (
        @Inject(NATIVE_SSH_EDITOR) _editor: unknown,
    ) {}
}
