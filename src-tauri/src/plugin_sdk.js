/* VBox 应用型插件 SDK（宿主注入到插件入口 HTML 的 head 中）。
 * 契约见 src/docs/plugins/vbox-api.d.ts；只通过 postMessage 与宿主通信，
 * 插件页面自身没有 Tauri IPC、Node 或宿主 Cookie 的访问权。 */
(function () {
  'use strict'

  var boot = window.__VBOX_BOOT__ || {
    sessionId: '',
    pluginId: '',
    name: '',
    version: '',
    sdkVersion: '1.0.0',
    hostVersion: '',
    isDev: false,
    permissions: [],
  }
  var parentWindow = window.parent
  var seq = 0
  var pending = new Map()
  var themeListeners = new Set()
  var downloadListeners = new Set()
  var playerHandles = new Map()
  var pendingPlayerEvents = new Map()
  var themeMode = 'dark'
  var themeTokens = {}
  var appliedTokens = new Set()
  var CAPABILITIES = [
    'net',
    'media.image',
    'player.overlay',
    'player.embed',
    'download',
    'storage',
    'ui',
    'log',
    'theme',
  ]

  function rpcError(code, message, details) {
    var error = new Error(message || code)
    error.code = code || 'E_INTERNAL'
    if (details !== undefined) error.details = details
    return error
  }

  function postToHost(message) {
    try {
      parentWindow.postMessage(message, '*')
    } catch (error) {
      /* 宿主已关闭时忽略 */
    }
  }

  function rpc(method, params) {
    return new Promise(function (resolve, reject) {
      var id = String(++seq)
      pending.set(id, { resolve: resolve, reject: reject })
      postToHost({ source: 'vbox-plugin', type: 'call', id: id, method: method, params: params || {} })
    })
  }

  function fire(method, params) {
    rpc(method, params).catch(function () {})
  }

  window.addEventListener('message', function (event) {
    if (event.source !== parentWindow) return
    var message = event.data
    if (!message || message.source !== 'vbox-host') return
    if (message.type === 'reply') {
      var waiter = pending.get(message.id)
      if (!waiter) return
      pending.delete(message.id)
      if (message.ok) {
        waiter.resolve(message.result)
      } else {
        var detail = message.error || {}
        waiter.reject(rpcError(detail.code, detail.message, detail.details))
      }
      return
    }
    if (message.type === 'event') handleHostEvent(message.event, message.payload)
  })

  /* ---------------- 主题 ---------------- */

  function applyTokens(tokens) {
    if (!tokens || typeof tokens !== 'object') return
    var next = {}
    Object.keys(tokens).forEach(function (key) {
      if (key.indexOf('--') !== 0) return
      var value = tokens[key]
      if (typeof value !== 'string') return
      next[key] = value
      try {
        document.documentElement.style.setProperty(key, value)
      } catch (error) {
        /* 非法 token 值忽略 */
      }
    })
    appliedTokens.forEach(function (key) {
      if (!(key in next)) {
        try {
          document.documentElement.style.removeProperty(key)
        } catch (error) {
          /* 忽略 */
        }
      }
    })
    appliedTokens = new Set(Object.keys(next))
    themeTokens = next
  }

  function handleHostEvent(name, payload) {
    if (name === 'theme') {
      if (payload && (payload.mode === 'light' || payload.mode === 'dark')) themeMode = payload.mode
      if (payload) applyTokens(payload.tokens)
      themeListeners.forEach(function (listener) {
        try {
          listener(themeMode)
        } catch (error) {
          report('error', ['theme listener error: ' + error])
        }
      })
      return
    }
    if (name === 'navigate') {
      var page = String((payload && payload.page) || '').replace(/^\/+/, '')
      var hash = page ? '#/' + page : '#/'
      try {
        if (window.location.hash !== hash) window.location.hash = hash
      } catch (error) {
        /* 忽略 */
      }
      return
    }
    if (name === 'player') {
      handlePlayerEvent(payload || {})
      return
    }
    if (name === 'download') {
      downloadListeners.forEach(function (listener) {
        try {
          listener(payload && payload.task)
        } catch (error) {
          report('error', ['download listener error: ' + error])
        }
      })
    }
  }

  /* ---------------- 开发者控制台 ---------------- */

  function serializeArg(value) {
    if (typeof value === 'string') return value.length > 4000 ? value.slice(0, 4000) + '…' : value
    if (value instanceof Error) return value.stack || value.message || String(value)
    try {
      var text = JSON.stringify(value)
      if (text !== undefined) return text.length > 4000 ? text.slice(0, 4000) + '…' : text
    } catch (error) {
      /* 循环引用等 */
    }
    try {
      return String(value)
    } catch (error) {
      return '[unserializable]'
    }
  }

  function report(level, args) {
    fire('log', {
      level: level,
      args: (args || []).map(serializeArg),
    })
  }

  if (boot.isDev) {
    ;['debug', 'info', 'warn', 'error'].forEach(function (level) {
      var original = console[level]
      console[level] = function () {
        try {
          report(level, Array.prototype.slice.call(arguments))
        } catch (error) {
          /* 忽略 */
        }
        if (original) original.apply(console, arguments)
      }
    })
    window.addEventListener('error', function (event) {
      report('error', ['Uncaught: ' + (event.message || event.error)])
    })
    window.addEventListener('unhandledrejection', function (event) {
      var reason = event.reason
      report('error', ['Unhandled rejection: ' + (reason && reason.message ? reason.message : reason)])
    })
  }

  /* ---------------- 网络 ---------------- */

  function buildUrl(url, query) {
    var parsed
    try {
      parsed = new URL(String(url))
    } catch (error) {
      throw rpcError('E_INVALID_ARGUMENT', '无效的请求地址')
    }
    if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
      throw rpcError('E_NOT_ALLOWED', '只允许 http/https 请求')
    }
    if (query && typeof query === 'object') {
      Object.keys(query).forEach(function (key) {
        var value = query[key]
        if (value === null || value === undefined) return
        parsed.searchParams.append(key, String(value))
      })
    }
    return parsed.toString()
  }

  function bytesToBase64(bytes) {
    var chunks = []
    var step = 0x8000
    for (var i = 0; i < bytes.length; i += step) {
      var part = bytes.subarray(i, i + step)
      var text = ''
      for (var j = 0; j < part.length; j++) text += String.fromCharCode(part[j])
      chunks.push(text)
    }
    return btoa(chunks.join(''))
  }

  function base64ToBytes(text) {
    var binary = atob(text || '')
    var bytes = new Uint8Array(binary.length)
    for (var i = 0; i < binary.length; i++) bytes[i] = binary.charCodeAt(i)
    return bytes
  }

  function encodeBody(body) {
    if (body === null || body === undefined) return { body: null, bodyEncoding: null }
    if (typeof body === 'string') return { body: body, bodyEncoding: 'utf8' }
    if (typeof URLSearchParams !== 'undefined' && body instanceof URLSearchParams) {
      return { body: body.toString(), bodyEncoding: 'utf8' }
    }
    if (typeof ArrayBuffer !== 'undefined' && body instanceof ArrayBuffer) {
      return { body: bytesToBase64(new Uint8Array(body)), bodyEncoding: 'base64' }
    }
    if (typeof ArrayBuffer !== 'undefined' && ArrayBuffer.isView(body)) {
      return {
        body: bytesToBase64(new Uint8Array(body.buffer, body.byteOffset, body.byteLength)),
        bodyEncoding: 'base64',
      }
    }
    return { body: String(body), bodyEncoding: 'utf8' }
  }

  function decodeResponse(response, responseType) {
    var bytes = base64ToBytes(response.bodyBase64 || '')
    if (responseType === 'bytes') return bytes.buffer
    var text = new TextDecoder('utf-8').decode(bytes)
    if (responseType === 'json') {
      try {
        return JSON.parse(text)
      } catch (error) {
        throw rpcError('E_DECODE', '响应不是合法 JSON')
      }
    }
    return text
  }

  var net = {
    request: function (request) {
      var req = request || {}
      var responseType = req.responseType || 'text'
      return Promise.resolve()
        .then(function () {
          var encoded = encodeBody(req.body)
          return rpc('net.request', {
            request: {
              url: buildUrl(req.url, req.query),
              method: req.method || 'GET',
              headers: req.headers || {},
              body: encoded.body,
              bodyEncoding: encoded.bodyEncoding,
              timeoutMs: req.timeoutMs || 15000,
              responseType: responseType,
            },
          })
        })
        .then(function (response) {
          return {
            status: response.status,
            statusText: response.statusText,
            headers: response.headers || {},
            data: decodeResponse(response, responseType),
            url: response.url,
          }
        })
    },
    json: function (url, init) {
      var options = Object.assign({}, init || {}, { url: url, responseType: 'json' })
      return net.request(options).then(function (response) {
        if (response.status < 200 || response.status >= 300) {
          throw rpcError('E_HTTP', 'HTTP ' + response.status, { status: response.status })
        }
        return response.data
      })
    },
    text: function (url, init) {
      var options = Object.assign({}, init || {}, { url: url, responseType: 'text' })
      return net.request(options).then(function (response) {
        if (response.status < 200 || response.status >= 300) {
          throw rpcError('E_HTTP', 'HTTP ' + response.status, { status: response.status })
        }
        return response.data
      })
    },
  }

  /* ---------------- 媒体 / 播放器 ---------------- */

  function normalizeMediaSource(source) {
    if (typeof source === 'string') return { url: source }
    var value = source || {}
    return {
      url: String(value.url || ''),
      headers: value.headers || undefined,
      referer: value.referer || undefined,
      userAgent: value.userAgent || undefined,
    }
  }

  var media = {
    image: function (source) {
      return rpc('media.image', { source: normalizeMediaSource(source) })
    },
    stream: function (source) {
      if (!supports('media.stream')) {
        return Promise.reject(rpcError('E_NOT_SUPPORTED', '当前宿主不支持 media.stream'))
      }
      return rpc('media.stream', { source: normalizeMediaSource(source) })
    },
  }

  function createPlayerHandle(handleId, initialState, tracker) {
    var listeners = { state: new Set(), progress: new Set(), ended: new Set(), error: new Set() }
    var handle = {
      id: handleId,
      state: initialState || 'opening',
      play: function () {
        return rpc('player.handle', { handleId: handleId, action: 'play' })
      },
      pause: function () {
        return rpc('player.handle', { handleId: handleId, action: 'pause' })
      },
      toggle: function () {
        return rpc('player.handle', { handleId: handleId, action: 'toggle' })
      },
      seek: function (seconds) {
        return rpc('player.handle', { handleId: handleId, action: 'seek', value: Number(seconds) || 0 })
      },
      setVolume: function (volume) {
        return rpc('player.handle', { handleId: handleId, action: 'setVolume', value: Number(volume) || 0 })
      },
      setMuted: function (muted) {
        return rpc('player.handle', { handleId: handleId, action: 'setMuted', value: Boolean(muted) })
      },
      stop: function () {
        return rpc('player.handle', { handleId: handleId, action: 'stop' }).then(function (value) {
          if (tracker) tracker.stop()
          return value
        })
      },
      on: function (event, listener) {
        if (!listeners[event]) throw rpcError('E_INVALID_ARGUMENT', '未知事件: ' + event)
        if (typeof listener !== 'function') throw rpcError('E_INVALID_ARGUMENT', 'listener 必须是函数')
        listeners[event].add(listener)
        // 播放器事件可能早于 handle 返回、或早于监听器注册到达；注册时补发一次。
        var record = playerHandles.get(handleId)
        if (record && record.pending.length) {
          var rest = []
          record.pending.forEach(function (item) {
            if (item.event === event) applyPlayerEvent(record, item)
            else rest.push(item)
          })
          record.pending = rest
        }
        return function () {
          listeners[event].delete(listener)
        }
      },
    }
    playerHandles.set(handleId, {
      handle: handle,
      listeners: listeners,
      tracker: tracker || null,
      pending: pendingPlayerEvents.get(handleId) || [],
    })
    pendingPlayerEvents.delete(handleId)
    return handle
  }

  function handlePlayerEvent(payload) {
    var record = playerHandles.get(payload.handleId)
    if (!record) {
      var queue = pendingPlayerEvents.get(payload.handleId) || []
      if (queue.length < 200) queue.push(payload)
      pendingPlayerEvents.set(payload.handleId, queue)
      return
    }
    applyPlayerEvent(record, payload)
  }

  function applyPlayerEvent(record, payload) {
    var eventName = payload.event
    var data = payload.data
    if (eventName === 'state') {
      record.handle.state = data
      dispatchListeners(record.listeners.state, data)
      // 新建句柄时宿主可能先补发一次旧的 idle 状态；不能因此停掉 rect 追踪，
      // 否则之后的播放/滚动降级（player.scroll）都不会再触发。
      if (data === 'ended' || data === 'error') {
        if (record.tracker) record.tracker.stop()
      }
    } else if (eventName === 'progress') {
      dispatchListeners(record.listeners.progress, data)
    } else if (eventName === 'ended') {
      record.handle.state = 'ended'
      if (record.tracker) record.tracker.stop()
      dispatchListeners(record.listeners.ended)
    } else if (eventName === 'error') {
      record.handle.state = 'error'
      if (record.tracker) record.tracker.stop()
      dispatchListeners(record.listeners.error, rpcError(data && data.code, data && data.message, data && data.details))
    }
  }

  function dispatchListeners(set, payload) {
    set.forEach(function (listener) {
      try {
        listener(payload)
      } catch (error) {
        report('error', ['player listener error: ' + error])
      }
    })
  }

  function measureElement(element) {
    var rect = element.getBoundingClientRect()
    return {
      x: rect.left,
      y: rect.top,
      width: rect.width,
      height: rect.height,
    }
  }

  function createRectTracker(element, handleId, initial) {
    var active = true
    var last = initial
    function same(a, b) {
      return (
        Math.abs(a.x - b.x) <= 0.5 &&
        Math.abs(a.y - b.y) <= 0.5 &&
        Math.abs(a.width - b.width) <= 0.5 &&
        Math.abs(a.height - b.height) <= 0.5
      )
    }
    function tick() {
      if (!active) return
      var rect = measureElement(element)
      if (!last || !same(last, rect)) {
        last = rect
        // 使用 fire 语义：尺寸变化不是必须成功的操作，宿主切换播放器时旧句柄会被忽略。
        rpc('player.rect', { handleId: handleId, rect: rect }).catch(function () {})
      }
      window.requestAnimationFrame(tick)
    }
    window.requestAnimationFrame(tick)
    return {
      stop: function () {
        active = false
      },
      isActive: function () {
        return active
      },
    }
  }

  var player = {
    play: function (source, options) {
      var value = source || {}
      if (!value.url) return Promise.reject(rpcError('E_INVALID_ARGUMENT', '缺少 source.url'))
      var resolvedUrl = String(value.url)
      try {
        resolvedUrl = new URL(resolvedUrl, document.baseURI).href
      } catch (error) {
        /* 无法解析时交给宿主校验并报错 */
      }
      var element = options && options.element
      if (element !== undefined && element !== null && (typeof element !== 'object' || element.nodeType !== 1)) {
        return Promise.reject(rpcError('E_INVALID_ARGUMENT', 'player.play 的 options.element 必须是 DOM 元素'))
      }
      var payloadOptions = {}
      var rect = null
      if (options && typeof options === 'object') {
        Object.keys(options).forEach(function (key) {
          if (key !== 'element') payloadOptions[key] = options[key]
        })
      }
      if (element) {
        rect = measureElement(element)
        payloadOptions.embedded = true
        payloadOptions.rect = rect
      }
      return rpc('player.play', {
        source: {
          url: resolvedUrl,
          headers: value.headers || undefined,
          referer: value.referer || undefined,
          userAgent: value.userAgent || undefined,
          title: value.title || undefined,
          startSec: value.startSec === undefined ? 0 : Number(value.startSec) || 0,
          subtitles: Array.isArray(value.subtitles) ? value.subtitles : [],
        },
        options: payloadOptions,
      }).then(function (result) {
        var tracker = element ? createRectTracker(element, result.handleId, rect) : null
        return createPlayerHandle(result.handleId, result.state || 'opening', tracker)
      })
    },
    mount: function (element, source, options) {
      if (!supports('player.surface')) {
        return Promise.reject(rpcError('E_NOT_SUPPORTED', '当前宿主不支持 player.surface'))
      }
      return rpc('player.mount', { source: source, options: options || {} })
    },
  }

  var download = {
    create: function (request) {
      return rpc('download.create', { request: request || {} })
    },
    list: function () {
      return rpc('download.list', {})
    },
    get: function (id) {
      return rpc('download.get', { id: String(id) })
    },
    pause: function (id) {
      return rpc('download.control', { id: String(id), action: 'pause' }).then(function () {})
    },
    resume: function (id) {
      return rpc('download.control', { id: String(id), action: 'resume' }).then(function () {})
    },
    cancel: function (id) {
      return rpc('download.control', { id: String(id), action: 'cancel' }).then(function () {})
    },
    retry: function (id) {
      return rpc('download.control', { id: String(id), action: 'retry' }).then(function () {})
    },
    onChange: function (listener) {
      if (typeof listener !== 'function') throw rpcError('E_INVALID_ARGUMENT', 'listener 必须是函数')
      downloadListeners.add(listener)
      return function () {
        downloadListeners.delete(listener)
      }
    },
  }

  var filters = {
    list: function () {
      return rpc('filters.list', {})
    },
    apply: function (packIds) {
      return rpc('filters.apply', { packIds: Array.isArray(packIds) ? packIds : [] })
    },
    clear: function () {
      return rpc('filters.clear', {})
    },
  }

  var storage = {
    get: function (key) {
      return rpc('storage.get', { key: String(key) }).then(function (result) {
        return result && result.found ? result.value : undefined
      })
    },
    set: function (key, value) {
      if (value === undefined) return Promise.reject(rpcError('E_INVALID_ARGUMENT', 'storage.set 不支持 undefined'))
      return rpc('storage.set', { key: String(key), value: value }).then(function () {})
    },
    remove: function (key) {
      return rpc('storage.remove', { key: String(key) }).then(function () {})
    },
    clear: function () {
      return rpc('storage.clear', {}).then(function () {})
    },
    keys: function () {
      return rpc('storage.keys', {})
    },
  }

  var auth = {
    openLogin: function (options) {
      if (!supports('auth.login')) {
        return Promise.reject(rpcError('E_NOT_SUPPORTED', '当前宿主不支持 auth.login'))
      }
      return rpc('auth.openLogin', { options: options || {} }).then(function () {})
    },
  }

  var ui = {
    toast: function (message, options) {
      fire('ui.toast', { message: String(message), options: options || {} })
    },
    confirm: function (options) {
      return rpc('ui.confirm', { options: options || {} }).then(Boolean)
    },
    copyText: function (text) {
      return rpc('ui.copyText', { text: String(text) }).then(function () {})
    },
    openUrl: function (url) {
      return rpc('ui.openUrl', { url: String(url) }).then(function () {})
    },
  }

  var log = {
    debug: function () {
      report('debug', Array.prototype.slice.call(arguments))
    },
    info: function () {
      report('info', Array.prototype.slice.call(arguments))
    },
    warn: function () {
      report('warn', Array.prototype.slice.call(arguments))
    },
    error: function () {
      report('error', Array.prototype.slice.call(arguments))
    },
  }

  var theme = {
    get mode() {
      return themeMode
    },
    get tokens() {
      var copy = {}
      Object.keys(themeTokens).forEach(function (key) {
        copy[key] = themeTokens[key]
      })
      return Object.freeze(copy)
    },
    onChange: function (listener) {
      if (typeof listener !== 'function') throw rpcError('E_INVALID_ARGUMENT', 'listener 必须是函数')
      themeListeners.add(listener)
      return function () {
        themeListeners.delete(listener)
      }
    },
  }

  var app = Object.freeze({
    id: boot.pluginId || '',
    name: boot.name || '',
    version: boot.version || '',
    sdkVersion: boot.sdkVersion || '1.0.0',
    hostVersion: boot.hostVersion || '',
    isDev: Boolean(boot.isDev),
  })

  function supports(capability) {
    return CAPABILITIES.indexOf(capability) >= 0
  }

  Object.defineProperty(window, 'vbox', {
    value: Object.freeze({
      app: app,
      theme: theme,
      ui: ui,
      log: log,
      net: net,
      media: media,
      player: player,
      download: download,
      filters: filters,
      storage: storage,
      auth: auth,
      supports: supports,
    }),
    writable: false,
    configurable: false,
    enumerable: true,
  })

  function hasActiveEmbeddedPlayer() {
    var found = false
    playerHandles.forEach(function (record) {
      if (record.tracker && record.tracker.isActive()) found = true
    })
    return found
  }

  // 滚动降级：滚动开始时让宿主抓一帧静态图盖住视频区并隐藏原生窗口，
  // 停止滚动一小段时间后再恢复原生 mpv 画面（位置由 rect 追踪器持续校正）。
  var scrollEndTimer = null
  function onDocumentScroll() {
    if (!hasActiveEmbeddedPlayer()) return
    if (scrollEndTimer === null) {
      fire('player.scroll', { phase: 'start' })
    } else {
      window.clearTimeout(scrollEndTimer)
      scrollEndTimer = null
    }
    scrollEndTimer = window.setTimeout(function () {
      scrollEndTimer = null
      fire('player.scroll', { phase: 'end' })
    }, 160)
  }
  window.addEventListener('scroll', onDocumentScroll, true)

  postToHost({ source: 'vbox-plugin', type: 'ready' })
})()
