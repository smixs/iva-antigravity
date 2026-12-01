# Antigravity для Ивы (`iva-antigravity`)

Плагин подключает к [Иве](https://github.com/smixs/iva-agent) модели Gemini через **официальный сервер Antigravity ACP** (`agy acp`) по стандартному протоколу JSON-RPC поверх `stdio`.

English: [README.md](./README.md).

## Как это работает и почему не нарушает правила Google Antigravity

- **Официальный немодифицированный бинарник:** плагин запускает установленный владельцем `agy acp` и общается с ним по официальному протоколу [Agent Client Protocol (ACP)](https://agentclientprotocol.com) v1.
- **Режим инструмента / внешнего агента:** Ива передаёт задачи в Antigravity через MCP-сервер (`mcp.json`), а не переделывает Antigravity в «сырой прокси модели» для чужого цикла (что прямо запрещено правилами Google).
- **Без извлечения OAuth-токенов:** плагин не читает и не проксирует токены Google. Авторизацию держит сам `agy` (вход через `agy acp --login` работает даже по SSH без браузера; при желании можно задать `GEMINI_API_KEY`).
- **Живой список моделей:** доступные модели Gemini, уровни рассуждений и режимы приходят напрямую от `agy acp` (`antigravity_models`), без захардкоженных списков.
- **Ноль сторонних npm-зависимостей:** чистый TypeScript на Node `>=24`, работающий за встроенным изолированным MCP proxy Ивы (токены Telegram и других провайдеров Ивы сюда не попадают).

## Что запускается на машине

- Один `stdio` MCP-сервер (`node server.ts`) под управлением MCP proxy Ивы (`iva-mcp-*-antigravity-acp.service`).
- На каждый вызов инструмента `server.ts` запускает официальный `agy acp` с ограниченным белым списком переменных окружения и аккуратно завершает всю группу процессов после окончания хода.
- **Права по умолчанию (`AGY_PERMISSIONS=autonomous`):** `agy acp` запускается с `--dangerously-skip-permissions`, чтобы Antigravity мог сам править файлы и выполнять команды в выбранной папке (`cwd` / `AGY_WORKDIR`). Чтобы ограничить права, задайте `AGY_PERMISSIONS=sandbox` (песочница `--sandbox`, отказ на интерактивные запросы) или `AGY_PERMISSIONS=default` в `/menu → 🧩 Плагины → Antigravity` или в `data/custom/plugins/antigravity.env`.
- **Экран в `/menu` (`sh.iva/menu.json`):** добавляет карточку Antigravity в `/menu → 🧩 Плагины` — проверка статуса, вход в Google одной кнопкой (присылает ссылку, принимает код в личном чате и сразу удаляет сообщение), живой выбор модели Gemini, уровня размышлений, прав доступа и рабочей папки (`node lib/menu-helper.ts status|models|login`, запускается только после доверия и в том же узком окружении без токенов Ивы). Внутрь процесса самой Ивы код не встраивается (без `sh.iva/package.json`).

## Установка

### Через Telegram (`/menu → 🧩 Плагины`)

1. Установите официальный [Antigravity CLI (`agy`)](https://antigravity.google/download) на сервер с Ивой (`agy acp --help`).
2. В Telegram откройте `/menu → 🧩 Плагины → ➕ Установить из списка → Antigravity → ⬇️ Установить и доверять`.
3. В карточке Antigravity нажмите **🔑 Войти в Google**, перейдите по ссылке в браузере, подтвердите вход и пришлите код (или итоговый URL) обратно в чат — Ива сразу удалит сообщение с кодом.
4. Там же выберите модель Gemini, уровень размышлений и права доступа.

### Через терминал

1. Установите официальный [Antigravity CLI (`agy`)](https://antigravity.google/download) на ту же машину, где работает Ива, и проверьте `agy acp --help`.
2. Выполните вход один раз (работает по SSH без браузера) — или войдите позже через `/menu → 🧩 Плагины → Antigravity`:
   ```bash
   agy acp --login
   ```
3. Установите плагин в Иву:
   ```bash
   iva plugin add antigravity --trust
   # или напрямую из GitHub:
   iva plugin add smixs/iva-antigravity --trust
   ```
4. Проверьте установку:
   ```bash
   iva plugin list
   iva doctor
   ```

После этого напишите Иве в Telegram: *«Проверь статус Antigravity и покажи доступные модели Gemini»*.

## Настройка (необязательно)

Файл `data/custom/plugins/antigravity.env` (по одной паре `КЛЮЧ=значение` на строку):

- `AGY_COMMAND` — путь к бинарнику `agy` (по умолчанию ищется в `PATH`, `~/.local/bin/agy`, `/opt/homebrew/bin/agy`).
- `AGY_PERMISSIONS` — `autonomous` (по умолчанию, `--dangerously-skip-permissions`), `sandbox` (`--sandbox`) или `default`.
- `AGY_DEFAULT_MODEL` — модель Gemini по умолчанию (например `gemini-4-neon`, `gemini-4-carbon`, `gemini-4-hydrogen`).
- `AGY_THINKING_LEVEL` — `low`, `medium`, `high` или `xhigh`.
- `AGY_MODE` — `default`, `accept-edits`, `auto` или `plan`.
- `AGY_WORKDIR` — рабочая папка по умолчанию (если не задана — `PLUGIN_DATA`).
- `AGY_TIMEOUT_MS` — таймаут хода в миллисекундах (по умолчанию `300000`, от `5000` до `1800000`).
- `AGY_DISABLE_TELEMETRY` — `1`/`true`, чтобы передавать `--disable-telemetry`.
- `GEMINI_API_KEY`, `GOOGLE_CLOUD_PROJECT`, `GOOGLE_CLOUD_LOCATION` — необязательны, если вы вошли через `agy acp --login`.

## Удаление

```bash
iva plugin remove antigravity
```

## Лицензия

[MIT](./LICENSE)
