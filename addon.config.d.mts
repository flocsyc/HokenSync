import type { AddonManifest } from '@pulsesync/addon-sdk/vite'

// Типы addon.config.mjs: ровно те поля, что принимает сборщик PulseSync (AddonManifest).
declare const addonConfig: AddonManifest

export default addonConfig
