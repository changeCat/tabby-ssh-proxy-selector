declare module '@angular/core' {
    export function Inject (token: any): ParameterDecorator
    export function Injectable (_options?: any): ClassDecorator
    export function NgModule (_metadata: any): ClassDecorator
    export function Component (_metadata: any): ClassDecorator
    export function Directive (_metadata: any): ClassDecorator
    export interface Type<T> { new (...args: any[]): T }
    export class InjectionToken<T> { constructor (description: string) }
    export function ViewChild (selector: string, options: any): PropertyDecorator
    export class ViewContainerRef { createComponent<T> (type: Type<T>): { instance: T } }
    export class ElementRef<T> { nativeElement: T }
    export class NgZone {
        run<T> (callback: () => T): T
        runOutsideAngular<T> (callback: () => T): T
    }
}

declare module '@angular/common' {
    export class CommonModule {}
}

declare module '@angular/forms' {
    export class FormsModule {}
}

declare module '@ng-bootstrap/ng-bootstrap' {
    export class NgbDropdownModule {}
}

declare module 'tabby-core' {
    export const BOOTSTRAP_DATA: any
    export class ProfilesService {
        providerForProfile (profile: any): { settingsComponent?: any } | null
        newTabParametersForProfile (profile: any): Promise<any>
        getConfigProxyForProfile (profile: any, options?: any): any
        newProfile (profile: any, options?: any): Promise<void>
        writeProfile (profile: any): Promise<void>
    }
    export class AppService {
        openNewTab (params: any): any
    }
    export class ConfigProvider {
        defaults?: any
        platformDefaults?: any
    }

    export class ConfigService {
        store: any
        readonly changed$: { subscribe (next: () => void): { unsubscribe (): void } }
        save (): void | Promise<void>
        requestRestart (): void
    }

    export class LogService {
        info (...args: any[]): void
        warn (...args: any[]): void
        error (...args: any[]): void
    }
}

declare module 'tabby-settings' {
    export class SettingsTabProvider {
        id: string
        icon?: string
        title?: string
        getComponentType? (): any
    }
}

declare module 'tabby-ssh' {
    export class SSHTabComponent {
        profile: any
        setupOneSession (injector: any, profile: any, multiplex?: boolean): Promise<any>
        initializeSession (): Promise<void>
    }
}
