const addonConfig = {
    id: 'hokensync',
    directoryName: 'hokensync',
    name: 'HokenSync',
    description: 'Расширенные возможности работы с текстами песен, добавление собственных версий, редактирование существующих. Улучшенная работа поиска текстов к песням. Поток исполнителей и добавление их песен в плейлист.',
    version: '1.0.0',
    author: 'hoken',
    image: 'Assets/image.jpg',
    banner: 'Assets/banner.png',
    libraryLogo: 'Assets/image.jpg',
    tags: ['lyrics', 'texts', 'lrclib'],
    dependencies: [],
    allowedUrls: ['https://lrclib.net', 'https://api.music.yandex.net', 'https://lrclib-proxy.hokensync.workers.dev'],
    supportedVersions: [],
    cssScope: 'global',
    requirements: { minHostApi: 1, capabilities: ['lifecycle-v1', 'async-start-v1', 'net-per-addon-v1', 'resource-read-v1'] },
}

export default addonConfig
