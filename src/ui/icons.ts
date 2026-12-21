// Единый набор значков: все нарисованы на одной сетке 24×24 и занимают примерно 14–16 px,
// поэтому при одинаковом размере кнопки выглядят одинаково (ни «крестик поменьше», ни «мусорка побольше»).
const svg = (shapes: string): string => `<svg viewBox="0 0 24 24" aria-hidden="true">${shapes}</svg>`

export const ICONS = {
    check: svg('<path d="M5 12.5l4.5 4.5L19 7.5"/>'),
    plus: svg('<path d="M12 5v14M5 12h14"/>'),
    close: svg('<path d="M5.5 5.5l13 13M18.5 5.5l-13 13"/>'),
    trash: svg('<path d="M5 7h14"/><path d="M9.5 7V4.8h5V7"/><path d="M6.6 7l.9 11.4a2 2 0 0 0 2 1.8h5a2 2 0 0 0 2-1.8L17.4 7"/><path d="M10.2 11v5.2M13.8 11v5.2"/>'),
    pencil: svg('<path d="M4.6 19.4l.9-4.1L16.3 4.5a2 2 0 0 1 2.9 0l.3.3a2 2 0 0 1 0 2.9L8.7 18.5z"/><path d="M14.5 6.3l3.2 3.2"/>'),
    rowPlus: svg('<path d="M4 6.5h11M4 11.5h7M4 16.5h5"/><path d="M17.5 12.5v7M14 16h7"/>'),
    save: svg('<path d="M5.5 4.5H16l3.5 3.5V19a1 1 0 0 1-1 1h-13a1 1 0 0 1-1-1V5.5a1 1 0 0 1 1-1z"/><path d="M8 4.5V9h7V4.5"/><path d="M8 20v-5.5h8V20"/>'),
    upload: svg('<path d="M12 16V5.5M7.6 9.6L12 5.2l4.4 4.4"/><path d="M5 15.5V18a1 1 0 0 0 1 1h12a1 1 0 0 0 1-1v-2.5"/>'),
    download: svg('<path d="M12 5v10.5M7.6 11.4L12 15.8l4.4-4.4"/><path d="M5 15.5V18a1 1 0 0 0 1 1h12a1 1 0 0 0 1-1v-2.5"/>'),
    format: svg('<path d="M5 6h14M5 10.5h9.5M5 15h14M5 19.5h8"/>'),
    search: svg('<circle cx="11" cy="11" r="5.8"/><path d="M15.4 15.4L19.5 19.5"/>'),
    paperclip: svg('<path d="M20 11.5l-8 8a5 5 0 0 1-7-7l8.5-8.5a3.3 3.3 0 0 1 4.7 4.7l-8.5 8.5a1.7 1.7 0 0 1-2.4-2.4l7.6-7.6"/>'),
    tag: svg('<path d="M4.5 12.2V5.5a1 1 0 0 1 1-1h6.7a1 1 0 0 1 .7.3l6.5 6.5a1 1 0 0 1 0 1.4l-6.7 6.7a1 1 0 0 1-1.4 0l-6.5-6.5a1 1 0 0 1-.3-.7z"/><circle cx="9" cy="9" r="1.2"/>'),
    error: svg('<circle cx="12" cy="12" r="8"/><path d="M9.3 9.3l5.4 5.4M14.7 9.3l-5.4 5.4"/>'),
    warning: svg('<path d="M12 4.8l8.2 14.2H3.8z"/><path d="M12 10.2v4M12 16.8v.1"/>'),
    info: svg('<circle cx="12" cy="12" r="8"/><path d="M12 11v5M12 8v.1"/>'),
}
