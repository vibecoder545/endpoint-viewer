const { app, BaseWindow, WebContentsView, Menu, ipcMain, session, shell, dialog } = require('electron');
const path = require('path');
const fs = require('fs');

// Звук без предварительного клика по странице (иначе Chromium глушит автозапуск звука
// до первого действия пользователя).
app.commandLine.appendSwitch('autoplay-policy', 'no-user-gesture-required');

const DEFAULT_URL = 'about:blank';
const HOME_URL = 'https://duckduckgo.com/?k1=-1&kl=ru-ru';   // кнопка «Домой»: без рекламы, русская выдача
const TOOLBAR_HEIGHT = 40;

// Разбор командной строки.
//   --fullscreen — запуск на весь экран без панели (Ctrl+Shift+F выключает и включает)
//   <адрес>   — первый аргумент без "-" после exe (при "electron ." — после "."); без него DEFAULT_URL.
// Адрес ищем среди аргументов без "-": во втором экземпляре Chromium вставляет в argv свои ключи.
const startFullScreen = process.argv.includes('--fullscreen');
const urlArg = (argv) => argv.filter(a => a && !a.startsWith('-'))[app.isPackaged ? 1 : 2];

// Порт отладки Chromium позволяет снять страницу мимо окна, в обход защиты от захвата.
// В собранном exe с такими ключами не запускаемся (и адрес первому окну не передаём).
// Ключи Node (--inspect) и ELECTRON_RUN_AS_NODE отключены предохранителями (electronFuses в package.json).
const debugSwitch = app.isPackaged && ['remote-debugging-port', 'remote-debugging-pipe'].some(s => app.commandLine.hasSwitch(s));

// Один экземпляр: два процесса на одном профиле Chromium портят кэш и куки.
// Повторный запуск передаёт адрес первому окну и завершается.
const primary = !debugSwitch && app.requestSingleInstanceLock();
if (!primary) app.quit();

function normalizeUrl(input) {
    const s = String(input || '').trim();
    if (!s) return DEFAULT_URL;
    // Схема — буквы до двоеточия, но не "хост:порт" (localhost:8080 — это адрес, а не схема)
    return /^[a-z][a-z0-9+.-]*:(?!\d)/i.test(s) ? s : 'https://' + s;
}

const startUrl = normalizeUrl(urlArg(process.argv));

