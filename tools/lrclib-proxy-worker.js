// Прокси для публикации в LRCLIB (Cloudflare Worker). Нужен, потому что LRCLIB не разрешает заголовок X-Publish-Token
// в запросах из браузера (CORS). Принимает POST от HokenSync и передаёт его в LRCLIB как есть.
// Развёртывание: Cloudflare Dashboard → Workers & Pages → Create → Hello World → вставить этот код → Deploy.
// Адрес воркера (https://имя.аккаунт.workers.dev) записать в PUBLISH_PROXY_URL (src/lrclib-publish.ts)
// и в allowedUrls (addon.config.mjs).

const CORS = {
    'Access-Control-Allow-Origin': '*',
    'Access-Control-Allow-Methods': 'POST, OPTIONS',
    'Access-Control-Allow-Headers': 'Content-Type, X-Publish-Token',
}

export default {
    async fetch(request) {
        if (request.method === 'OPTIONS') return new Response(null, { status: 204, headers: CORS })
        if (request.method !== 'POST') return new Response('Method not allowed', { status: 405, headers: CORS })

        const upstream = await fetch('https://lrclib.net/api/publish', {
            method: 'POST',
            headers: {
                'Content-Type': request.headers.get('Content-Type') ?? 'application/json',
                'X-Publish-Token': request.headers.get('X-Publish-Token') ?? '',
            },
            body: request.body,
        })

        return new Response(upstream.body, {
            status: upstream.status,
            headers: { ...CORS, 'Content-Type': upstream.headers.get('Content-Type') ?? 'text/plain' },
        })
    },
}
