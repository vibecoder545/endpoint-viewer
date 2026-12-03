# Endpoint Viewer

Просмотрщик веб-страниц на Electron 45 для Windows 10+ x64 с защитой окна от захвата экрана и режимом киоска.

![Electron](https://img.shields.io/badge/Electron-45.6-47848F?logo=electron&logoColor=white)
![Platform](https://img.shields.io/badge/platform-Windows%2010%2B%20x64-0078D6?logo=windows&logoColor=white)
![Build](https://img.shields.io/badge/build-electron--builder%2026-blue)

## Возможности

- Защита окна от захвата экрана
- Режим киоска
- Адрес из командной строки
- Панель в стиле Chrome
- Разрешения сайтов
- SOCKS5-прокси
- Перетаскивание файлов в окно (Guacamole)
- Звук без клика по странице
- Портативный exe

## Запуск

```powershell
viewer.exe
viewer.exe https://example.com
viewer.exe --kiosk https://example.com
```

| Параметр | Описание |
|---|---|
| без адреса | `about:blank`, фокус в адресной строке |
| `<адрес>` | Открыть адрес, `https://` можно не указывать |
| `--kiosk` | Весь экран без панели, все разрешения сайтов, новые окна запрещены |

- Новые окна от сайта открываются в текущем окне (в киоске запрещены).
- Заголовок окна всегда «Endpoint Viewer».
- Скачивание файлов разрешено.
- Файл, брошенный мимо области загрузки, игнорируется.

## Горячие клавиши

| Клавиши | Действие |
|---|---|
| <kbd>Ctrl</kbd>+<kbd>Shift</kbd>+<kbd>F</kbd> | Полный экран вкл/выкл; с `--kiosk` — выход из киоска и возврат |
| <kbd>Ctrl</kbd>+<kbd>Shift</kbd>+<kbd>R</kbd> | Перезагрузить страницу |
| <kbd>Ctrl</kbd>+<kbd>Shift</kbd>+<kbd>Q</kbd> | Выход |
| <kbd>Alt</kbd>+<kbd>F4</kbd> | Закрыть окно, в том числе в киоске |
| <kbd>Enter</kbd> / <kbd>Esc</kbd> | В адресной строке: перейти / отмена |

Работают в любой раскладке.

## Настройки

Кнопка с ползунками в адресной строке.

**Разрешения**: Камера, Микрофон, Геолокация, Уведомления, Чтение буфера обмена.
- По умолчанию разрешено всё.
- Применяются ко всем сайтам, в киоске игнорируются.
- Отзыв уже выданного доступа — после перезагрузки страницы.

**SOCKS5**: `хост:порт` + <kbd>Enter</kbd>, пусто — системный прокси.
- После изменения страница перезагружается.
- Действует и в киоске.
- DNS через прокси, кроме `localhost`, `127.0.0.1` и имён без точки.
- Без логина и пароля.

Файл настроек: `%APPDATA%\endpoint-viewer\settings.json`. Удаление сбрасывает настройки.

## Сборка

Требуется Node.js LTS (`winget install OpenJS.NodeJS.LTS`).

```powershell
npm ci                                    # зависимости
npm start                                 # запуск без сборки
npm start -- --kiosk https://example.com  # с параметрами
npm run build                             # dist\viewer.exe
```

Перед сборкой закройте `viewer.exe`.

Чистая сборка:

```powershell
Remove-Item -Recurse -Force .\dist -ErrorAction SilentlyContinue
npm run build
```

Обновление Electron:

```powershell
npm install --save-dev electron@latest
npm run build
```

### Цифровая подпись

```powershell
$env:CSC_LINK = "D:\certs\codesign.pfx"
$env:CSC_KEY_PASSWORD = "пароль"
npm run build
Get-AuthenticodeSignature .\dist\viewer.exe   # проверка
```

Без переменных сборка идёт без подписи.

## Структура

```
main.js            главный процесс
preload.js         мост панель ↔ главный процесс
toolbar.html       панель
icon.ico           значок
package.json       зависимости и настройки сборки
package-lock.json  точные версии зависимостей
dist/              результат сборки
```

| Константа в `main.js` | Значение |
|---|---|
| `HOME_URL` | `https://duckduckgo.com/?k1=-1&kl=ru-ru` |
| `DEFAULT_URL` | `about:blank` |

## Ограничения

- Нет страниц ошибок: при недоступном сайте окно белое.
- Вход через всплывающее окно может не работать.
- WebRTC может идти мимо SOCKS5.
- Адрес и `--kiosk` видны в командной строке процесса.
