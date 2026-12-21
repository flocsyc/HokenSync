import { defineAddonSettings, SettingType } from '@pulsesync/addon-sdk'

// Схема настроек HokenSync (раньше жила в handleEvents.json).
// Идентификаторы и значения совпадают со старыми: сохранённые настройки пользователей остаются в силе.
// Читает их src/hoken-settings.ts, поэтому здесь только описание для окна настроек PulseSync.
// Оформление (тема, стекло, фон из обложки, пульсация) включается одним переключателем «Тема HokenSync»
// и по умолчанию выключено. Горячие клавиши фиксированные: Ctrl+Alt+L (окно HokenSync), Alt+S (меню) и Ctrl+Alt+A (поток исполнителей).
export const settings = defineAddonSettings([
    {
        title: 'Общие',
        items: {
            language: {
                type: SettingType.SELECT,
                name: 'Язык / Language / 语言',
                description: 'Язык интерфейса HokenSync',
                default: 1,
                options: [
                    { label: 'Русский', value: 1 },
                    { label: 'English', value: 2 },
                    { label: '中文', value: 3 },
                ],
            },
            lyricsPage: {
                type: SettingType.BOOLEAN,
                name: 'Страница текста HokenSync',
                description:
                    'Кнопка текста в плеере открывает страницу с твоим или найденным текстом (вместо родного), если он есть у песни. Для остальных песен остаётся родной текст',
                default: true,
            },
            stopFullSong: {
                type: SettingType.BOOLEAN,
                name: 'Остановка после трека: доигрывать до конца',
                description:
                    'Для режима «За несколько секунд до конца». Включи, если в Яндекс Музыке выключен плавный переход между песнями: тогда песня доиграет до самого конца. По умолчанию выключено: Яндекс начинает переход к следующей песне за 2–5 секунд до конца, и остановка заканчивает песню с затуханием перед ним',
                default: false,
            },
            stopMode: {
                type: SettingType.SELECT,
                name: 'Остановка после трека: когда ставить паузу',
                description:
                    'За несколько секунд до конца: песня плавно затихает и встаёт на паузу до начала перехода Яндекса к следующей. На следующей песне: звук не трогается, пауза ставится в момент, когда Яндекс переходит к следующей песне (она не успевает зазвучать)',
                default: 1,
                options: [
                    { label: 'За несколько секунд до конца', value: 1 },
                    { label: 'На следующей песне', value: 2 },
                ],
            },
            showVersion: {
                type: SettingType.BOOLEAN,
                name: 'Показывать версию HokenSync',
                description: 'Маленькая надпись с версией аддона в левом верхнем углу окна Яндекс Музыки. Выключи, если она мешает',
                default: true,
            },
            debugLog: {
                type: SettingType.BOOLEAN,
                name: 'Журнал в консоль',
                description:
                    'Подробный вывод HokenSync в консоль (Ctrl+Shift+I). Включай, когда нужно разобраться в проблеме или прислать лог. По умолчанию выключено: консоль остаётся чистой',
                default: false,
            },
            disableAnimations: {
                type: SettingType.BOOLEAN,
                name: 'Отключить анимации',
                description: 'Убирает анимации окна, кнопок и уведомлений. Помогает, если интерфейс притормаживает',
                default: false,
            },
        },
    },
    {
        title: 'Перемотка',
        items: {
            seekStepSync: {
                type: SettingType.NUMBER,
                name: 'Шаг перемотки при разметке',
                description: 'На сколько секунд стрелки ← / → и кнопки −/+ двигают песню при разметке таймкодов',
                default: 3,
                min: 1,
                max: 10,
                step: 1,
            },
            seekStepBreak: {
                type: SettingType.NUMBER,
                name: 'Шаг перемотки при выборе проигрыша',
                description: 'На сколько секунд стрелки ← / → и кнопки −/+ двигают песню на экране проигрыша',
                default: 5,
                min: 1,
                max: 15,
                step: 1,
            },
        },
    },
    {
        title: 'Разметка слов',
        items: {
            wordTapDelay: {
                type: SettingType.NUMBER,
                name: 'Поправка на реакцию при разметке слов, мс',
                description:
                    'Когда слова отмечаются нажатием на лету, метка ставится на столько миллисекунд раньше нажатия: реакция человека и задержка плеера. Если метки запаздывают, увеличь',
                default: 150,
                min: 0,
                max: 500,
                step: 10,
            },
        },
    },
    {
        title: 'Оформление',
        items: {
            design: {
                type: SettingType.BOOLEAN,
                name: 'Тема HokenSync',
                description:
                    'Тёмная тема с жидким стеклом для всей Яндекс Музыки и окон HokenSync, фон из обложки, пульсация под музыку и свечение. Выключено — всё выглядит как обычно',
                default: false,
            },
        },
    },
])
