;(function () {
        'use strict'

        var DEMO = {
          networkJson: 'https://httpbin.org/json',
          networkText: 'https://httpbin.org/robots.txt',
          networkPost: 'https://httpbin.org/post',
          mediaImage: 'https://httpbin.org/image/png',
          playerVideo: './media/feed-flower.mp4',
          mediaStream:
            'https://interactive-examples.mdn.mozilla.net/media/cc0-videos/flower.mp4',
          downloadFile: 'https://httpbin.org/image/png',
          externalUrl: 'https://example.com/',
        }

        var FEED_VIDEOS = [
          {
            file: './media/feed-flower.mp4',
            poster: './media/feed-flower.jpg',
            author: '@VBox 视觉志',
            caption: '竖屏信息流示例：向上滑动切换到下一个视频，当前卡片自动静音播放。',
            hashtags: '#VBox #插件Demo #scroll-snap',
            likes: 2048,
            comments: 128,
          },
          {
            file: './media/feed-sintel.mp4',
            poster: './media/feed-sintel.jpg',
            author: '@开源电影频道',
            caption: '《Sintel》开源动画短片节选（CC-BY，Blender Foundation）。',
            hashtags: '#Sintel #开源电影 #竖屏信息流',
            likes: 3201,
            comments: 96,
          },
          {
            file: './media/feed-bunny.mp4',
            poster: './media/feed-bunny.jpg',
            author: '@大头兔日常',
            caption: 'Big Buck Bunny 也来 VBox 刷视频了，轻点画面开启声音。',
            hashtags: '#BigBuckBunny #动画 #VBox',
            likes: 1867,
            comments: 64,
          },
        ]

        var CAPABILITIES = [
          'net',
          'media.image',
          'media.stream',
          'player.overlay',
          'player.surface',
          'download',
          'filters',
          'storage',
          'auth.login',
          'ui',
          'log',
          'theme',
        ]

        var STATUS_LABELS = {
          queued: '排队中',
          downloading: '下载中',
          paused: '已暂停',
          completed: '已完成',
          failed: '失败',
          cancelled: '已取消',
        }

        function $(id) {
          return document.getElementById(id)
        }

        if (!window.vbox) {
          $('result-title').textContent = '未检测到 window.vbox'
          $('result-detail').textContent =
            '本示例需要通过 VBox 插件运行时打开（沙箱 iframe 中由宿主注入 SDK）。'
          return
        }

        var vbox = window.vbox
        var state = {
          tourRunning: false,
          player: null,
          downloads: new Map(),
        }

        /* ---------------- 通用辅助 ---------------- */

        function errorText(error) {
          if (!error) return '未知错误'
          var code = error.code ? error.code + ': ' : ''
          return code + (error.message || String(error))
        }

        function describe(value) {
          if (value === undefined) return '完成'
          if (typeof value === 'string') {
            return value.length > 180 ? value.slice(0, 180) + '…' : value
          }
          try {
            var text = JSON.stringify(value)
            return text.length > 180 ? text.slice(0, 180) + '…' : text
          } catch (error) {
            return String(value)
          }
        }

        function wait(ms) {
          return new Promise(function (resolve) {
            setTimeout(resolve, ms)
          })
        }

        function setOutput(id, text) {
          var el = $(id)
          if (!el) return
          var value = String(text)
          el.textContent = value.length > 6000 ? value.slice(0, 6000) + '\n…（已截断）' : value
        }

        function addLog(message, kind) {
          kind = kind || 'info'
          var list = $('log-list')
          var line = document.createElement('div')
          line.className = 'log-line ' + kind

          var time = document.createElement('span')
          time.className = 'log-time'
          time.textContent = new Date().toLocaleTimeString('zh-CN', { hour12: false })

          var tag = document.createElement('span')
          tag.className = 'log-kind'
          tag.textContent =
            kind === 'success' ? 'OK' : kind === 'warn' ? 'WARN' : kind === 'error' ? 'ERR' : 'INFO'

          var text = document.createElement('span')
          text.className = 'log-msg'
          text.textContent = message

          line.append(time, tag, text)
          list.appendChild(line)
          while (list.children.length > 300) list.removeChild(list.firstElementChild)
          list.scrollTop = list.scrollHeight
        }

        function showResult(title, detail, isError, isSuccess) {
          var bar = $('result-bar')
          bar.classList.toggle('is-error', Boolean(isError))
          bar.classList.toggle('is-success', Boolean(isSuccess))
          $('result-title').textContent = title
          $('result-detail').textContent = detail || ''
        }

        function action(label, fn) {
          addLog('▶ ' + label, 'info')
          return Promise.resolve()
            .then(fn)
            .then(function (result) {
              addLog('✓ ' + label + (result !== undefined ? ' · ' + describe(result) : ''), 'success')
              showResult('✓ ' + label, result !== undefined ? describe(result) : '完成', false, true)
              return result
            })
            .catch(function (error) {
              addLog('✗ ' + label + ' · ' + errorText(error), 'error')
              showResult('✗ ' + label, errorText(error), true, false)
            })
        }

        function wire(id, label, fn) {
          var el = $(id)
          if (el) el.addEventListener('click', function () {
            void action(label, fn)
          })
        }

        /* ---------------- 基本信息 / 能力 ---------------- */

        function renderCapabilities() {
          var box = $('capability-list')
          box.replaceChildren()
          CAPABILITIES.forEach(function (capability) {
            var chip = document.createElement('span')
            var supported = Boolean(vbox.supports(capability))
            chip.className = 'chip ' + (supported ? 'ok' : 'off')
            chip.textContent = capability + ' ' + (supported ? '✓' : '×')
            box.appendChild(chip)
          })
        }

        function refreshInfo() {
          var app = vbox.app
          $('app-name').textContent = app.name || 'VBox 插件'
          $('app-id').textContent = app.id || '-'
          $('app-version').textContent = 'v' + (app.version || '-')
          $('sdk-version').textContent = app.sdkVersion || '-'
          $('host-version').textContent = app.hostVersion || '-'
          $('dev-flag').textContent = app.isDev ? '开发者模式' : '已安装'

          renderCapabilities()

          var list = $('app-info')
          list.replaceChildren()
          var rows = [
            ['插件 ID', app.id],
            ['名称', app.name],
            ['版本', app.version],
            ['SDK 版本', app.sdkVersion],
            ['VBox 版本', app.hostVersion],
            ['运行方式', app.isDev ? '开发者模式（本地目录）' : '已安装插件包'],
          ]
          rows.forEach(function (row) {
            var dt = document.createElement('dt')
            dt.textContent = row[0]
            var dd = document.createElement('dd')
            dd.textContent = row[1] || '-'
            list.append(dt, dd)
          })
          return app
        }

        /* ---------------- 主题 ---------------- */

        var THEME_KEYS = [
          '--bg',
          '--surface',
          '--surface-card',
          '--text',
          '--text-muted',
          '--accent',
          '--accent-weak',
          '--radius-md',
          '--font-mono',
        ]

        function refreshTheme() {
          var mode = vbox.theme.mode || 'dark'
          $('theme-pill').textContent = '主题 · ' + (mode === 'light' ? '浅色' : '深色')
          $('theme-mode').textContent = mode === 'light' ? 'light（浅色）' : 'dark（深色）'

          var tokens = vbox.theme.tokens || {}
          var container = $('theme-tokens')
          container.replaceChildren()
          THEME_KEYS.forEach(function (key) {
            var row = document.createElement('div')
            row.className = 'token'
            var code = document.createElement('code')
            code.textContent = key
            var value = document.createElement('span')
            value.textContent = tokens[key] || '—'
            value.title = tokens[key] || ''
            row.append(code, value)
            container.appendChild(row)
          })
          return {
            mode: mode,
            tokenCount: Object.keys(tokens).length,
          }
        }

        /* ---------------- 网络 ---------------- */

        function demoNetJson() {
          return vbox.net.json(DEMO.networkJson).then(function (data) {
            setOutput('net-result', JSON.stringify(data, null, 2))
            return data
          })
        }

        function demoNetText() {
          return vbox.net.text(DEMO.networkText).then(function (text) {
            setOutput('net-result', text)
            return text
          })
        }

        function demoNetPost() {
          return vbox.net
            .request({
              url: DEMO.networkPost,
              method: 'POST',
              headers: { 'Content-Type': 'application/json' },
              body: JSON.stringify({ from: 'vbox-plugin-demo', message: 'Hello from VBox' }),
              responseType: 'json',
            })
            .then(function (response) {
              var body = response.data && response.data.json ? response.data.json : response.data
              setOutput(
                'net-result',
                'HTTP ' +
                  response.status +
                  ' ' +
                  (response.statusText || '') +
                  '\n' +
                  JSON.stringify(body, null, 2),
              )
              return response
            })
        }

        /* ---------------- 媒体 ---------------- */

        function demoMediaImage() {
          return vbox.media
            .image({ url: DEMO.mediaImage, referer: 'https://httpbin.org/' })
            .then(function (src) {
              var img = $('media-image-view')
              img.src = src
              img.hidden = false
              setOutput('media-result', src)
              return src
            })
        }

        function demoMediaStream() {
          return vbox.media
            .stream({ url: DEMO.mediaStream })
            .then(function (src) {
              setOutput('media-result', src)
              return src
            })
            .catch(function (error) {
              setOutput('media-result', '预期不可用：' + errorText(error))
              throw error
            })
        }

        /* ---------------- 播放器 ---------------- */

        function formatTime(seconds) {
          var value = Number(seconds)
          if (!Number.isFinite(value) || value < 0) return '--'
          var total = Math.floor(value)
          var minutes = Math.floor(total / 60)
          var rest = total % 60
          return minutes + ':' + String(rest).padStart(2, '0')
        }

        function updatePlayerProgress(progress) {
          var percent = Number(progress && progress.percent)
          $('player-progress').style.width =
            (Number.isFinite(percent) ? Math.max(0, Math.min(100, percent)) : 0) + '%'
          var duration = progress && progress.duration
          $('player-time').textContent =
            formatTime(progress && progress.time) + ' / ' + (duration ? formatTime(duration) : '--')
        }

        function updatePlayerUi(handle) {
          var active = state.player ? state.player : handle
          if (!active) {
            $('player-state').textContent = '未播放'
            return
          }
          $('player-state').textContent = '句柄 ' + active.id + ' · ' + active.state
        }

        function setPlayerStageActive(active) {
          var stage = $('player-stage')
          var card = $('player-card')
          var box = $('player-box')
          if (stage) stage.classList.toggle('is-embedded', active)
          if (card) card.classList.toggle('is-player-active', active)
          if (box) box.classList.toggle('is-player-active', active)
        }

        function stopPlayerDemo() {
          var active = state.player
          if (!active) {
            setPlayerStageActive(false)
            updatePlayerUi(null)
            return Promise.resolve('未播放')
          }
          return Promise.resolve()
            .then(function () {
              return active.stop()
            })
            .catch(function (error) {
              addLog('player.stop · ' + errorText(error), 'warn')
            })
            .then(function () {
              state.player = null
              setPlayerStageActive(false)
              updatePlayerUi(null)
              return 'stopped'
            })
        }

        async function demoPlayer(auto) {
          if (state.player) {
            addLog('已有播放中的句柄，请先在播放器里点「返回插件」或等待自动演示结束', 'warn')
            return Promise.resolve('已有播放中的句柄')
          }
          if (feedState.open) await closeFeed(true)
          return vbox.player
            .play(
              {
                url: DEMO.playerVideo,
                title: '本地示例视频 · VBox',
              },
              { autoplay: true, element: $('player-screen') },
            )
            .then(function (handle) {
              state.player = handle
              updatePlayerUi(handle)
              $('player-progress').style.width = '0%'
              $('player-time').textContent = '-- / --'
              setOutput('player-result', 'handleId = ' + handle.id + '\nstate = ' + handle.state)

              handle.on('state', function (value) {
                addLog("player.on('state') → " + value, value === 'error' ? 'error' : 'info')
                if (value === 'playing' || value === 'paused' || value === 'buffering') {
                  setPlayerStageActive(true)
                } else if (value === 'idle' || value === 'ended' || value === 'error') {
                  setPlayerStageActive(false)
                }
                if (value === 'idle' || value === 'ended') state.player = null
                setOutput('player-result', 'handleId = ' + handle.id + '\nstate = ' + value)
                updatePlayerUi(handle)
              })
              handle.on('progress', function (progress) {
                updatePlayerProgress(progress)
              })
              handle.on('ended', function () {
                addLog("player.on('ended')", 'success')
                setPlayerStageActive(false)
                state.player = null
                updatePlayerUi(handle)
              })
              handle.on('error', function (error) {
                addLog("player.on('error') → " + errorText(error), 'error')
                setPlayerStageActive(false)
                state.player = null
                updatePlayerUi(handle)
              })

              if (auto) {
                return runPlayerAuto(handle).then(function () {
                  return handle.id
                })
              }
              return handle.id
            })
            .catch(function (error) {
              setPlayerStageActive(false)
              throw error
            })
        }

        function runPlayerAuto(handle) {
          var step = function (label, fn) {
            return Promise.resolve()
              .then(fn)
              .then(function () {
                addLog('✓ player.' + label, 'success')
              })
              .catch(function (error) {
                addLog('✗ player.' + label + ' · ' + errorText(error), 'warn')
              })
          }

          return wait(900)
            .then(function () {
              return step('setVolume(55)', function () {
                return handle.setVolume(55)
              })
            })
            .then(function () {
              return step('setMuted(true)', function () {
                return handle.setMuted(true)
              })
            })
            .then(function () {
              return wait(550)
            })
            .then(function () {
              return step('setMuted(false)', function () {
                return handle.setMuted(false)
              })
            })
            .then(function () {
              return wait(550)
            })
            .then(function () {
              return step('pause()', function () {
                return handle.pause()
              })
            })
            .then(function () {
              return wait(650)
            })
            .then(function () {
              return step('play()', function () {
                return handle.play()
              })
            })
            .then(function () {
              return wait(550)
            })
            .then(function () {
              return step('toggle()', function () {
                return handle.toggle()
              })
            })
            .then(function () {
              return wait(650)
            })
            .then(function () {
              return step('toggle() 恢复', function () {
                return handle.toggle()
              })
            })
            .then(function () {
              return step('seek(3)', function () {
                return handle.seek(3)
              })
            })
            .then(function () {
              return wait(750)
            })
            .then(function () {
              return step('stop()', function () {
                return handle.stop()
              })
            })
        }

        function demoPlayerMount() {
          return vbox.player
            .mount($('media-image-view'), { url: DEMO.playerVideo }, {})
            .then(function (result) {
              setOutput('player-result', describe(result))
              return result
            })
            .catch(function (error) {
              setOutput('player-result', '预期不可用：' + errorText(error))
              throw error
            })
        }

        /* ---------------- 下载 ---------------- */

        function formatBytes(bytes) {
          var value = Number(bytes)
          if (!Number.isFinite(value) || value < 0) return ''
          if (value < 1024) return value + ' B'
          if (value < 1024 * 1024) return (value / 1024).toFixed(1) + ' KB'
          if (value < 1024 * 1024 * 1024) return (value / (1024 * 1024)).toFixed(1) + ' MB'
          return (value / (1024 * 1024 * 1024)).toFixed(2) + ' GB'
        }

        function describeProgress(progress) {
          if (!progress) return ''
          var parts = []
          if (typeof progress.percent === 'number') {
            parts.push(Math.round(progress.percent) + '%')
          }
          if (typeof progress.receivedBytes === 'number') {
            parts.push(formatBytes(progress.receivedBytes))
          }
          if (progress.totalBytes) parts.push('/ ' + formatBytes(progress.totalBytes))
          if (progress.speedBytesPerSec) {
            parts.push(formatBytes(progress.speedBytesPerSec) + '/s')
          }
          return parts.join(' · ')
        }

        function upsertDownload(task) {
          if (!task || !task.id) return
          state.downloads.set(task.id, task)
        }

        function downloadPercent(task) {
          if (task.progress && typeof task.progress.percent === 'number') {
            return Math.max(0, Math.min(100, task.progress.percent))
          }
          if (
            task.progress &&
            task.progress.totalBytes &&
            typeof task.progress.receivedBytes === 'number'
          ) {
            return Math.max(
              0,
              Math.min(100, (task.progress.receivedBytes / task.progress.totalBytes) * 100),
            )
          }
          return task.status === 'completed' ? 100 : 0
        }

        function renderTasks() {
          var container = $('download-tasks')
          container.replaceChildren()
          if (!state.downloads.size) {
            var empty = document.createElement('p')
            empty.className = 'empty'
            empty.textContent = '没有下载任务'
            container.appendChild(empty)
            return
          }

          state.downloads.forEach(function (task) {
            var row = document.createElement('div')
            row.className = 'task'

            var head = document.createElement('div')
            head.className = 'task-head'
            var title = document.createElement('span')
            title.className = 'task-title'
            title.textContent = task.title || '(未命名)'
            var status = document.createElement('span')
            status.className = 'task-status'
            status.dataset.status = task.status || 'queued'
            status.textContent = STATUS_LABELS[task.status] || task.status || '未知'
            head.append(title, status)

            var bar = document.createElement('div')
            bar.className = 'progress'
            var fill = document.createElement('i')
            fill.style.width = downloadPercent(task).toFixed(1) + '%'
            bar.appendChild(fill)

            var meta = document.createElement('span')
            meta.className = 'task-meta'
            meta.textContent = task.id + (describeProgress(task.progress) ? ' · ' + describeProgress(task.progress) : '')
            if (task.error) meta.textContent += ' · ' + task.error

            var actions = document.createElement('div')
            actions.className = 'task-actions'
            ;[
              ['pause', '暂停'],
              ['resume', '继续'],
              ['retry', '重试'],
              ['cancel', '取消'],
              ['get', '查询'],
            ].forEach(function (item) {
              var button = document.createElement('button')
              button.type = 'button'
              button.className = 'btn small' + (item[0] === 'cancel' ? ' danger' : '')
              button.textContent = item[1]
              button.addEventListener('click', function () {
                void action('download.' + item[0], function () {
                  return demoDownloadControl(item[0], task.id)
                })
              })
              actions.appendChild(button)
            })

            row.append(head, bar, meta, actions)
            container.appendChild(row)
          })
        }

        function demoDownloadCreate() {
          var url = $('download-url').value.trim()
          var title = $('download-title').value.trim() || '未命名下载'
          if (!url) return Promise.reject(new Error('请填写下载地址'))
          return vbox.download.create({ url: url, title: title }).then(function (task) {
            upsertDownload(task)
            renderTasks()
            return task
          })
        }

        function demoDownloadList() {
          return vbox.download.list().then(function (list) {
            state.downloads.clear()
            ;(list || []).forEach(upsertDownload)
            renderTasks()
            return list || []
          })
        }

        function demoDownloadGet() {
          var first = state.downloads.keys().next().value
          if (!first) {
            return Promise.reject(new Error('还没有任务，请先创建或列出任务'))
          }
          return vbox.download.get(first).then(function (task) {
            upsertDownload(task)
            renderTasks()
            return task
          })
        }

        function demoDownloadControl(actionName, id) {
          if (actionName === 'get') {
            return vbox.download.get(id).then(function (task) {
              upsertDownload(task)
              renderTasks()
              return task
            })
          }
          var fn = vbox.download[actionName]
          if (typeof fn !== 'function') {
            return Promise.reject(new Error('未知的下载操作：' + actionName))
          }
          return fn.call(vbox.download, id).then(function () {
            return demoDownloadList().then(function () {
              return actionName + ' → ' + id
            })
          })
        }

        /* ---------------- 滤镜 / 账号 ---------------- */

        function demoFiltersList() {
          return vbox.filters
            .list()
            .then(function (result) {
              setOutput('filters-result', describe(result))
              return result
            })
            .catch(function (error) {
              setOutput('filters-result', '预期不可用：' + errorText(error))
              throw error
            })
        }

        function demoFiltersApply() {
          return vbox.filters
            .apply(['anime4k'])
            .then(function (result) {
              setOutput('filters-result', describe(result))
              return result
            })
            .catch(function (error) {
              setOutput('filters-result', '预期不可用：' + errorText(error))
              throw error
            })
        }

        function demoFiltersClear() {
          return vbox.filters
            .clear()
            .then(function (result) {
              setOutput('filters-result', describe(result))
              return result
            })
            .catch(function (error) {
              setOutput('filters-result', '预期不可用：' + errorText(error))
              throw error
            })
        }

        function demoAuthLogin() {
          return vbox.auth
            .openLogin({ reason: 'VBox 插件演示', service: 'example' })
            .then(function (result) {
              setOutput('auth-result', describe(result))
              return result
            })
            .catch(function (error) {
              setOutput('auth-result', '预期不可用：' + errorText(error))
              throw error
            })
        }

        /* ---------------- 存储 ---------------- */

        function parseStorageValue(raw) {
          try {
            return JSON.parse(raw)
          } catch (error) {
            return raw
          }
        }

        function demoStorageSet() {
          var key = $('storage-key').value.trim()
          if (!key) return Promise.reject(new Error('请填写存储键'))
          var value = parseStorageValue($('storage-value').value)
          return vbox.storage.set(key, value).then(function () {
            setOutput('storage-result', JSON.stringify({ key: key, value: value }, null, 2))
            return value
          })
        }

        function demoStorageGet() {
          var key = $('storage-key').value.trim()
          if (!key) return Promise.reject(new Error('请填写存储键'))
          return vbox.storage.get(key).then(function (value) {
            setOutput('storage-result', value === undefined ? 'undefined（不存在）' : JSON.stringify(value, null, 2))
            return value
          })
        }

        function demoStorageRemove() {
          var key = $('storage-key').value.trim()
          if (!key) return Promise.reject(new Error('请填写存储键'))
          return vbox.storage.remove(key).then(function () {
            setOutput('storage-result', '已删除 ' + key)
            return key
          })
        }

        function demoStorageKeys() {
          return vbox.storage.keys().then(function (keys) {
            setOutput('storage-result', JSON.stringify(keys, null, 2))
            return keys
          })
        }

        function demoStorageClear() {
          return vbox.storage.clear().then(function () {
            setOutput('storage-result', '已清空插件存储')
            return '已清空'
          })
        }

        /* ---------------- 界面辅助 ---------------- */

        function demoToast() {
          vbox.ui.toast('来自 Hello VBox 的问候 👋', { type: 'success' })
          return 'toast 已发送'
        }

        function demoUiConfirm() {
          return vbox.ui
            .confirm({
              title: 'VBox 插件演示',
              message: '这是由插件通过 vbox.ui.confirm 触发的确认框。点击「继续」后会在页面显示结果。',
              confirmText: '继续',
              cancelText: '取消',
            })
            .then(function (ok) {
              setOutput('ui-result', 'confirm → ' + ok)
              return ok
            })
        }

        function demoUiCopy() {
          return vbox.ui.copyText('Hello from VBox plugin demo').then(function () {
            setOutput('ui-result', '已复制：Hello from VBox plugin demo')
            return '已复制'
          })
        }

        function demoUiOpen() {
          return vbox.ui.openUrl(DEMO.externalUrl).then(function () {
            setOutput('ui-result', '已请求在系统浏览器打开 ' + DEMO.externalUrl)
            return '已请求打开外链'
          })
        }

        /* ---------------- 日志 ---------------- */

        function sendLog(level) {
          vbox.log[level]('Hello VBox demo · ' + level, { from: vbox.app.id })
          setOutput('log-result', 'vbox.log.' + level + ' 已发送')
          return level
        }

        /* ---------------- 一键演示 ---------------- */

        function tryStep(label, fn, expectedFailure) {
          addLog('▶ ' + label, 'info')
          return Promise.resolve()
            .then(fn)
            .then(function (result) {
              addLog('✓ ' + label + (result !== undefined ? ' · ' + describe(result) : ''), 'success')
              return result
            })
            .catch(function (error) {
              addLog(
                (expectedFailure ? '○ 预期不可用 ' : '✗ ') + label + ' · ' + errorText(error),
                expectedFailure ? 'warn' : 'error',
              )
              return undefined
            })
        }

        function runTour() {
          if (state.tourRunning) return Promise.resolve()
          state.tourRunning = true
          var button = $('run-tour')
          if (button) {
            button.disabled = true
            button.textContent = '演示中…'
          }

          addLog('===== 一键演示全部能力 =====', 'info')
          showResult(
            '一键演示',
            '按顺序调用 window.vbox 的公开能力；标记「规划」的能力会返回预期提示。',
            false,
            false,
          )

          return Promise.resolve()
            .then(function () {
              addLog('vbox.app → ' + describe(vbox.app), 'success')
              addLog(
                'vbox.supports → ' +
                  (CAPABILITIES.filter(function (cap) {
                    return vbox.supports(cap)
                  }).join('、') || '无'),
                'success',
              )
              return tryStep('theme（读取 token 并订阅 onChange）', refreshTheme)
            })
            .then(function () {
              return tryStep('net.json', demoNetJson)
            })
            .then(function () {
              return tryStep('net.text', demoNetText)
            })
            .then(function () {
              return tryStep('net.request（POST）', demoNetPost)
            })
            .then(function () {
              return tryStep('media.image', demoMediaImage)
            })
            .then(function () {
              return tryStep('media.stream（规划中）', demoMediaStream, true)
            })
            .then(function () {
              $('storage-value').value = '你好，VBox'
              return tryStep('storage.set', demoStorageSet)
            })
            .then(function () {
              return tryStep('storage.get', demoStorageGet)
            })
            .then(function () {
              return tryStep('storage.keys', demoStorageKeys)
            })
            .then(function () {
              return tryStep('storage.remove', demoStorageRemove)
            })
            .then(function () {
              return tryStep('storage.clear', demoStorageClear)
            })
            .then(function () {
              return tryStep('filters.list（规划中）', demoFiltersList, true)
            })
            .then(function () {
              return tryStep('filters.apply（规划中）', demoFiltersApply, true)
            })
            .then(function () {
              return tryStep('filters.clear（规划中）', demoFiltersClear, true)
            })
            .then(function () {
              return tryStep('auth.openLogin（规划中）', demoAuthLogin, true)
            })
            .then(function () {
              return tryStep('ui.toast', function () {
                return demoToast()
              })
            })
            .then(function () {
              return tryStep('ui.confirm', demoUiConfirm)
            })
            .then(function () {
              return tryStep('ui.copyText', demoUiCopy)
            })
            .then(function () {
              return tryStep('ui.openUrl', demoUiOpen)
            })
            .then(function () {
              return tryStep('log.debug', function () {
                return sendLog('debug')
              })
            })
            .then(function () {
              return tryStep('log.info', function () {
                return sendLog('info')
              })
            })
            .then(function () {
              return tryStep('log.warn', function () {
                return sendLog('warn')
              })
            })
            .then(function () {
              return tryStep('log.error', function () {
                return sendLog('error')
              })
            })
            .then(function () {
              return tryStep('download.create', demoDownloadCreate)
            })
            .then(function () {
              return tryStep('download.list', demoDownloadList)
            })
            .then(function () {
              return tryStep('download.get', demoDownloadGet)
            })
            .then(function () {
              var downloadId = state.downloads.keys().next().value
              if (!downloadId) {
                addLog('○ 没有下载任务，跳过 pause / resume / retry / cancel', 'warn')
                return undefined
              }
              return tryStep('download.pause', function () {
                return demoDownloadControl('pause', downloadId)
              })
                .then(function () {
                  return tryStep('download.resume', function () {
                    return demoDownloadControl('resume', downloadId)
                  })
                })
                .then(function () {
                  return tryStep('download.retry', function () {
                    return demoDownloadControl('retry', downloadId)
                  })
                })
                .then(function () {
                  return tryStep('download.cancel', function () {
                    return demoDownloadControl('cancel', downloadId)
                  })
                })
            })
            .then(function () {
              return tryStep('player.play 与句柄控制', function () {
                return demoPlayer(true)
              })
            })
            .then(function () {
              return tryStep('player.mount（规划中）', demoPlayerMount, true)
            })
            .then(function () {
              addLog('===== 一键演示结束 =====', 'success')
              showResult(
                '一键演示结束',
                '所有能力均已调用；规划中的能力返回 E_NOT_SUPPORTED 属于预期行为。',
                false,
                true,
              )
            })
            .catch(function (error) {
              addLog('一键演示中止：' + errorText(error), 'error')
              showResult('一键演示中止', errorText(error), true, false)
            })
            .then(function () {
              state.tourRunning = false
              if (button) {
                button.disabled = false
                button.textContent = '一键演示全部能力'
              }
            })
        }

        /* ---------------- 竖屏视频流 ---------------- */

        var feedState = {
          built: false,
          open: false,
          active: -1,
          muted: true,
          lockUntil: 0,
          suppressUntil: 0,
          dragging: false,
          dragStartY: 0,
          dragStartScroll: 0,
          dragPointerId: null,
          suppressClickUntil: 0,
          observer: null,
          handle: null,
          graceHandle: null,
          playSeq: 0,
          startTimer: null,
          needsStart: false,
        }

        function formatFeedCount(value) {
          var count = Number(value) || 0
          return count >= 10000 ? (count / 10000).toFixed(1) + 'w' : String(count)
        }

        function feedSlides() {
          var viewport = $('feed-viewport')
          return viewport
            ? Array.prototype.slice.call(viewport.querySelectorAll('.feed-slide'))
            : []
        }

        function feedIcon(kind) {
          if (kind === 'heart') {
            return '<svg viewBox="0 0 24 24" width="24" height="24" aria-hidden="true"><path fill="currentColor" d="M12 21.2 4.9 14.6C1.9 11.8.5 9.6.5 6.8.5 3.7 2.9 1.5 5.8 1.5c1.7 0 3.2.8 4.2 2.1 1-1.3 2.5-2.1 4.2-2.1 2.9 0 5.3 2.2 5.3 5.3 0 2.8-1.4 5-4.4 7.8L12 21.2z"/></svg>'
          }
          return '<svg viewBox="0 0 24 24" width="24" height="24" aria-hidden="true"><path fill="currentColor" d="M4 3h16a2 2 0 0 1 2 2v10a2 2 0 0 1-2 2H9.2L4 21v-4H4a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2zm5 5a1.4 1.4 0 1 0 0 2.8A1.4 1.4 0 0 0 9 8zm6 0a1.4 1.4 0 1 0 0 2.8A1.4 1.4 0 0 0 15 8z"/></svg>'
        }

        function buildFeed() {
          if (feedState.built) return
          feedState.built = true
          var viewport = $('feed-viewport')
          if (!viewport) return

          FEED_VIDEOS.forEach(function (item, index) {
            var slide = document.createElement('section')
            slide.className = 'feed-slide'
            slide.dataset.index = String(index)
            slide.setAttribute('aria-label', item.author + ' 的视频')
            slide.innerHTML =
              '<div class="feed-screen" aria-hidden="true"></div>' +
              '<div class="feed-cover" aria-hidden="true"><img alt=""></div>' +
              '<div class="feed-gradient" aria-hidden="true"></div>' +
              '<div class="feed-error" role="status">视频加载失败，继续滑动切换下一个</div>' +
              '<div class="feed-info">' +
              '  <strong class="feed-author"></strong>' +
              '  <p class="feed-caption"></p>' +
              '  <p class="feed-hashtags"></p>' +
              '</div>' +
              '<div class="feed-actions">' +
              '  <button type="button" class="feed-action feed-action-like" aria-label="点赞">' +
              '    <span class="feed-action-icon">' + feedIcon('heart') + '</span>' +
              '    <span class="feed-action-label"></span>' +
              '  </button>' +
              '  <button type="button" class="feed-action feed-action-comment" aria-label="评论">' +
              '    <span class="feed-action-icon">' + feedIcon('comment') + '</span>' +
              '    <span class="feed-action-label"></span>' +
              '  </button>' +
              '</div>'

            var likeLabel = slide.querySelector('.feed-action-like .feed-action-label')
            slide.querySelector('.feed-cover img').src = item.poster
            slide.querySelector('.feed-author').textContent = item.author
            slide.querySelector('.feed-caption').textContent = item.caption
            slide.querySelector('.feed-hashtags').textContent = item.hashtags
            likeLabel.textContent = formatFeedCount(item.likes)
            slide.querySelector('.feed-action-comment .feed-action-label').textContent =
              formatFeedCount(item.comments)

            slide.querySelector('.feed-action-like').addEventListener('click', function (event) {
              event.stopPropagation()
              var liked = slide.classList.toggle('is-liked')
              likeLabel.textContent = formatFeedCount(item.likes + (liked ? 1 : 0))
            })
            slide
              .querySelector('.feed-action-comment')
              .addEventListener('click', function (event) {
                event.stopPropagation()
                try {
                  void Promise.resolve(
                    vbox.ui.toast('评论功能为信息流界面演示', 'info'),
                  ).catch(function () {})
                } catch (error) {
                  /* 评论按钮只是界面演示 */
                }
              })
            viewport.appendChild(slide)
          })
        }

        function updateFeedProgress(progress) {
          var bar = $('feed-progress-bar')
          if (!bar) return
          var ratio = 0
          if (progress && typeof progress.percent === 'number' && isFinite(progress.percent)) {
            ratio = progress.percent / 100
          } else if (progress && Number(progress.duration) > 0) {
            ratio = Number(progress.time) / Number(progress.duration)
          }
          bar.style.width = (Math.max(0, Math.min(1, ratio)) * 100).toFixed(1) + '%'
        }

        function updateFeedMute() {
          var button = $('feed-mute')
          if (button) button.textContent = feedState.muted ? '开启声音' : '关闭声音'
        }

        function clearFeedStartTimer() {
          if (feedState.startTimer) {
            window.clearTimeout(feedState.startTimer)
            feedState.startTimer = null
          }
        }

        function feedSettled(index) {
          var viewport = $('feed-viewport')
          var slides = feedSlides()
          var slide = slides[index]
          if (!viewport || !slide) return false
          return Math.abs(viewport.scrollTop - slide.offsetTop) <= Math.max(1.5, viewport.clientHeight * 0.01)
        }

        function scheduleFeedPlayback(delay) {
          clearFeedStartTimer()
          if (!feedState.open || !feedState.needsStart || feedState.dragging) return
          feedState.startTimer = window.setTimeout(function () {
            feedState.startTimer = null
            if (!feedState.open || !feedState.needsStart || feedState.dragging) return
            if (!feedSettled(feedState.active)) {
              scheduleFeedPlayback(100)
              return
            }
            startFeedPlayback(feedState.active, feedState.playSeq)
          }, delay || 160)
        }

        function markFeedError(slide, message) {
          if (!slide) return
          slide.classList.remove('is-loading', 'is-playing')
          slide.classList.add('is-error')
          var box = slide.querySelector('.feed-error')
          if (box && message) box.textContent = message
        }

        function startFeedPlayback(index, token) {
          var slides = feedSlides()
          var slide = slides[index]
          var item = FEED_VIDEOS[index]
          var screen = slide && slide.querySelector('.feed-screen')
          if (!slide || !item || !screen) return
          if (!vbox.supports('player.embed')) {
            markFeedError(slide, '当前 VBox 版本不支持原生内嵌播放，请升级')
            return
          }
          feedState.needsStart = false
          // 新视频开始接管前，再停掉上一段（滚动期间先保留旧画面冻结层，避免离开时闪一下）
          var stale = feedState.graceHandle
          feedState.graceHandle = null
          if (stale) {
            try {
              void Promise.resolve(stale.stop()).catch(function () {})
            } catch (error) {
              /* 旧句柄已经随宿主切换释放 */
            }
          }
          slides.forEach(function (item, slideIndex) {
            if (slideIndex !== index) {
              item.classList.remove('is-playing', 'is-loading', 'is-error')
            }
          })
          slide.classList.remove('is-error', 'is-loading', 'is-playing')
          Promise.resolve()
            .then(function () {
              return vbox.player.play(
                {
                  url: new URL(item.file, location.href).href,
                  title: item.author,
                  startSec: 0,
                },
                {
                  element: screen,
                  muted: feedState.muted,
                  volume: 100,
                },
              )
            })
            .then(function (handle) {
              if (token !== feedState.playSeq || !feedState.open || feedState.active !== index) {
                try {
                  void Promise.resolve(handle.stop()).catch(function () {})
                } catch (error) {
                  /* 已被新播放接管 */
                }
                return
              }
              feedState.handle = handle
              handle.on('state', function (state) {
                if (feedState.handle !== handle || feedState.active !== index) return
                if (state === 'playing') {
                  slide.classList.remove('is-loading', 'is-error')
                  slide.classList.add('is-playing')
                } else if (state === 'error') {
                  markFeedError(slide, '原生播放器加载失败，继续滑动切换下一个')
                }
              })
              handle.on('progress', function (progress) {
                if (feedState.handle !== handle || feedState.active !== index) return
                updateFeedProgress(progress)
              })
              handle.on('ended', function () {
                if (feedState.handle !== handle || !feedState.open || feedState.active !== index) return
                feedState.handle = null
                // 单条视频循环：结束时重新接管同一路原生播放。
                startFeedPlayback(index, token)
              })
              handle.on('error', function (error) {
                if (feedState.handle !== handle) return
                markFeedError(slide, '播放失败：' + errorText(error))
              })
            })
            .catch(function (error) {
              if (token !== feedState.playSeq || feedState.active !== index) return
              markFeedError(slide, '播放失败：' + errorText(error))
            })
        }

        function setActiveFeed(index) {
          var slides = feedSlides()
          if (!slides.length) return
          var target = Math.max(0, Math.min(slides.length - 1, index))
          if (feedState.active !== target) {
            feedState.active = target
            feedState.playSeq += 1
            feedState.needsStart = true
            clearFeedStartTimer()
            var previous = feedState.handle
            feedState.handle = null
            if (previous) {
              // 不立刻 stop：先留着旧句柄让滚动事件冻结旧画面，等新视频真正起播前再释放。
              if (feedState.graceHandle && feedState.graceHandle !== previous) {
                try {
                  void Promise.resolve(feedState.graceHandle.stop()).catch(function () {})
                } catch (error) {
                  /* 忽略 */
                }
              }
              feedState.graceHandle = previous
            }
            slides.forEach(function (slide, slideIndex) {
              if (slideIndex === target) {
                slide.classList.add('is-active')
                return
              }
              slide.classList.remove('is-active', 'is-loading', 'is-error')
            })
            var count = $('feed-count')
            var progress = $('feed-progress-bar')
            if (count) count.textContent = target + 1 + ' / ' + slides.length
            if (progress) progress.style.width = '0%'
          }
          updateFeedMute()
          scheduleFeedPlayback(160)
        }

        function goToFeed(index) {
          var slides = feedSlides()
          if (!slides.length) return
          var target = Math.max(0, Math.min(slides.length - 1, index))
          var viewport = $('feed-viewport')
          if (!viewport) return
          feedState.lockUntil = Date.now() + 560
          feedState.suppressUntil = performance.now() + 760
          if (target !== feedState.active) {
            setActiveFeed(target)
          } else {
            var handle = feedState.handle
            if (handle && handle.state === 'paused') {
              handle.play().catch(function () {})
            }
          }
          viewport.scrollTo({ top: target * viewport.clientHeight, behavior: 'smooth' })
        }

        function toggleFeedMute() {
          feedState.muted = !feedState.muted
          var handle = feedState.handle
          if (handle) {
            try {
              void Promise.resolve(handle.setMuted(feedState.muted)).catch(function () {})
            } catch (error) {
              /* 播放器切换中忽略 */
            }
          }
          updateFeedMute()
        }

        function openFeed(reset) {
          buildFeed()
          var viewport = $('feed-viewport')
          if (!viewport) return
          if (feedState.open && feedState.handle) {
            var existingStart = $('feed-start')
            if (existingStart) existingStart.hidden = true
            return
          }
          feedState.open = true
          feedState.dragging = false
          feedState.needsStart = true
          feedState.lockUntil = 0
          feedState.suppressUntil = 0
          feedState.suppressClickUntil = 0
          feedState.playSeq += 1
          clearFeedStartTimer()
          var slides = feedSlides()
          if (!slides.length) return
          if (reset) {
            feedState.active = -1
            feedState.muted = true
            viewport.scrollTop = 0
            slides.forEach(function (slide) {
              slide.classList.remove('is-active', 'is-loading', 'is-playing', 'is-error')
            })
            var progressBar = $('feed-progress-bar')
            if (progressBar) progressBar.style.width = '0%'
          }
          var target = feedState.active >= 0 ? feedState.active : 0
          feedState.active = target
          slides.forEach(function (slide, slideIndex) {
            if (slideIndex === target) slide.classList.add('is-active')
            else slide.classList.remove('is-active', 'is-loading', 'is-playing', 'is-error')
          })
          var count = $('feed-count')
          if (count) count.textContent = target + 1 + ' / ' + slides.length
          var start = $('feed-start')
          if (start) start.hidden = true
          var stage = document.querySelector('.feed-stage')
          if (stage) stage.classList.add('is-open')
          viewport.classList.remove('is-dragging')
          updateFeedMute()
          try {
            viewport.focus({ preventScroll: true })
          } catch (error) {
            viewport.focus()
          }
          scheduleFeedPlayback(reset ? 80 : 40)
        }

        async function closeFeed(keepPosition) {
          feedState.open = false
          feedState.dragging = false
          feedState.needsStart = false
          clearFeedStartTimer()
          feedState.playSeq += 1
          var handle = feedState.handle
          feedState.handle = null
          if (handle) {
            try {
              await Promise.resolve(handle.stop()).catch(function () {})
            } catch (error) {
              /* 播放器已经停止 */
            }
          }
          var grace = feedState.graceHandle
          feedState.graceHandle = null
          if (grace) {
            try {
              await Promise.resolve(grace.stop()).catch(function () {})
            } catch (error) {
              /* 播放器已经停止 */
            }
          }
          var viewport = $('feed-viewport')
          if (viewport) viewport.classList.remove('is-dragging')
          feedSlides().forEach(function (slide) {
            slide.classList.remove('is-loading', 'is-playing', 'is-error')
          })
          if (!keepPosition) {
            if (viewport) viewport.scrollTop = 0
            feedState.active = -1
            feedState.suppressUntil = 0
            feedSlides().forEach(function (slide) {
              slide.classList.remove('is-active')
            })
            var progress = $('feed-progress-bar')
            if (progress) progress.style.width = '0%'
            var count = $('feed-count')
            if (count) count.textContent = '1 / ' + feedSlides().length
          }
          var start = $('feed-start')
          if (start) start.hidden = false
          var stage = document.querySelector('.feed-stage')
          if (stage) stage.classList.remove('is-open')
        }

        function jumpToFeed() {
          var card = $('feed-card')
          if (card && card.scrollIntoView) {
            card.scrollIntoView({ behavior: 'smooth', block: 'center' })
          }
          openFeed(false)
        }

        function initFeed() {
          var viewport = $('feed-viewport')
          if (!viewport) return
          buildFeed()

          viewport.addEventListener(
            'scroll',
            function () {
              if (!feedState.open || !feedState.needsStart || feedState.dragging) return
              scheduleFeedPlayback(140)
            },
            { passive: true },
          )

          if ('IntersectionObserver' in window) {
            feedState.observer = new IntersectionObserver(
              function (entries) {
                if (!feedState.open || feedState.dragging) return
                if (performance.now() < feedState.suppressUntil) return
                var best = null
                entries.forEach(function (entry) {
                  if (
                    entry.isIntersecting &&
                    entry.intersectionRatio >= 0.55 &&
                    (!best || entry.intersectionRatio > best.intersectionRatio)
                  ) {
                    best = entry
                  }
                })
                if (!best) return
                var index = Number(best.target.dataset.index)
                if (Number.isFinite(index) && index !== feedState.active) {
                  setActiveFeed(index)
                }
              },
              { root: viewport, threshold: [0.55, 0.75] },
            )
            feedSlides().forEach(function (slide) {
              feedState.observer.observe(slide)
            })
          }

          viewport.addEventListener(
            'wheel',
            function (event) {
              if (!feedState.open || event.deltaY === 0) return
              event.preventDefault()
              if (Date.now() < feedState.lockUntil) return
              var base = feedState.active < 0 ? 0 : feedState.active
              goToFeed(base + (event.deltaY > 0 ? 1 : -1))
            },
            { passive: false },
          )

          viewport.addEventListener('keydown', function (event) {
            if (!feedState.open) return
            if (event.key === 'ArrowDown' || event.key === 'PageDown') {
              event.preventDefault()
              goToFeed(feedState.active + 1)
            } else if (event.key === 'ArrowUp' || event.key === 'PageUp') {
              event.preventDefault()
              goToFeed(feedState.active - 1)
            }
          })

          viewport.addEventListener('pointerdown', function (event) {
            if (!feedState.open || event.pointerType !== 'mouse' || event.button !== 0) return
            if (event.target.closest && event.target.closest('.feed-action')) return
            feedState.dragging = true
            feedState.dragStartY = event.clientY
            feedState.dragStartScroll = viewport.scrollTop
            feedState.dragPointerId = event.pointerId
            viewport.classList.add('is-dragging')
            try {
              viewport.setPointerCapture(event.pointerId)
            } catch (error) {
              /* 忽略指针捕获失败 */
            }
          })

          viewport.addEventListener('pointermove', function (event) {
            if (!feedState.dragging || event.pointerId !== feedState.dragPointerId) return
            var delta = event.clientY - feedState.dragStartY
            viewport.scrollTop = feedState.dragStartScroll - delta
          })

          function endFeedDrag(event) {
            if (!feedState.dragging) return
            if (event.pointerId !== undefined && event.pointerId !== feedState.dragPointerId) return
            feedState.dragging = false
            viewport.classList.remove('is-dragging')
            feedState.suppressClickUntil = performance.now() + 350
            try {
              viewport.releasePointerCapture(feedState.dragPointerId)
            } catch (error) {
              /* 忽略指针释放失败 */
            }
            var delta =
              (typeof event.clientY === 'number' ? event.clientY : feedState.dragStartY) -
              feedState.dragStartY
            var base = feedState.active < 0 ? 0 : feedState.active
            var target = base
            if (Math.abs(delta) > 64) {
              target += delta < 0 ? 1 : -1
            } else {
              target = Math.max(
                0,
                Math.min(
                  FEED_VIDEOS.length - 1,
                  Math.round(viewport.scrollTop / Math.max(1, viewport.clientHeight)),
                ),
              )
            }
            goToFeed(target)
          }

          viewport.addEventListener('pointerup', endFeedDrag)
          viewport.addEventListener('pointercancel', endFeedDrag)

          viewport.addEventListener('click', function (event) {
            if (event.target.closest && event.target.closest('.feed-action')) return
            if (!feedState.open) {
              openFeed(false)
              return
            }
            if (performance.now() < feedState.suppressClickUntil) return
            var base = feedState.active < 0 ? 0 : feedState.active
            if (Math.abs(viewport.scrollTop - base * viewport.clientHeight) > 3) return
            toggleFeedMute()
          })

          window.addEventListener('resize', function () {
            if (!feedState.open || feedState.active < 0) return
            feedState.suppressUntil = performance.now() + 500
            viewport.scrollTop = feedState.active * viewport.clientHeight
          })

          var openButton = $('open-feed')
          if (openButton) openButton.addEventListener('click', jumpToFeed)
          var startButton = $('feed-start')
          if (startButton) {
            startButton.addEventListener('click', function () {
              openFeed(false)
            })
          }
          var muteButton = $('feed-mute')
          if (muteButton) muteButton.addEventListener('click', toggleFeedMute)
        }

        /* ---------------- 绑定与初始化 ---------------- */

        wire('info-refresh', '读取 app 信息', refreshInfo)
        wire('theme-refresh', '读取主题 token', refreshTheme)
        wire('net-json', 'net.json', demoNetJson)
        wire('net-text', 'net.text', demoNetText)
        wire('net-post', 'net.request', demoNetPost)
        wire('media-image', 'media.image', demoMediaImage)
        wire('media-stream', 'media.stream', demoMediaStream)
        wire('player-play', 'player.play', function () {
          return demoPlayer(false)
        })
        wire('player-auto', 'player.play + 句柄控制', function () {
          return demoPlayer(true)
        })
        wire('player-mount', 'player.stop', stopPlayerDemo)
        wire('download-create', 'download.create', demoDownloadCreate)
        wire('download-list-btn', 'download.list', demoDownloadList)
        wire('download-get', 'download.get', demoDownloadGet)
        wire('filters-list', 'filters.list', demoFiltersList)
        wire('filters-apply', 'filters.apply', demoFiltersApply)
        wire('filters-clear', 'filters.clear', demoFiltersClear)
        wire('storage-set', 'storage.set', demoStorageSet)
        wire('storage-get', 'storage.get', demoStorageGet)
        wire('storage-remove', 'storage.remove', demoStorageRemove)
        wire('storage-keys', 'storage.keys', demoStorageKeys)
        wire('storage-clear', 'storage.clear', demoStorageClear)
        wire('auth-login', 'auth.openLogin', demoAuthLogin)
        wire('ui-toast', 'ui.toast', function () {
          return demoToast()
        })
        wire('ui-confirm', 'ui.confirm', demoUiConfirm)
        wire('ui-copy', 'ui.copyText', demoUiCopy)
        wire('ui-open', 'ui.openUrl', demoUiOpen)
        wire('log-debug', 'log.debug', function () {
          return sendLog('debug')
        })
        wire('log-info', 'log.info', function () {
          return sendLog('info')
        })
        wire('log-warn', 'log.warn', function () {
          return sendLog('warn')
        })
        wire('log-error', 'log.error', function () {
          return sendLog('error')
        })
        $('run-tour').addEventListener('click', function () {
          void runTour()
        })
        $('clear-log').addEventListener('click', function () {
          $('log-list').replaceChildren()
          addLog('日志已清空', 'info')
        })

        vbox.theme.onChange(function (mode) {
          addLog('theme.onChange → ' + mode, 'info')
          refreshTheme()
        })
        vbox.download.onChange(function (task) {
          upsertDownload(task)
          renderTasks()
          addLog(
            'download.onChange · ' +
              (task.title || task.id) +
              ' · ' +
              (STATUS_LABELS[task.status] || task.status || '未知'),
            task.status === 'failed' ? 'error' : 'info',
          )
        })

        initFeed()
        refreshInfo()
        refreshTheme()
        renderTasks()
        addLog('插件已启动，window.vbox 可用', 'success')
      })()
