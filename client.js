/**
 * Client half of dsh-txt-reader.
 *
 * One frame-wide overlay (`shell.overlay`) renders the reader panel and one
 * `sidebar.footer.action` entry opens it. The panel reads a TXT file the user
 * picks or drops, keeps the text in IndexedDB, and remembers settings and the
 * reading position in local storage.
 *
 * The visible title defaults to a neutral "Document preview" over a solid
 * background so the panel reads as an ordinary read-only preview; the neutral
 * title can be turned off, opacity is adjustable, and Ctrl+Shift+H hides the
 * panel instantly.
 *
 * The factory is side-effect free: every listener, timer and store lives in
 * `apply` and is disposed with the plugin.
 */
window.__ModuleLoader__.load({
  id: 'dsh-txt-reader',
  factory(require) {
    const React = require('react')
    const h = React.createElement
    const { useRef, useState, useEffect, useLayoutEffect, useMemo, useSyncExternalStore, useCallback } = React

    const NS = 'txt-reader'
    const MAX_BYTES = 20 * 1024 * 1024
    const BATCH = 200
    const SETTINGS_KEY = 'dsh-txt-reader:settings'
    const POS_PREFIX = 'dsh-txt-reader:pos:'
    const DB_NAME = 'dsh-txt-reader'
    const DB_STORE = 'books'
    const DEFAULTS = { heightVh: 46, widthPct: 78, fontPx: 17, lineHeight: 1.85, opacity: 100, speed: 20, disguise: true }
    /** Left edge of the panel: clears the sidebar so the nav stays clickable. */
    const SIDE_LEFT = 288
    /** Where the bar parks the panel after a reset; null means "derive from the sidebar". */
    const DEFAULT_POS = { left: null, top: 0 }

    const zh = {
      openReader: '文档预览',
      panelTitle: '文档预览',
      readonly: '只读',
      open: '打开 TXT',
      docs: '文档',
      empty: '把 TXT 文件拖到这里，或点“打开 TXT”',
      dropHere: '松手导入',
      play: '继续滚动',
      pause: '暂停滚动',
      speed: '速度',
      font: '字号',
      opacity: '不透明度',
      height: '高度',
      width: '宽度',
      disguise: '标题伪装',
      remove: '移除本文档',
      resetSize: '恢复默认尺寸',
      dragHint: '拖动顶栏可移动面板',
      barHide: '收起顶栏（正文顶到最上边）',
      barShow: '展开顶栏',
      close: '关闭',
      more: '调节',
      percent: '{value}%',
      noDocs: '还没有文档',
      errTooLarge: '“{name}”超过 20 MB，未导入。',
      errNotText: '“{name}”不是文本文件，未导入。',
      errRead: '“{name}”读取失败。',
      errEmpty: '“{name}”没有可显示的正文。',
      memOnly: '浏览器存储不可用：本次导入的内容刷新后不会保留。',
      tipKeys: 'Ctrl+Shift+L 开关 · Ctrl+Shift+H 立即隐藏 · 空格 播放/暂停',
    }

    const en = {
      openReader: 'Document preview',
      panelTitle: 'Document preview',
      readonly: 'Read only',
      open: 'Open TXT',
      docs: 'Document',
      empty: 'Drop a TXT file here, or choose Open TXT',
      dropHere: 'Drop to import',
      play: 'Resume scrolling',
      pause: 'Pause scrolling',
      speed: 'Speed',
      font: 'Text size',
      opacity: 'Opacity',
      height: 'Height',
      width: 'Width',
      disguise: 'Neutral title',
      remove: 'Remove this document',
      resetSize: 'Reset size',
      dragHint: 'Drag the bar to move',
      barHide: 'Collapse the bar',
      barShow: 'Show the bar',
      close: 'Close',
      more: 'Adjust',
      percent: '{value}%',
      noDocs: 'No document yet',
      errTooLarge: '“{name}” is larger than 20 MB and was not imported.',
      errNotText: '“{name}” is not a text file.',
      errRead: 'Could not read “{name}”.',
      errEmpty: '“{name}” has no readable text.',
      memOnly: 'Browser storage is unavailable: imported text will not survive a refresh.',
      tipKeys: 'Ctrl+Shift+L toggles · Ctrl+Shift+H hides instantly · Space plays or pauses',
    }

    /* ── small helpers ─────────────────────────────────────────────────── */

    function clamp(value, min, max) {
      const n = Number(value)
      if (!Number.isFinite(n)) return min
      return Math.min(max, Math.max(min, n))
    }

    function readJson(key, fallback) {
      try {
        const raw = window.localStorage.getItem(key)
        if (!raw) return fallback
        const parsed = JSON.parse(raw)
        return parsed === null || parsed === undefined ? fallback : parsed
      } catch {
        return fallback
      }
    }

    function writeJson(key, value) {
      try {
        window.localStorage.setItem(key, JSON.stringify(value))
        return true
      } catch {
        return false
      }
    }

    function sanitizeSettings(raw) {
      const input = raw && typeof raw === 'object' ? raw : {}
      const pos = input.pos && typeof input.pos === 'object' ? input.pos : {}
      return {
        // Size and opacity are free-form: 0% opacity and any panel size up to the whole viewport.
        // The floor stays above zero so a collapsed panel can still be grabbed and resized back.
        heightVh: clamp(input.heightVh === undefined ? DEFAULTS.heightVh : input.heightVh, 1, 100),
        widthPct: clamp(input.widthPct === undefined ? DEFAULTS.widthPct : input.widthPct, 1, 100),
        fontPx: clamp(input.fontPx === undefined ? DEFAULTS.fontPx : input.fontPx, 12, 40),
        lineHeight: clamp(input.lineHeight === undefined ? DEFAULTS.lineHeight : input.lineHeight, 1.2, 2.6),
        opacity: clamp(input.opacity === undefined ? DEFAULTS.opacity : input.opacity, 0, 100),
        speed: clamp(input.speed === undefined ? DEFAULTS.speed : input.speed, 2, 300),
        disguise: input.disguise === undefined ? DEFAULTS.disguise : input.disguise !== false,
        activeId: typeof input.activeId === 'string' ? input.activeId : null,
        // null keeps the panel on its sidebar-derived left edge; numbers are viewport pixels.
        pos: {
          left: Number.isFinite(Number(pos.left)) && pos.left !== null ? Number(pos.left) : null,
          top: clamp(pos.top === undefined || pos.top === null ? DEFAULT_POS.top : pos.top, -2000, 4000),
        },
        // Collapsed bar floats over the text instead of taking a row, so the body starts at the top.
        barCollapsed: input.barCollapsed === true,
      }
    }

    function stripExtension(name) {
      const base = String(name || '').replace(/\.[^.]+$/, '')
      return base.trim() || String(name || 'document')
    }

    function decodeBytes(buffer) {
      const bytes = new Uint8Array(buffer)
      const lossy = () => new TextDecoder('utf-8').decode(bytes)
      if (bytes.length >= 3 && bytes[0] === 0xef && bytes[1] === 0xbb && bytes[2] === 0xbf) {
        return { text: new TextDecoder('utf-8').decode(bytes.subarray(3)), encoding: 'utf-8' }
      }
      if (bytes.length >= 2 && bytes[0] === 0xff && bytes[1] === 0xfe) {
        try {
          return { text: new TextDecoder('utf-16le').decode(bytes.subarray(2)), encoding: 'utf-16le' }
        } catch {
          /* fall through */
        }
      }
      if (bytes.length >= 2 && bytes[0] === 0xfe && bytes[1] === 0xff) {
        try {
          return { text: new TextDecoder('utf-16be').decode(bytes.subarray(2)), encoding: 'utf-16be' }
        } catch {
          /* fall through */
        }
      }
      try {
        return { text: new TextDecoder('utf-8', { fatal: true }).decode(bytes), encoding: 'utf-8' }
      } catch {
        /* not UTF-8 */
      }
      try {
        return { text: new TextDecoder('gbk', { fatal: true }).decode(bytes), encoding: 'gbk' }
      } catch {
        /* not GBK */
      }
      return { text: lossy(), encoding: 'utf-8' }
    }

    function splitParagraphs(text) {
      if (!text) return []
      const out = []
      for (const line of String(text).replace(/\r\n?/g, '\n').split('\n')) {
        const trimmed = line.trim()
        if (trimmed) out.push(trimmed)
      }
      return out
    }

    function formatChars(count) {
      if (count >= 10000) return (count / 10000).toFixed(1) + '万'
      return String(count)
    }

    /* ── IndexedDB cache ───────────────────────────────────────────────── */

    function openDatabase() {
      return new Promise((resolve, reject) => {
        let request
        try {
          request = window.indexedDB.open(DB_NAME, 1)
        } catch (error) {
          reject(error)
          return
        }
        request.onupgradeneeded = () => {
          const db = request.result
          if (!db.objectStoreNames.contains(DB_STORE)) db.createObjectStore(DB_STORE, { keyPath: 'id' })
        }
        request.onsuccess = () => resolve(request.result)
        request.onerror = () => reject(request.error)
        request.onblocked = () => reject(new Error('indexeddb-blocked'))
      })
    }

    function dbAll(db) {
      return new Promise((resolve, reject) => {
        const tx = db.transaction(DB_STORE, 'readonly')
        const request = tx.objectStore(DB_STORE).getAll()
        request.onsuccess = () => resolve(Array.isArray(request.result) ? request.result : [])
        request.onerror = () => reject(request.error)
      })
    }

    function dbPut(db, record) {
      return new Promise((resolve, reject) => {
        const tx = db.transaction(DB_STORE, 'readwrite')
        tx.objectStore(DB_STORE).put(record)
        tx.oncomplete = () => resolve(true)
        tx.onerror = () => reject(tx.error)
        tx.onabort = () => reject(tx.error)
      })
    }

    function dbDelete(db, id) {
      return new Promise((resolve, reject) => {
        const tx = db.transaction(DB_STORE, 'readwrite')
        tx.objectStore(DB_STORE).delete(id)
        tx.oncomplete = () => resolve(true)
        tx.onerror = () => reject(tx.error)
        tx.onabort = () => reject(tx.error)
      })
    }

    /* ── store shared by the two slot entries ─────────────────────────── */

    function createStore(t) {
      const settings = sanitizeSettings(readJson(SETTINGS_KEY, {}))
      const texts = new Map()
      const positions = new Map()
      let db = null
      let state = {
        open: false,
        playing: false,
        settings,
        docs: [],
        activeId: settings.activeId,
        activeText: '',
        error: '',
        notice: '',
        dropActive: false,
      }
      const listeners = new Set()

      function emit() {
        for (const listener of Array.from(listeners)) {
          try {
            listener()
          } catch (error) {
            console.error('[dsh-txt-reader] listener failed:', error)
          }
        }
      }

      function set(patch) {
        state = Object.assign({}, state, patch)
        emit()
      }

      function saveSettings(patch) {
        const next = Object.assign({}, state.settings, patch)
        state = Object.assign({}, state, { settings: next })
        writeJson(SETTINGS_KEY, next)
        return next
      }

      function positionOf(id) {
        if (!id) return null
        if (positions.has(id)) return positions.get(id)
        const saved = readJson(POS_PREFIX + id, null)
        if (saved && typeof saved === 'object') positions.set(id, saved)
        return saved
      }

      function savePosition(id, value) {
        if (!id) return
        positions.set(id, value)
        writeJson(POS_PREFIX + id, value)
      }

      async function addFile(file) {
        if (!file) return
        const name = file.name || 'document.txt'
        if (file.size > MAX_BYTES) {
          set({ error: t('errTooLarge', { name }) })
          return
        }
        const looksText = /\.txt$/i.test(name) || /^text\//i.test(file.type || '')
        if (!looksText) {
          set({ error: t('errNotText', { name }) })
          return
        }
        let decoded
        try {
          decoded = decodeBytes(await file.arrayBuffer())
        } catch {
          set({ error: t('errRead', { name }) })
          return
        }
        const paragraphs = splitParagraphs(decoded.text)
        if (paragraphs.length === 0) {
          set({ error: t('errEmpty', { name }) })
          return
        }
        const id = 'doc-' + Date.now().toString(36) + '-' + Math.random().toString(36).slice(2, 7)
        const record = {
          id,
          title: stripExtension(name),
          fileName: name,
          chars: decoded.text.length,
          encoding: decoded.encoding,
          createdAt: Date.now(),
          text: decoded.text,
        }
        texts.set(id, record.text)
        const meta = {
          id,
          title: record.title,
          fileName: record.fileName,
          chars: record.chars,
          encoding: record.encoding,
          createdAt: record.createdAt,
        }
        const nextSettings = saveSettings({ activeId: id })
        set({ docs: [meta].concat(state.docs), error: '', activeId: id, activeText: record.text, settings: nextSettings })
        if (db) {
          try {
            await dbPut(db, record)
          } catch {
            set({ notice: t('memOnly') })
          }
        }
      }

      async function removeDoc(id) {
        if (!id) return
        texts.delete(id)
        positions.delete(id)
        try {
          window.localStorage.removeItem(POS_PREFIX + id)
        } catch {
          /* ignore */
        }
        const docs = state.docs.filter((doc) => doc.id !== id)
        const nextId = state.activeId === id ? (docs[0] ? docs[0].id : null) : state.activeId
        const nextSettings = saveSettings({ activeId: nextId })
        set({ docs, activeId: nextId, activeText: nextId ? texts.get(nextId) || '' : '', settings: nextSettings })
        if (db) {
          try {
            await dbDelete(db, id)
          } catch {
            /* ignore */
          }
        }
      }

      const store = {
        subscribe(listener) {
          listeners.add(listener)
          return () => {
            listeners.delete(listener)
          }
        },
        getSnapshot() {
          return state
        },
        open() {
          if (!state.open) set({ open: true, error: '' })
        },
        close() {
          set({ open: false, playing: false })
        },
        toggle() {
          if (state.open) set({ open: false, playing: false })
          else set({ open: true, error: '' })
        },
        hide() {
          if (state.open || state.playing) set({ open: false, playing: false })
        },
        togglePlay() {
          if (!state.activeId) return
          set({ playing: !state.playing })
        },
        pause() {
          if (state.playing) set({ playing: false })
        },
        setSetting(patch) {
          const next = saveSettings(patch)
          set({ settings: next })
        },
        resetSize() {
          const next = saveSettings({
            heightVh: DEFAULTS.heightVh,
            widthPct: DEFAULTS.widthPct,
            pos: { left: null, top: DEFAULT_POS.top },
          })
          set({ settings: next })
        },
        moveTo(left, top) {
          const next = saveSettings({ pos: { left, top } })
          set({ settings: next })
        },
        setBarCollapsed(collapsed) {
          const next = saveSettings({ barCollapsed: collapsed === true })
          set({ settings: next })
        },
        setError(message) {
          set({ error: message || '' })
        },
        setDropActive(active) {
          if (state.dropActive !== active) set({ dropActive: active })
        },
        addFile,
        removeDoc,
        selectDoc(id) {
          if (!id || id === state.activeId || !texts.has(id)) return
          const nextSettings = saveSettings({ activeId: id })
          set({ activeId: id, activeText: texts.get(id) || '', error: '', settings: nextSettings })
        },
        positionOf,
        savePosition,
        async hydrate() {
          try {
            db = await openDatabase()
          } catch {
            db = null
            set({ notice: t('memOnly') })
            return
          }
          let records = []
          try {
            records = await dbAll(db)
          } catch {
            records = []
          }
          records.sort((a, b) => (b.createdAt || 0) - (a.createdAt || 0))
          for (const record of records) {
            if (!record || typeof record.id !== 'string') continue
            texts.set(record.id, typeof record.text === 'string' ? record.text : '')
          }
          const docs = records.map((record) => ({
            id: record.id,
            title: record.title || stripExtension(record.fileName || 'document'),
            fileName: record.fileName || '',
            chars: typeof record.chars === 'number' ? record.chars : String(record.text || '').length,
            encoding: record.encoding || 'utf-8',
            createdAt: record.createdAt || 0,
          }))
          const wanted = state.activeId && texts.has(state.activeId) ? state.activeId : docs[0] ? docs[0].id : null
          set({ docs, activeId: wanted, activeText: wanted ? texts.get(wanted) || '' : '' })
        },
      }
      return store
    }

    /* ── icons ─────────────────────────────────────────────────────────── */

    function iconDocument(size) {
      return h(
        'svg',
        { width: size, height: size, viewBox: '0 0 36 36', 'aria-hidden': 'true', focusable: 'false' },
        h('path', {
          d: 'M9 6.5h11.2L27 13.3V29.5H9z',
          fill: 'none',
          stroke: 'currentColor',
          strokeWidth: 2,
          strokeLinejoin: 'round',
        }),
        h('path', { d: 'M20 6.5v7h7', fill: 'none', stroke: 'currentColor', strokeWidth: 2, strokeLinejoin: 'round' }),
        h('path', {
          d: 'M13 18h9M13 22h9M13 26h5',
          fill: 'none',
          stroke: 'currentColor',
          strokeWidth: 1.8,
          strokeLinecap: 'round',
        }),
      )
    }

    function iconPlay(size) {
      return h(
        'svg',
        { width: size, height: size, viewBox: '0 0 16 16', 'aria-hidden': 'true', focusable: 'false' },
        h('path', { d: 'M5 3.5v9l7-4.5z', fill: 'currentColor' }),
      )
    }

    function iconPause(size) {
      return h(
        'svg',
        { width: size, height: size, viewBox: '0 0 16 16', 'aria-hidden': 'true', focusable: 'false' },
        h('rect', { x: 4.5, y: 3.5, width: 2.4, height: 9, rx: 0.6, fill: 'currentColor' }),
        h('rect', { x: 9.1, y: 3.5, width: 2.4, height: 9, rx: 0.6, fill: 'currentColor' }),
      )
    }

    function iconEye(size, off) {
      return h(
        'svg',
        { width: size, height: size, viewBox: '0 0 16 16', 'aria-hidden': 'true', focusable: 'false' },
        h('path', {
          d: 'M1.5 8s2.4-4 6.5-4 6.5 4 6.5 4-2.4 4-6.5 4S1.5 8 1.5 8z',
          fill: 'none',
          stroke: 'currentColor',
          strokeWidth: 1.4,
          strokeLinejoin: 'round',
        }),
        h('circle', { cx: 8, cy: 8, r: 1.9, fill: 'none', stroke: 'currentColor', strokeWidth: 1.4 }),
        off ? h('path', { d: 'M2.5 13.5l11-11', stroke: 'currentColor', strokeWidth: 1.4, strokeLinecap: 'round' }) : null,
      )
    }

    function iconTrash(size) {
      return h(
        'svg',
        { width: size, height: size, viewBox: '0 0 16 16', 'aria-hidden': 'true', focusable: 'false' },
        h('path', {
          d: 'M3 4.5h10M6.5 4.5V3h3v1.5M4.5 4.5l.6 8.5h5.8l.6-8.5',
          fill: 'none',
          stroke: 'currentColor',
          strokeWidth: 1.4,
          strokeLinecap: 'round',
          strokeLinejoin: 'round',
        }),
      )
    }

    function iconClose(size) {
      return h(
        'svg',
        { width: size, height: size, viewBox: '0 0 16 16', 'aria-hidden': 'true', focusable: 'false' },
        h('path', {
          d: 'M4 4l8 8M12 4l-8 8',
          fill: 'none',
          stroke: 'currentColor',
          strokeWidth: 1.6,
          strokeLinecap: 'round',
        }),
      )
    }

    function iconReset(size) {
      return h(
        'svg',
        { width: size, height: size, viewBox: '0 0 16 16', 'aria-hidden': 'true', focusable: 'false' },
        h('path', {
          d: 'M3 8a5 5 0 1 0 1.6-3.7',
          fill: 'none',
          stroke: 'currentColor',
          strokeWidth: 1.6,
          strokeLinecap: 'round',
        }),
        h('path', {
          d: 'M3 2.6V5.2h2.6',
          fill: 'none',
          stroke: 'currentColor',
          strokeWidth: 1.6,
          strokeLinecap: 'round',
          strokeLinejoin: 'round',
        }),
      )
    }

    function iconCollapse(size, up) {
      return h(
        'svg',
        {
          width: size,
          height: size,
          viewBox: '0 0 16 16',
          'aria-hidden': 'true',
          focusable: 'false',
          style: { transform: up ? 'rotate(180deg)' : 'none' },
        },
        h('path', {
          d: 'M4 10l4-4 4 4',
          fill: 'none',
          stroke: 'currentColor',
          strokeWidth: 1.6,
          strokeLinecap: 'round',
          strokeLinejoin: 'round',
        }),
      )
    }

    function iconSliders(size) {
      return h(
        'svg',
        { width: size, height: size, viewBox: '0 0 16 16', 'aria-hidden': 'true', focusable: 'false' },
        h('path', { d: 'M2.5 5h11M2.5 11h11', stroke: 'currentColor', strokeWidth: 1.5, strokeLinecap: 'round' }),
        h('circle', { cx: 6, cy: 5, r: 1.9, fill: 'var(--dsw-alias-bg-layer-1)', stroke: 'currentColor', strokeWidth: 1.5 }),
        h('circle', { cx: 10.5, cy: 11, r: 1.9, fill: 'var(--dsw-alias-bg-layer-1)', stroke: 'currentColor', strokeWidth: 1.5 }),
      )
    }

    /* ── styles ────────────────────────────────────────────────────────── */

    const CSS = [
      // Width is free down to a small floor: below it the bar controls would sit outside the panel
      // and the panel could no longer be resized or closed with the mouse.
      '.dstr-panel{position:fixed;top:0;left:' + SIDE_LEFT + 'px;box-sizing:border-box;display:flex;flex-direction:column;',
      'min-width:220px;',
      // Same reasoning for height: keep the bar (and its close button) inside the panel at any size.
      'min-height:44px;',
      'z-index:1000;pointer-events:auto;color:var(--dsw-alias-label-primary);font-size:13px;line-height:1.5;overflow:hidden;',
      'border:1px solid var(--dsw-alias-border-l1);border-top:none;border-radius:0 0 10px 10px;',
      'box-shadow:0 10px 28px color-mix(in srgb, var(--dsw-alias-label-primary) 14%, transparent);',
      // The desktop shell paints a `-webkit-app-region: drag` band across the window top
      // (`[data-windows-titlebar] .mP3x-q_frame::before`). Any panel sitting above it keeps dragging
      // the window instead of receiving clicks, so the panel and its controls must opt out.
      '-webkit-app-region:no-drag;app-region:no-drag}',
      '.dstr-panel button,.dstr-panel input,.dstr-panel select,.dstr-panel .dstr-body,.dstr-panel .dstr-progress,',
      '.dstr-panel .dstr-grip{-webkit-app-region:no-drag;app-region:no-drag}',
      '@media (max-width:820px){.dstr-panel{left:12px}}',
      // Any width is allowed, but the bar must stay usable at extreme sizes. The panel is a size
      // container, so the bar sheds decoration as it narrows and the buttons never leave the panel.
      '.dstr-panel{container-type:inline-size}',
      '.dstr-bar{display:flex;align-items:center;gap:8px;flex:none;padding:6px 10px;min-width:0;',
      'cursor:grab;touch-action:none;',
      'border-bottom:1px solid var(--dsw-alias-border-l1)}',
      '.dstr-bar:active{cursor:grabbing}',
      '.dstr-bar button,.dstr-bar input,.dstr-bar select{cursor:pointer}',
      // Collapsed: the bar leaves the flow entirely so the body starts at the very top. A small
      // floating pill stays in the corner, otherwise the bar could never be brought back.
      '.dstr-panel.is-bar-hidden .dstr-bar{display:none}',
      '.dstr-panel.is-bar-hidden .dstr-sub{display:none}',
      '.dstr-panel.is-bar-hidden .dstr-body{padding-top:10px}',
      '.dstr-reveal{position:absolute;top:4px;right:6px;z-index:4;display:inline-flex;align-items:center;',
      'justify-content:center;width:22px;height:22px;padding:0;border-radius:6px;cursor:pointer;',
      'border:1px solid var(--dsw-alias-border-l1);color:var(--dsw-alias-label-secondary);',
      'background:color-mix(in srgb, var(--dsw-alias-bg-layer-1) 80%, transparent);opacity:.4;',
      'transition:opacity .12s;-webkit-app-region:no-drag;app-region:no-drag}',
      '.dstr-reveal:hover,.dstr-reveal:focus-visible{opacity:1;color:var(--dsw-alias-label-primary)}',
      // With the bar gone there is nothing to grab, so a slim strip above the text takes over.
      // It hugs the top edge and stays out of the text: the body already starts below it.
      '.dstr-handle{position:absolute;left:0;right:0;top:0;height:6px;z-index:3;cursor:grab;',
      'touch-action:none;-webkit-app-region:no-drag;app-region:no-drag}',
      '.dstr-handle:active{cursor:grabbing}',
      '.dstr-bar .dstr-title{flex:0 1 auto;min-width:0}',
      '.dstr-bar .dstr-pct{flex:0 0 auto}',
      '.dstr-bar .dstr-btn{flex:0 0 auto}',
      '@container (max-width:420px){.dstr-badge{display:none}}',
      '@container (max-width:360px){.dstr-pct{display:none}}',
      '@container (max-width:300px){.dstr-title{display:none}.dstr-bar .dstr-mark{display:none}}',
      '@container (max-width:260px){.dstr-open-label{display:none}.dstr-open{padding:0;width:24px}}',
      '.dstr-mark{display:inline-flex;flex:none;color:var(--dsw-alias-label-secondary);opacity:.8}',
      '.dstr-title{font-size:13px;font-weight:600;white-space:nowrap;overflow:hidden;text-overflow:ellipsis;max-width:38vw}',
      '.dstr-badge{flex:none;font-size:11px;padding:1px 6px;border-radius:4px;color:var(--dsw-alias-label-secondary);',
      'opacity:.85;border:1px solid var(--dsw-alias-border-l1);white-space:nowrap}',
      '.dstr-grow{flex:1 1 auto;min-width:8px}',
      '.dstr-pct{flex:none;font-size:12px;color:var(--dsw-alias-label-secondary);opacity:.85;font-variant-numeric:tabular-nums}',
      '.dstr-btn{display:inline-flex;align-items:center;justify-content:center;gap:5px;flex:none;height:24px;padding:0 7px;',
      'border-radius:5px;border:1px solid transparent;background:transparent;color:var(--dsw-alias-label-secondary);',
      'font:inherit;font-size:12px;cursor:pointer;white-space:nowrap}',
      '.dstr-btn:hover:not(:disabled){background:color-mix(in srgb, var(--dsw-alias-label-primary) 8%, transparent);',
      'color:var(--dsw-alias-label-primary)}',
      '.dstr-btn:disabled{opacity:.45;cursor:default}',
      '.dstr-btn:focus-visible{outline:2px solid var(--dsw-alias-brand-primary);outline-offset:1px}',
      '.dstr-btn[aria-pressed="true"]{color:var(--dsw-alias-brand-primary);',
      'background:color-mix(in srgb, var(--dsw-alias-brand-primary) 12%, transparent)}',
      '.dstr-btn-icon{width:24px;padding:0}',
      '.dstr-text{color:var(--dsw-alias-label-primary)}',
      '.dstr-sub{display:grid;grid-template-columns:repeat(auto-fit,minmax(212px,1fr));align-items:center;',
      'gap:8px 18px;padding:9px 10px;flex:none;border-bottom:1px solid var(--dsw-alias-border-l1);',
      'font-size:12px;color:var(--dsw-alias-label-secondary)}',
      '.dstr-field{display:inline-flex;align-items:center;gap:4px;white-space:nowrap;justify-self:start}',
      '.dstr-sub .dstr-btn{justify-self:start}',
      '.dstr-field input[type="range"]{width:64px;accent-color:var(--dsw-alias-brand-primary)}',
      '.dstr-num{width:52px;height:22px;padding:0 2px 0 4px;border-radius:4px;text-align:center;',
      'border:1px solid var(--dsw-alias-border-l1);background:var(--dsw-alias-bg-layer-2);',
      'color:var(--dsw-alias-label-primary);font:inherit;font-size:12px;font-variant-numeric:tabular-nums;',
      '-moz-appearance:textfield;appearance:textfield}',
      '.dstr-num::-webkit-outer-spin-button,.dstr-num::-webkit-inner-spin-button{-webkit-appearance:none;margin:0}',
      '.dstr-unit{opacity:.75}',
      '.dstr-select{max-width:180px;height:22px;border-radius:4px;border:1px solid var(--dsw-alias-border-l1);',
      'background:var(--dsw-alias-bg-layer-2);color:var(--dsw-alias-label-primary);font:inherit;font-size:11px;padding:0 4px}',
      '.dstr-progress{position:relative;height:3px;flex:none;cursor:pointer;',
      'background:color-mix(in srgb, var(--dsw-alias-label-primary) 10%, transparent)}',
      '.dstr-progress::before{content:"";position:absolute;left:0;right:0;top:-5px;bottom:-5px}',
      '.dstr-progress:focus-visible{outline:2px solid var(--dsw-alias-brand-primary);outline-offset:1px}',
      '.dstr-progress-fill{position:absolute;left:0;top:0;bottom:0;background:var(--dsw-alias-brand-primary);opacity:.75}',
      '.dstr-body{flex:1 1 auto;overflow-y:auto;overflow-x:hidden;padding:14px 22px 40px;overscroll-behavior:contain;',
      'scrollbar-gutter:stable}',
      '.dstr-body:focus-visible{outline:2px solid var(--dsw-alias-brand-primary);outline-offset:-2px}',
      '.dstr-p{margin:0 0 .85em;white-space:pre-wrap;overflow-wrap:anywhere}',
      '.dstr-empty{height:100%;display:flex;flex-direction:column;align-items:center;justify-content:center;gap:10px;',
      'color:var(--dsw-alias-label-secondary);font-size:13px;text-align:center;padding:24px}',
      '.dstr-drop{position:absolute;inset:0;display:flex;align-items:center;justify-content:center;',
      'background:color-mix(in srgb, var(--dsw-alias-brand-primary) 14%, transparent);',
      'border:2px dashed var(--dsw-alias-brand-primary);border-radius:0 0 10px 10px;font-size:14px;',
      'color:var(--dsw-alias-label-primary);pointer-events:none}',
      '.dstr-grip{height:6px;flex:none;cursor:ns-resize;background:transparent}',
      '.dstr-grip:hover{background:color-mix(in srgb, var(--dsw-alias-label-primary) 8%, transparent)}',
      '.dstr-msgs{flex:none;display:flex;flex-direction:column;gap:4px;padding:0 10px;max-height:96px;overflow:auto}',
      '.dstr-msgs:not(:empty){padding:8px 10px 0}',
      '.dstr-msg{margin:0;padding:6px 8px;border-radius:5px;font-size:12px;',
      'color:var(--dsw-alias-state-error-primary);',
      'border:1px solid color-mix(in srgb, var(--dsw-alias-state-error-primary) 40%, transparent)}',
      '.dstr-note{margin:0;padding:6px 8px;border-radius:5px;font-size:12px;color:var(--dsw-alias-label-secondary);',
      'border:1px solid var(--dsw-alias-border-l1)}',
      '.dstr-foot{display:inline-flex;align-items:center;gap:6px;height:28px;padding:0 8px;border-radius:6px;',
      'border:1px solid transparent;background:transparent;color:var(--dsw-alias-label-secondary);font:inherit;',
      'font-size:12px;cursor:pointer;white-space:nowrap}',
      '.dstr-foot:hover{background:color-mix(in srgb, var(--dsw-alias-label-primary) 8%, transparent);',
      'color:var(--dsw-alias-label-primary)}',
      '.dstr-foot:focus-visible{outline:2px solid var(--dsw-alias-brand-primary);outline-offset:1px}',
      '.dstr-foot[aria-pressed="true"]{color:var(--dsw-alias-brand-primary)}',
    ].join('')

    function StyleTag() {
      return h('style', { 'data-dsh-txt-reader': '' }, CSS)
    }

    /* ── components (created per activation, sharing one store) ────────── */

    function makeComponents(ctx, store, t) {
      function useLocaleRevision() {
        return useSyncExternalStore(
          (listener) => ctx.locale.subscribe(listener),
          () => ctx.locale.getSnapshot().revision,
        )
      }

      function useSnapshot() {
        return useSyncExternalStore(store.subscribe, store.getSnapshot)
      }

      function FooterAction(props) {
        useLocaleRevision()
        const snap = useSnapshot()
        const wide = !props || props.wide !== false
        return h(
          React.Fragment,
          null,
          h(StyleTag),
          h(
            'button',
            {
              type: 'button',
              className: 'dstr-foot',
              'aria-pressed': snap.open ? 'true' : 'false',
              'aria-label': t('openReader'),
              title: t('openReader') + ' (Ctrl+Shift+L)',
              onClick: () => store.toggle(),
            },
            h('span', { className: 'dstr-mark' }, iconDocument(16)),
            wide ? h('span', null, t('openReader')) : null,
          ),
        )
      }

      function ReaderPanel(props) {
        useLocaleRevision()
        const snap = useSnapshot()
        const settings = snap.settings
        const Portal = props && typeof props.useDocumentPortal === 'function' ? props.useDocumentPortal() : null
        const [visible, setVisible] = useState(BATCH)
        const [showAdjust, setShowAdjust] = useState(false)
        const [percent, setPercent] = useState(0)
        const [jumpSeq, setJumpSeq] = useState(0)
        const scrollRef = useRef(null)
        const fileRef = useRef(null)
        const dragRef = useRef(null)
        const panelRef = useRef(null)
        const pendingIndexRef = useRef(null)
        const lastSaveRef = useRef(0)
        const percentRef = useRef(0)

        const paragraphs = useMemo(() => splitParagraphs(snap.activeText), [snap.activeText])
        const activeDoc = useMemo(
          () => snap.docs.find((doc) => doc.id === snap.activeId) || null,
          [snap.docs, snap.activeId],
        )

        /** Index of the paragraph currently at the top of the viewport. */
        const topIndex = useCallback(() => {
          const element = scrollRef.current
          if (!element) return 0
          const kids = element.querySelectorAll('[data-dstr-p]')
          if (kids.length === 0) return 0
          const top = element.getBoundingClientRect().top + 1
          let lo = 0
          let hi = kids.length - 1
          let found = kids.length - 1
          while (lo <= hi) {
            const mid = (lo + hi) >> 1
            if (kids[mid].getBoundingClientRect().bottom > top) {
              found = mid
              hi = mid - 1
            } else {
              lo = mid + 1
            }
          }
          return found
        }, [])

        const updatePercent = useCallback(() => {
          const total = paragraphs.length
          if (!scrollRef.current || total === 0) {
            if (percentRef.current !== 0) {
              percentRef.current = 0
              setPercent(0)
            }
            return
          }
          const element = scrollRef.current
          const atEnd = element.scrollHeight - element.clientHeight - element.scrollTop <= 2
          const next = atEnd
            ? 100
            : clamp(Math.round((topIndex() / Math.max(1, total - 1)) * 100), 0, 100)
          if (next !== percentRef.current) {
            percentRef.current = next
            setPercent(next)
          }
        }, [paragraphs.length, topIndex])

        // Prepare the render window when the panel opens or the document changes.
        useLayoutEffect(() => {
          if (!snap.open) return
          const saved = store.positionOf(snap.activeId)
          const index = saved && typeof saved.index === 'number' ? Math.max(0, Math.floor(saved.index)) : 0
          pendingIndexRef.current = index
          setVisible(clamp(index + BATCH, BATCH, Math.max(BATCH, paragraphs.length)))
          // eslint-disable-next-line react-hooks/exhaustive-deps
        }, [snap.activeId, snap.open])

        // Apply a pending jump once the paragraphs are on screen.
        useLayoutEffect(() => {
          const element = scrollRef.current
          const index = pendingIndexRef.current
          if (!element || index === null) return
          pendingIndexRef.current = null
          if (index <= 0) {
            element.scrollTop = 0
          } else {
            const kid = element.querySelector('[data-dstr-p][data-dstr-i="' + index + '"]')
            if (kid) {
              element.scrollTop += kid.getBoundingClientRect().top - element.getBoundingClientRect().top
            }
          }
          updatePercent()
          // eslint-disable-next-line react-hooks/exhaustive-deps
        }, [visible, jumpSeq])

        // Auto-scroll: accumulate fractional pixels so slow speeds still move.
        useEffect(() => {
          if (!snap.open || !snap.playing) return undefined
          const speed = settings.speed
          let frame = 0
          let last = 0
          let carry = 0
          const step = (now) => {
            const element = scrollRef.current
            if (!element) {
              frame = window.requestAnimationFrame(step)
              return
            }
            if (!last) last = now
            const dt = Math.min(now - last, 200)
            last = now
            carry += (speed * dt) / 1000
            const whole = Math.floor(carry)
            if (whole > 0) {
              carry -= whole
              const max = element.scrollHeight - element.clientHeight
              if (max <= 0) {
                frame = window.requestAnimationFrame(step)
                return
              }
              const next = Math.min(max, element.scrollTop + whole)
              element.scrollTop = next
              if (next >= max - 1 && visible >= paragraphs.length) {
                store.pause()
                return
              }
            }
            frame = window.requestAnimationFrame(step)
          }
          frame = window.requestAnimationFrame(step)
          return () => {
            if (frame) window.cancelAnimationFrame(frame)
          }
        }, [snap.open, snap.playing, settings.speed, visible, paragraphs.length])

        // Height drag on the bottom grip.
        useEffect(() => {
          if (!snap.open) return undefined
          const onMove = (event) => {
            const drag = dragRef.current
            if (!drag) return
            if (drag.kind === 'move') {
              // Keep a sliver on screen so a dragged-away panel can always be grabbed again.
              const panel = panelRef.current
              const width = panel ? panel.getBoundingClientRect().width : 0
              const height = panel ? panel.getBoundingClientRect().height : 0
              const left = clamp(drag.startLeft + (event.clientX - drag.startX), -width + 64, window.innerWidth - 64)
              const top = clamp(drag.startTop + (event.clientY - drag.startY), 0, window.innerHeight - 32)
              store.moveTo(Math.round(left), Math.round(top))
              return
            }
            const deltaVh = ((event.clientY - drag.startY) / Math.max(1, window.innerHeight)) * 100
            store.setSetting({ heightVh: clamp(drag.startVh + deltaVh, 1, 100) })
          }
          const onUp = () => {
            if (!dragRef.current) return
            dragRef.current = null
            document.body.style.cursor = ''
            document.body.style.userSelect = ''
          }
          window.addEventListener('pointermove', onMove)
          window.addEventListener('pointerup', onUp)
          window.addEventListener('pointercancel', onUp)
          return () => {
            window.removeEventListener('pointermove', onMove)
            window.removeEventListener('pointerup', onUp)
            window.removeEventListener('pointercancel', onUp)
            document.body.style.cursor = ''
            document.body.style.userSelect = ''
          }
        }, [snap.open])

        const persistPosition = useCallback(() => {
          const element = scrollRef.current
          if (!element) return
          const now = Date.now()
          if (now - lastSaveRef.current < 700) return
          lastSaveRef.current = now
          store.savePosition(snap.activeId, { index: topIndex(), visible })
        }, [snap.activeId, visible, topIndex])

        const onScroll = useCallback(() => {
          const element = scrollRef.current
          if (!element) return
          updatePercent()
          const remaining = element.scrollHeight - element.clientHeight - element.scrollTop
          if (visible < paragraphs.length && remaining < 900) {
            setVisible((current) => Math.min(paragraphs.length, current + BATCH))
          }
          persistPosition()
        }, [paragraphs.length, visible, persistPosition, updatePercent])

        // A hand scroll takes over from the auto-scroll; it does not resume by itself.
        const stopOnHandScroll = useCallback(() => store.pause(), [])

        // Any drag that ends outside the panel would otherwise leave the drop mask stuck on.
        useEffect(() => {
          if (!snap.dropActive) return undefined
          const clear = () => store.setDropActive(false)
          window.addEventListener('dragend', clear)
          window.addEventListener('drop', clear)
          window.addEventListener('blur', clear)
          return () => {
            window.removeEventListener('dragend', clear)
            window.removeEventListener('drop', clear)
            window.removeEventListener('blur', clear)
          }
        }, [snap.dropActive])

        const handleFiles = useCallback(
          (fileList) => {
            for (const file of Array.from(fileList || [])) store.addFile(file)
          },
          [],
        )

        const onDrop = useCallback(
          (event) => {
            event.preventDefault()
            store.setDropActive(false)
            handleFiles(event.dataTransfer ? event.dataTransfer.files : null)
          },
          [handleFiles],
        )

        const onKeyDown = useCallback(
          (event) => {
            const target = event.target
            const tag = (target && target.tagName ? target.tagName : '').toLowerCase()
            // Space must stay the button's own activation key, and never double as play/pause.
            if (tag === 'button' || tag === 'a' || tag === 'select' || tag === 'input') return
            if (target && target.isContentEditable) return
            if (event.key === ' ' || event.key === 'Spacebar') {
              event.preventDefault()
              store.togglePlay()
            } else if (event.key === 'Escape') {
              event.preventDefault()
              store.close()
            } else if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
              const element = scrollRef.current
              if (!element) return
              event.preventDefault()
              element.scrollTop += event.key === 'ArrowDown' ? 80 : -80
            } else if (event.key === '+' || event.key === '=') {
              event.preventDefault()
              store.setSetting({ fontPx: clamp(settings.fontPx + 1, 12, 40) })
            } else if (event.key === '-') {
              event.preventDefault()
              store.setSetting({ fontPx: clamp(settings.fontPx - 1, 12, 40) })
            }
          },
          [settings.fontPx],
        )

        if (!snap.open) return null

        const title = settings.disguise || !activeDoc ? t('panelTitle') : activeDoc.title

        const seek = (fraction) => {
          const total = paragraphs.length
          if (total === 0) return
          const index = clamp(Math.floor(fraction * total), 0, Math.max(0, total - 1))
          pendingIndexRef.current = index
          setVisible(clamp(index + BATCH, BATCH, total))
          setJumpSeq((current) => current + 1)
        }

        // A stepper with a directly editable number: typing gives exact sizes, the buttons still nudge.
        const stepper = (label, value, unit, min, max, onStep, onCommit) =>
          h(
            'span',
            { className: 'dstr-field', key: label },
            h('span', null, label),
            h(
              'button',
              { type: 'button', className: 'dstr-btn dstr-btn-icon', 'aria-label': label + ' −', onClick: () => onStep(-1) },
              '−',
            ),
            h('input', {
              className: 'dstr-num',
              type: 'number',
              min: min,
              max: max,
              step: 1,
              value: Math.round(value),
              'aria-label': label,
              onChange: (event) => onCommit(event.target.value),
            }),
            unit ? h('span', { className: 'dstr-unit' }, unit) : null,
            h(
              'button',
              { type: 'button', className: 'dstr-btn dstr-btn-icon', 'aria-label': label + ' +', onClick: () => onStep(1) },
              '+',
            ),
          )

        const startMove = (event) => {
          // Buttons keep their own press behaviour; only the bar's empty areas start a move.
          if (event.button !== 0) return
          const tag = event.target && event.target.tagName ? event.target.tagName.toLowerCase() : ''
          if (tag === 'button' || tag === 'input' || tag === 'select') return
          const panel = panelRef.current
          if (!panel) return
          const rect = panel.getBoundingClientRect()
          dragRef.current = { kind: 'move', startX: event.clientX, startY: event.clientY, startLeft: rect.left, startTop: rect.top }
          document.body.style.cursor = 'grabbing'
          document.body.style.userSelect = 'none'
          event.preventDefault()
        }

        const handle = settings.barCollapsed
          ? h('div', { className: 'dstr-handle', title: t('dragHint'), onPointerDown: startMove })
          : null

        const bar = h(
          'div',
          { className: 'dstr-bar', onPointerDown: startMove, title: t('dragHint') },
          h('span', { className: 'dstr-mark' }, iconDocument(15)),
          h('span', { className: 'dstr-title', title: title }, title),
          settings.disguise ? h('span', { className: 'dstr-badge' }, t('readonly')) : null,
          h('span', { className: 'dstr-grow' }),
          h('span', { className: 'dstr-pct' }, t('percent', { value: percent })),
          h(
            'button',
            {
              type: 'button',
              className: 'dstr-btn dstr-open',
              'aria-label': t('open'),
              title: t('open'),
              onClick: () => {
                if (fileRef.current) fileRef.current.click()
              },
            },
            h('span', { className: 'dstr-mark' }, iconDocument(13)),
            h('span', { className: 'dstr-open-label' }, t('open')),
          ),
          h(
            'button',
            {
              type: 'button',
              className: 'dstr-btn dstr-btn-icon',
              'aria-label': snap.playing ? t('pause') : t('play'),
              title: snap.playing ? t('pause') : t('play'),
              'aria-pressed': snap.playing ? 'true' : 'false',
              disabled: !snap.activeId,
              onClick: () => store.togglePlay(),
            },
            snap.playing ? iconPause(13) : iconPlay(13),
          ),
          h(
            'button',
            {
              type: 'button',
              className: 'dstr-btn dstr-btn-icon',
              'aria-label': t('resetSize'),
              title: t('resetSize'),
              // Lives in the bar on purpose: the adjust panel is clipped once the height gets tiny,
              // so this is the only control guaranteed reachable at any size.
              onClick: () => store.resetSize(),
            },
            iconReset(14),
          ),
          h(
            'button',
            {
              type: 'button',
              className: 'dstr-btn dstr-btn-icon',
              'aria-label': t('more'),
              title: t('more'),
              'aria-pressed': showAdjust ? 'true' : 'false',
              'aria-expanded': showAdjust ? 'true' : 'false',
              onClick: () => setShowAdjust((current) => !current),
            },
            iconSliders(14),
          ),
          h(
            'button',
            {
              type: 'button',
              className: 'dstr-btn dstr-btn-icon',
              'aria-label': settings.barCollapsed ? t('barShow') : t('barHide'),
              title: settings.barCollapsed ? t('barShow') : t('barHide'),
              'aria-pressed': settings.barCollapsed ? 'true' : 'false',
              // Collapsing parks the bar over the text: the body then starts at the very top,
              // and the bar comes back on hover or via this same toggle.
              onClick: () => store.setBarCollapsed(!settings.barCollapsed),
            },
            iconCollapse(14, settings.barCollapsed),
          ),
          h(
            'button',
            {
              type: 'button',
              className: 'dstr-btn dstr-btn-icon',
              'aria-label': t('close'),
              title: t('close') + ' (Ctrl+Shift+H)',
              onClick: () => store.close(),
            },
            iconClose(13),
          ),
        )

        const adjust = showAdjust
          ? h(
              'div',
              { className: 'dstr-sub' },
              h(
                'span',
                { className: 'dstr-field' },
                h('span', null, t('docs')),
                h(
                  'select',
                  {
                    className: 'dstr-select',
                    value: snap.activeId || '',
                    'aria-label': t('docs'),
                    onChange: (event) => store.selectDoc(event.target.value),
                  },
                  snap.docs.length === 0
                    ? h('option', { value: '' }, t('noDocs'))
                    : snap.docs.map((doc) =>
                        h('option', { key: doc.id, value: doc.id }, doc.title + ' · ' + formatChars(doc.chars)),
                      ),
                ),
              ),
              stepper(
                t('speed'),
                settings.speed,
                '',
                2,
                300,
                (direction) =>
                  store.setSetting({
                    speed: clamp(settings.speed + direction * (settings.speed < 20 ? 2 : 5), 2, 300),
                  }),
                (raw) => store.setSetting({ speed: clamp(raw, 2, 300) }),
              ),
              stepper(
                t('font'),
                settings.fontPx,
                '',
                12,
                40,
                (direction) => store.setSetting({ fontPx: clamp(settings.fontPx + direction, 12, 40) }),
                (raw) => store.setSetting({ fontPx: clamp(raw, 12, 40) }),
              ),
              h(
                'span',
                { className: 'dstr-field' },
                h('span', null, t('opacity')),
                h('input', {
                  type: 'range',
                  min: 0,
                  max: 100,
                  step: 1,
                  value: settings.opacity,
                  'aria-label': t('opacity'),
                  onChange: (event) => store.setSetting({ opacity: clamp(event.target.value, 0, 100) }),
                }),
                h('span', { className: 'dstr-text', style: { minWidth: 34 } }, Math.round(settings.opacity) + '%'),
              ),
              stepper(
                t('height'),
                settings.heightVh,
                'vh',
                1,
                100,
                (direction) => store.setSetting({ heightVh: clamp(settings.heightVh + direction * 4, 1, 100) }),
                (raw) => store.setSetting({ heightVh: clamp(raw, 1, 100) }),
              ),
              stepper(
                t('width'),
                settings.widthPct,
                '%',
                1,
                100,
                (direction) => store.setSetting({ widthPct: clamp(settings.widthPct + direction * 4, 1, 100) }),
                (raw) => store.setSetting({ widthPct: clamp(raw, 1, 100) }),
              ),
              h(
                'button',
                {
                  type: 'button',
                  className: 'dstr-btn',
                  'aria-pressed': settings.disguise ? 'true' : 'false',
                  onClick: () => store.setSetting({ disguise: !settings.disguise }),
                },
                h('span', { className: 'dstr-mark' }, iconEye(13, !settings.disguise)),
                h('span', null, t('disguise')),
              ),
              h(
                'button',
                {
                  type: 'button',
                  className: 'dstr-btn',
                  disabled: !snap.activeId,
                  title: t('remove'),
                  onClick: () => {
                    if (snap.activeId) store.removeDoc(snap.activeId)
                  },
                },
                h('span', { className: 'dstr-mark' }, iconTrash(13)),
                h('span', null, t('remove')),
              ),
            )
          : null

        const messages = [
          snap.error ? h('p', { className: 'dstr-msg', key: 'err' }, snap.error) : null,
          snap.notice ? h('p', { className: 'dstr-note', key: 'note' }, snap.notice) : null,
        ]

        const body =
          paragraphs.length === 0
            ? h(
                'div',
                { className: 'dstr-body' },
                h(
                  'div',
                  { className: 'dstr-empty' },
                  h('span', { className: 'dstr-mark' }, iconDocument(28)),
                  h('span', null, t('empty')),
                  h('span', { style: { fontSize: 11 } }, t('tipKeys')),
                ),
              )
            : h(
                'div',
                {
                  className: 'dstr-body',
                  ref: scrollRef,
                  onScroll,
                  onWheel: stopOnHandScroll,
                  onTouchStart: stopOnHandScroll,
                  onPointerDown: stopOnHandScroll,
                  tabIndex: 0,
                  role: 'document',
                  'aria-label': title,
                },
                paragraphs.slice(0, visible).map((text, index) =>
                  h('p', { className: 'dstr-p', key: index, 'data-dstr-p': '', 'data-dstr-i': index }, text),
                ),
              )

        const panel = h(
          'div',
          {
            className: 'dstr-panel' + (settings.barCollapsed ? ' is-bar-hidden' : ''),
            role: 'dialog',
            ref: panelRef,
            'aria-label': title,
            style: {
              // Percentage of the space right of the sidebar, so 100% fills exactly to the right edge
              // instead of overflowing or being capped by a fixed pixel width.
              width: 'calc((100vw - ' + SIDE_LEFT + 'px) * ' + settings.widthPct / 100 + ')',
              height: settings.heightVh + 'vh',
              // null left keeps the CSS sidebar-derived default; a drag stores viewport pixels.
              left: settings.pos.left === null ? SIDE_LEFT + 'px' : settings.pos.left + 'px',
              top: settings.pos.top + 'px',
              background: 'color-mix(in srgb, var(--dsw-alias-bg-layer-1) ' + settings.opacity + '%, transparent)',
              fontSize: settings.fontPx + 'px',
              lineHeight: settings.lineHeight,
            },
            onKeyDown,
            onDragOver: (event) => {
              event.preventDefault()
              store.setDropActive(true)
            },
            onDragLeave: (event) => {
              if (event.currentTarget === event.target) store.setDropActive(false)
            },
            onDrop,
          },
          h('input', {
            ref: fileRef,
            type: 'file',
            accept: '.txt,text/plain',
            multiple: true,
            style: { display: 'none' },
            'aria-label': t('open'),
            onChange: (event) => {
              handleFiles(event.target.files)
              event.target.value = ''
            },
          }),
          bar,
          adjust,
          handle,
          settings.barCollapsed
            ? h(
                'button',
                {
                  type: 'button',
                  className: 'dstr-reveal',
                  'aria-label': t('barShow'),
                  title: t('barShow'),
                  onClick: () => store.setBarCollapsed(false),
                },
                iconCollapse(12, true),
              )
            : null,
          h(
            'div',
            {
              className: 'dstr-progress',
              role: 'slider',
              tabIndex: 0,
              'aria-label': t('percent', { value: percent }),
              'aria-valuemin': 0,
              'aria-valuemax': 100,
              'aria-valuenow': percent,
              onClick: (event) => {
                const rect = event.currentTarget.getBoundingClientRect()
                seek(clamp((event.clientX - rect.left) / Math.max(1, rect.width), 0, 1))
              },
              onKeyDown: (event) => {
                if (event.key !== 'ArrowLeft' && event.key !== 'ArrowRight') return
                event.preventDefault()
                seek(clamp((percent + (event.key === 'ArrowRight' ? 5 : -5)) / 100, 0, 1))
              },
            },
            h('div', { className: 'dstr-progress-fill', style: { width: percent + '%' } }),
          ),
          h('div', { className: 'dstr-msgs' }, messages),
          body,
          h('div', {
            className: 'dstr-grip',
            title: t('height'),
            onPointerDown: (event) => {
              event.preventDefault()
              dragRef.current = { startY: event.clientY, startVh: settings.heightVh }
              document.body.style.cursor = 'ns-resize'
              document.body.style.userSelect = 'none'
            },
          }),
          snap.dropActive ? h('div', { className: 'dstr-drop' }, t('dropHere')) : null,
        )

        return h(
          React.Fragment,
          null,
          h(StyleTag),
          Portal ? h(Portal, null, panel) : panel,
        )
      }

      return { FooterAction, ReaderPanel }
    }

    /* ── plugin ────────────────────────────────────────────────────────── */

    return {
      inject: ['slots', 'locale'],
      apply(ctx) {
        const t = ctx.locale.bind(NS)
        const store = createStore(t)
        const components = makeComponents(ctx, store, t)

        ctx.effect(() => {
          const offZh = ctx.locale.register(NS, 'zh', zh)
          const offEn = ctx.locale.register(NS, 'en', en)
          return () => {
            offZh()
            offEn()
          }
        })

        ctx.effect(() =>
          ctx.slots.inject('shell.overlay', () =>
            ctx.slots.register(
              {
                name: 'shell.overlay',
                id: 'dsh-txt-reader',
                order: 40,
                registrant: 'dsh-txt-reader',
                label: () => t('panelTitle'),
              },
              components.ReaderPanel,
            ),
          ),
        )

        ctx.effect(() =>
          ctx.slots.inject('sidebar.footer.action', () =>
            ctx.slots.register(
              {
                name: 'sidebar.footer.action',
                id: 'dsh-txt-reader:toggle',
                order: 30,
                registrant: 'dsh-txt-reader',
                label: () => t('openReader'),
              },
              components.FooterAction,
            ),
          ),
        )

        ctx.effect(() => {
          const onKeyDown = (event) => {
            // The toggle shortcuts stay live while typing: reading beside a chat box is the main use.
            const key = String(event.key || '').toLowerCase()
            if (event.ctrlKey && event.shiftKey && !event.altKey && !event.metaKey && key === 'l') {
              event.preventDefault()
              store.toggle()
            } else if (event.ctrlKey && event.shiftKey && !event.altKey && !event.metaKey && key === 'h') {
              event.preventDefault()
              store.hide()
            } else if (event.ctrlKey && event.shiftKey && !event.altKey && !event.metaKey && key === 'r') {
              // Escape hatch: at extreme sizes the bar controls can be clipped out of reach,
              // so a shortcut must always be able to bring the panel back to a usable size.
              event.preventDefault()
              store.resetSize()
            } else if (key === 'escape') {
              const target = event.target
              const typing =
                (target && target.isContentEditable) ||
                /^(input|textarea)$/i.test(target && target.tagName ? target.tagName : '')
              if (typing) return
              if (store.getSnapshot().open) store.close()
            }
          }
          const onVisibility = () => {
            if (document.hidden) store.pause()
          }
          window.addEventListener('keydown', onKeyDown, true)
          document.addEventListener('visibilitychange', onVisibility)
          return () => {
            window.removeEventListener('keydown', onKeyDown, true)
            document.removeEventListener('visibilitychange', onVisibility)
          }
        })

        ctx.effect(() => {
          store.hydrate()
          return () => {}
        })
      },
    }
  },
})
