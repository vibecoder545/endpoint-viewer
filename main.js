const { app, BaseWindow, WebContentsView, Menu, ipcMain, session } = require('electron');
const path = require('path');
const fs = require('fs');

// Звук без предварительного клика по странице (иначе браузер глушит автозапуск звука,
// например в Guacamole звук появляется только после первого клика).
app.commandLine.appendSwitch('autoplay-policy', 'no-user-gesture-required');

const DEFAULT_URL = 'about:blank';
const HOME_URL = 'https://duckduckgo.com/?k1=-1&kl=ru-ru';   // кнопка «Домой»: без рекламы, русская выдача
const TOOLBAR_HEIGHT = 40;

// Разбор командной строки.
// В собранном exe аргументы начинаются с argv[1], при "electron ." — с argv[2].
//   --kiosk   — режим киоска (без панели, на весь экран; Ctrl+Shift+F выключает и включает его)
//   <адрес>   — первый аргумент без "-" в начале; без него открывается DEFAULT_URL
const args = process.argv.slice(app.isPackaged ? 1 : 2);
const kioskMode = args.includes('--kiosk');

function normalizeUrl(input) {
    const s = String(input || '').trim();
    if (!s) return DEFAULT_URL;
    return /^[a-z][a-z0-9+.-]*:/i.test(s) ? s : 'https://' + s;
}

const startUrl = normalizeUrl(args.find(a => a && !a.startsWith('-')));

app.whenReady().then(async () => {
    Menu.setApplicationMenu(null);

    // Настройки из меню панели хранятся в %APPDATA%\endpoint-viewer\settings.json:
    //   blocked — отключённые разрешения сайтов (по умолчанию всё разрешено, как в Electron;
    //             действуют для всех сайтов, в киоске не применяются — там всё разрешено);
    //   proxy   — SOCKS5-прокси "хост:порт" (пусто — системные настройки прокси Windows).
    const PERMISSIONS = [
        ['camera', 'Камера'],
        ['microphone', 'Микрофон'],
        ['geolocation', 'Геолокация'],
        ['notifications', 'Уведомления'],
        ['clipboard', 'Чтение буфера обмена']
    ];
    const settingsFile = path.join(app.getPath('userData'), 'settings.json');
    let settings = {};
    try { settings = JSON.parse(fs.readFileSync(settingsFile, 'utf8')) || {}; } catch (e) {}
    const blocked = settings.blocked = Object(settings.blocked);
    const saveSettings = () => {
        try { fs.writeFileSync(settingsFile, JSON.stringify(settings)); } catch (e) {}
    };

    // SOCKS5: DNS тоже идёт через прокси. Логин/пароль Chromium для SOCKS5 не поддерживает.
    const applyProxy = () => session.defaultSession.setProxy(settings.proxy
        ? { proxyRules: 'socks5://' + settings.proxy, proxyBypassRules: '<local>' }
        : { mode: 'system' }).catch(() => {});
    await applyProxy();

    // Текущее состояние киоска: при запуске с --kiosk его можно выключать и включать Ctrl+Shift+F
    let kiosk = kioskMode;

    function isBlocked(permission, mediaTypes) {
        if (kiosk) return false;   // в киоске всё разрешено
        if (permission === 'media') {
            return (mediaTypes.includes('video') && !!blocked.camera) ||
                   (mediaTypes.includes('audio') && !!blocked.microphone);
        }
        if (permission === 'clipboard-read') return !!blocked.clipboard;
        return !!blocked[permission];
    }
    session.defaultSession.setPermissionRequestHandler((wc, permission, callback, details) =>
        callback(!isBlocked(permission, details.mediaTypes || [])));
    session.defaultSession.setPermissionCheckHandler((wc, permission, origin, details) =>
        !isBlocked(permission, details.mediaType ? [details.mediaType] : []));

    const win = new BaseWindow({
        width: 1280,
        height: 800,
        kiosk: kioskMode,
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

    let fullScreen = false;   // включается Ctrl+Shift+F (без --kiosk)

    // Панель видна только в обычном оконном режиме
    function toolbarVisible() {
        return !fullScreen && !kiosk;
    }

    function layout() {
        const { width, height } = win.getContentBounds();
        const top = toolbarVisible() ? TOOLBAR_HEIGHT : 0;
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

    // Перетаскивание файлов в окно (загрузка в Guacamole и т.п.) работает штатно: файл получает
    // страница. Если же файл бросили мимо области загрузки, Chromium открыл бы его вместо
    // страницы (а в киоске вернуться было бы нельзя) — такие переходы на file:// запрещаем.
    wc.on('will-navigate', (e, url) => { if (url.startsWith('file:')) e.preventDefault(); });
    toolbar.webContents.on('will-navigate', (e) => e.preventDefault());

    // Новые окна не открываем: в обычном режиме ссылка открывается здесь же, в киоске — запрет
    wc.setWindowOpenHandler(({ url }) => {
        if (!kiosk) open(url);
        return { action: 'deny' };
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
                        checked: !blocked[key],
                        click: (item) => { blocked[key] = !item.checked; saveSettings(); }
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
        if (!(input.control || input.meta) || !input.shift) return;

        if (input.code === 'KeyR') {          // Ctrl+Shift+R — перезагрузка
            event.preventDefault();
            wc.reload();
        } else if (input.code === 'KeyQ') {   // Ctrl+Shift+Q — выход
            event.preventDefault();
            app.quit();
        } else if (input.code === 'KeyF') {   // Ctrl+Shift+F — полный экран (с --kiosk — киоск) вкл/выкл
            event.preventDefault();
            // Состояние храним сами: win.isFullScreen() у BaseWindow на Windows
            // ненадёжен, из-за него окно не возвращалось из полноэкранного режима.
            if (kioskMode) {
                kiosk = !kiosk;
                win.setKiosk(kiosk);
            } else {
                fullScreen = !fullScreen;
                win.setFullScreen(fullScreen);
            }
            layout();
        }
    }
    wc.on('before-input-event', onKey);
    toolbar.webContents.on('before-input-event', onKey);

    toolbar.webContents.loadFile(path.join(__dirname, 'toolbar.html'));
    open(startUrl);
    // Пустая стартовая страница — курсор сразу в адресную строку.
    // Иначе фокус на странице, а адресная строка без фокуса и показывает текущий адрес.
    if (startUrl === DEFAULT_URL && !kioskMode) {
        toolbar.webContents.once('did-finish-load', () => {
            toolbar.webContents.focus();
            toolbar.webContents.send('focus-address');
        });
    } else {
        wc.focus();
    }
});

app.on('window-all-closed', () => app.quit());