app.whenReady().then(async () => {
    if (!primary) return;
    Menu.setApplicationMenu(null);

    // Настройки из меню панели хранятся в %APPDATA%\endpoint-viewer\settings.json:
    //   allowed — включённые разрешения сайтов (общие для всех сайтов);
    //   proxy   — SOCKS5-прокси "хост:порт" (пусто — системные настройки прокси Windows).
    const PERMISSIONS = [
        ['clipboard', 'Чтение буфера обмена'],
        ['sound', 'Звук'],   // не разрешение сайта: снятая галочка выключает звук страницы
        ['camera', 'Камера'],
        ['microphone', 'Микрофон'],
        ['notifications', 'Уведомления']
    ];
    const settingsFile = path.join(app.getPath('userData'), 'settings.json');
    let settings = {};
    try { settings = JSON.parse(fs.readFileSync(settingsFile, 'utf8')) || {}; } catch (e) {}
    delete settings.blocked;   // формат прежних версий
    // По умолчанию включены только чтение буфера обмена и звук
    const allowed = settings.allowed = Object.assign({ clipboard: true, sound: true }, settings.allowed);
    const saveSettings = () => {
        try { fs.writeFileSync(settingsFile, JSON.stringify(settings)); } catch (e) {}
    };

    // SOCKS5: DNS тоже идёт через прокси. Логин/пароль Chromium для SOCKS5 не поддерживает.
    const applyProxy = () => session.defaultSession.setProxy(settings.proxy
        ? { proxyRules: 'socks5://' + settings.proxy, proxyBypassRules: '<local>' }
        : { mode: 'system' }).catch(() => {});
    await applyProxy();

    // Разрешения из меню — по настройкам, геолокация запрещена всегда,
    // остальное (полный экран видео, захват мыши и т.п.) — как в Electron, разрешено.
    function isBlocked(permission, mediaTypes) {
        switch (permission) {
            case 'geolocation': return true;
            case 'clipboard-read': return !allowed.clipboard;
            case 'notifications': return !allowed.notifications;
            case 'media': return (mediaTypes.includes('video') && !allowed.camera) ||
                                 (mediaTypes.includes('audio') && !allowed.microphone);
            default: return false;
        }
    }
    session.defaultSession.setPermissionRequestHandler((wc, permission, callback, details) => {
        // Ссылки на внешние приложения (mailto:, zoommtg:, ms-settings: и т.п.) — только с согласия
        if (permission === 'openExternal') {
            dialog.showMessageBox(win, {
                type: 'question',
                title: 'Внешнее приложение',
                message: 'Открыть ссылку во внешнем приложении?',
                detail: details.externalURL,
                buttons: ['Открыть', 'Отмена'],
                defaultId: 1,
                cancelId: 1
            }).then(({ response }) => callback(response === 0));
            return;
        }
        callback(!isBlocked(permission, details.mediaTypes || []));
    });
    session.defaultSession.setPermissionCheckHandler((wc, permission, origin, details) =>
        !isBlocked(permission, details.mediaType ? [details.mediaType] : []));

    const win = new BaseWindow({
        width: 1280,
        height: 800,
        fullscreen: startFullScreen,
        title: 'Endpoint Viewer',
        icon: path.join(__dirname, 'icon.ico'),
        autoHideMenuBar: true
    });

    // Защита окна от захвата экрана (WDA_EXCLUDEFROMCAPTURE)
    win.setContentProtection(true);

    // Панель: адресная строка и кнопки навигации
    const toolbar = new WebContentsView({
        webPreferences: {
            preload: path.join(__dirname, 'preload.js'),
            nodeIntegration: false,
            contextIsolation: true,
            devTools: false
        }
    });

    // Сама страница
    const content = new WebContentsView({
        webPreferences: {
            nodeIntegration: false,
            contextIsolation: true,
            devTools: false
        }
    });

    win.contentView.addChildView(toolbar);
    win.contentView.addChildView(content);

    // Полноэкранный режим (без панели). Состояние храним сами: win.isFullScreen()
    // у BaseWindow на Windows ненадёжен, из-за него окно не возвращалось из полного экрана.
    let fullScreen = startFullScreen;

    function layout() {
        const { width, height } = win.getContentBounds();
        const top = fullScreen ? 0 : TOOLBAR_HEIGHT;
        toolbar.setVisible(top > 0);
        // Скрытая панель не получает клавиши: если фокус остался на ней (после клика по кнопке
        // или адресной строке), Ctrl+Shift+F уже не вернул бы окно из полноэкранного режима.
        if (!top) content.webContents.focus();
        toolbar.setBounds({ x: 0, y: 0, width, height: TOOLBAR_HEIGHT });
        content.setBounds({ x: 0, y: top, width, height: Math.max(0, height - top) });
    }

    win.on('resize', layout);
    win.on('enter-full-screen', layout);
    win.on('leave-full-screen', layout);
    layout();

    // Состояние для панели
    const wc = content.webContents;
    wc.setAudioMuted(!allowed.sound);
    function sendState() {
        if (toolbar.webContents.isDestroyed()) return;
        toolbar.webContents.send('nav-state', {
            url: wc.getURL(),
            canGoBack: wc.navigationHistory.canGoBack(),
            canGoForward: wc.navigationHistory.canGoForward(),
            loading: wc.isLoading()
        });
    }

    wc.on('did-navigate', sendState);
    wc.on('did-navigate-in-page', sendState);
    wc.on('did-start-loading', sendState);
    wc.on('did-stop-loading', sendState);
    toolbar.webContents.on('did-finish-load', sendState);

    // Контекстного меню (ПКМ) у Electron нет, отдельно блокировать не нужно.

    // loadURL отклоняет промис при ошибке сети или прерванной загрузке — глушим,
    // чтобы не было необработанных ошибок в главном процессе.
    const open = (url) => wc.loadURL(url).catch(() => {});

    // Перетаскивание файлов на страницу работает штатно: файл получает страница. Если же файл
    // бросили мимо области загрузки, Chromium открыл бы его вместо страницы —
    // такие переходы на file:// запрещаем.
    wc.on('will-navigate', (e, url) => { if (url.startsWith('file:')) e.preventDefault(); });
    toolbar.webContents.on('will-navigate', (e) => e.preventDefault());

    // Новые окна не открываем: ссылка открывается здесь же. Пустое окно (window.open() без
    // адреса) пропускаем, иначе текущая страница заменилась бы на about:blank.
    // loadURL — переход от имени программы, без ограничений страницы: служебные и локальные схемы
    // не пропускаем (javascript: из чужого iframe мог бы выполниться на основной странице).
    wc.setWindowOpenHandler(({ url }) => {
        if (url && !/^(about|javascript|file|view-source|data|chrome|devtools):/i.test(url)) open(url);
        return { action: 'deny' };
    });

    // Страница ошибки в стиле Chrome. Electron при ошибке сети оставляет пустую страницу
    // с адресом сайта — дописываем в неё текст; «Перезагрузить» повторяет запрос.
    const ERRORS = {
        '-105': 'Не удалось найти IP-адрес сервера.',
        '-106': 'Нет подключения к интернету.',
        '-102': 'Сервер отклонил подключение.',
        '-118': 'Сервер не ответил вовремя.',
        '-130': 'Не удалось подключиться к прокси-серверу.'
    };
    const esc = (s) => String(s).replace(/[&<>"]/g, (c) => '&#' + c.charCodeAt(0) + ';');
    wc.on('did-fail-load', (e, code, desc, url, isMainFrame) => {
        if (!isMainFrame || code === -3) return;   // -3 — остановка пользователем или начало загрузки файла
        let host = url;
        try { host = new URL(url).host || url; } catch (err) {}
        const reason = ERRORS[code] || (code <= -200 && code > -300 ? 'Сертификат сайта недействителен.' : '');
        const html = `<head><title>${esc(host)}</title><style>
            body { margin: 0; padding: 14vh 24px 0; font: 15px "Segoe UI", sans-serif; color: #5f6368; background: #fff; }
            main { max-width: 600px; margin: 0 auto; }
            h1 { margin: 24px 0 16px; font-size: 24px; font-weight: 400; color: #202124; }
            p { margin: 0 0 8px; line-height: 1.5; }
            .code { font-size: 12px; text-transform: uppercase; }
            button { margin-top: 32px; padding: 8px 24px; border: none; border-radius: 20px;
                     background: #0b57d0; color: #fff; font: inherit; font-size: 14px; }
            </style></head><body><main>
            <svg width="72" height="72" viewBox="0 0 24 24" fill="none" stroke="#5f6368" stroke-width="1.2">
                <path d="M6 2h8l4 4v16H6z M14 2v4h4 M9.5 17.5q2.5-2 5 0"/>
                <circle cx="10" cy="12" r=".5" fill="#5f6368"/><circle cx="14" cy="12" r=".5" fill="#5f6368"/></svg>
            <h1>Не удаётся получить доступ к сайту</h1>
            <p><b>${esc(host)}</b></p><p>${reason}</p><p class="code">${esc(desc)}</p>
            <button onclick="location.reload()">Перезагрузить</button></main></body>`;
        wc.executeJavaScript('document.documentElement.innerHTML = ' + JSON.stringify(html)).catch(() => {});
    });

    // Загрузки: Electron сам показывает диалог «Сохранить как». Значок в адресной строке:
    // идёт загрузка — кольцо прогресса (щелчок — отменить), готово — щелчок открывает папку.
    const active = new Set();   // идущие загрузки
    let lastFile = '';          // последний скачанный файл, пока его папку не открыли
    function sendDownloads() {
        let received = 0, total = 0, unknown = false;
        for (const item of active) {
            received += item.getReceivedBytes();
            total += item.getTotalBytes();
            if (!item.getTotalBytes()) unknown = true;
        }
        if (toolbar.webContents.isDestroyed()) return;
        toolbar.webContents.send('downloads', {
            active: active.size > 0,
            progress: unknown || !total ? -1 : received / total,   // -1 — размер неизвестен
            done: !!lastFile
        });
    }
    session.defaultSession.on('will-download', (e, item) => {
        active.add(item);
        item.on('updated', sendDownloads);
        item.once('done', (e, state) => {
            active.delete(item);
            if (state === 'completed') lastFile = item.getSavePath();
            sendDownloads();
        });
        sendDownloads();
    });

    // Команды от панели
    ipcMain.on('nav', (event, cmd, value) => {
        if (event.sender !== toolbar.webContents) return;
        switch (cmd) {
            case 'go': open(normalizeUrl(value)); wc.focus(); break;
            case 'back': if (wc.navigationHistory.canGoBack()) wc.navigationHistory.goBack(); break;
            case 'forward': if (wc.navigationHistory.canGoForward()) wc.navigationHistory.goForward(); break;
            case 'reload': wc.reload(); break;
            case 'stop': wc.stop(); break;
            case 'home': open(HOME_URL); break;
            case 'perms':   // меню настроек под кнопкой: разрешения (галочка = разрешено) и прокси
                Menu.buildFromTemplate([
                    ...PERMISSIONS.map(([key, label]) => ({
                        label,
                        type: 'checkbox',
                        checked: !!allowed[key],
                        click: (item) => {
                            allowed[key] = item.checked;
                            saveSettings();
                            wc.setAudioMuted(!allowed.sound);
                            // уже открытый поток камеры или микрофона живёт до перезагрузки страницы
                            if (!item.checked && (key === 'camera' || key === 'microphone')) wc.reload();
                        }
                    })),
                    { type: 'separator' },
                    {
                        label: settings.proxy ? 'SOCKS5: ' + settings.proxy : 'SOCKS5',
                        click: () => {   // адрес прокси вводится в адресной строке
                            toolbar.webContents.focus();
                            toolbar.webContents.send('edit-proxy', settings.proxy || '');
                        }
                    }
                ]).popup({ window: win, x: Math.round(value.x), y: Math.round(value.y) });
                break;
            case 'downloads':   // щелчок по значку загрузок
                if (active.size) {
                    const name = active.size === 1 ? '«' + [...active][0].getFilename() + '»' : '(' + active.size + ')';
                    dialog.showMessageBox(win, {
                        type: 'question',
                        title: 'Загрузка',
                        message: 'Отменить загрузку ' + name + '?',
                        buttons: ['Отменить загрузку', 'Продолжить'],
                        defaultId: 1,
                        cancelId: 1
                    }).then(({ response }) => { if (response === 0) active.forEach((item) => item.cancel()); });
                } else if (lastFile) {
                    shell.showItemInFolder(lastFile);
                    lastFile = '';
                    sendDownloads();
                }
                break;
            case 'proxy':   // "хост:порт" или пусто — выключить; затем переподключиться
                settings.proxy = String(value || '').trim().replace(/^socks5?:\/\//i, '');
                saveSettings();
                applyProxy()
                    .then(() => session.defaultSession.closeAllConnections())
                    .then(() => { wc.reload(); wc.focus(); });
                break;
        }
    });

    // Горячие клавиши (работают, когда окно приложения в фокусе).
    // input.code — физическая клавиша, поэтому работает и в русской раскладке.
    function onKey(event, input) {
        if (input.type !== 'keyDown' || input.isAutoRepeat) return;
        const ctrlShift = (input.control || input.meta) && input.shift;

        if (ctrlShift && input.code === 'KeyR') {          // Ctrl+Shift+R — перезагрузка
            event.preventDefault();
            wc.reload();
        } else if (ctrlShift && input.code === 'KeyQ') {   // Ctrl+Shift+Q — выход
            event.preventDefault();
            app.quit();
        } else if (input.code === 'F11' || (ctrlShift && input.code === 'KeyF')) {   // полный экран вкл/выкл
            event.preventDefault();
            fullScreen = !fullScreen;
            win.setFullScreen(fullScreen);
            layout();
        }
    }
    wc.on('before-input-event', onKey);
    toolbar.webContents.on('before-input-event', onKey);

    // Повторный запуск: показать окно и открыть переданный адрес (--fullscreen не учитывается)
    app.on('second-instance', (event, argv) => {
        if (win.isMinimized()) win.restore();
        win.focus();
        const url = urlArg(argv);
        if (url) { open(normalizeUrl(url)); wc.focus(); }
    });

    toolbar.webContents.loadFile(path.join(__dirname, 'toolbar.html'));
    open(startUrl);
    // Пустая стартовая страница — курсор сразу в адресную строку.
    // Иначе фокус на странице, а адресная строка без фокуса и показывает текущий адрес.
    if (startUrl === DEFAULT_URL && !fullScreen) {
        toolbar.webContents.once('did-finish-load', () => {
            toolbar.webContents.focus();
            toolbar.webContents.send('focus-address');
        });
    } else {
        wc.focus();
    }
});

app.on('window-all-closed', () => app.quit());
