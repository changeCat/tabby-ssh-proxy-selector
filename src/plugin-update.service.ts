import { Inject, Injectable, NgZone } from '@angular/core'
import { BOOTSTRAP_DATA, ConfigService } from 'tabby-core'
import { checkUpdate, installUpdate, PluginUpdate } from './plugin-update'

@Injectable()
export class PluginUpdateService {
    available?: PluginUpdate
    busy = false
    restartPending = false
    message = ''
    error = ''

    constructor (
        @Inject(BOOTSTRAP_DATA) private bootstrap: { userPluginsPath: string },
        @Inject(ConfigService) private config: ConfigService,
        @Inject(NgZone) private zone: NgZone,
    ) {}

    async run (install = false): Promise<void> {
        if (this.busy || this.restartPending || (install && !this.available)) { return }
        this.busy = true
        this.error = ''
        this.message = install ? '正在下载并安装更新…' : '正在检查更新…'
        try {
            if (install) {
                const update = this.available
                await installUpdate(this.bootstrap.userPluginsPath, update)
                this.restartPending = true
                this.available = undefined
                this.message = '已安装 v' + update.version + '，请重启 Tabby 生效。'
                this.config.requestRestart()
            } else {
                this.available = undefined
                this.available = await checkUpdate()
                this.message = this.available ? '发现新版本 v' + this.available.version : '未发现更新版本。'
            }
        } catch (error) {
            this.message = ''
            this.error = (install ? '安装更新失败：' : '检查更新失败：') + error.message
        } finally {
            this.zone.run(() => { this.busy = false })
        }
    }
}
