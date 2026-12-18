// Crash recovery (spec 337 A3). A copy of unsaved work goes to IndexedDB, keyed by project.
// It only becomes active when the platform adapter calls attach(); standalone has no project.
(function () {
  'use strict';

  var X = window.sculptExt;
  var R = X.recovery = {};
  var DB = 'sculptgl-recovery', STORE = 'work';
  var EVERY = 60000, SETTLE = 5000, KEEP = 14 * 864e5;

  var attached = false, key = null, base = null, firstLoad = true;
  // changeSeq counts edits; writtenSeq is the edit the local copy holds; serialSeq the edit the
  // save in flight holds.
  var changeSeq = 0, writtenSeq = 0, serialSeq = 0;
  var timer = null, lastWrite = 0, offerOpen = false, writing = null;

  var dbp = null;
  function db() {
    if (!dbp) {
      dbp = new Promise(function (resolve, reject) {
        var req = indexedDB.open(DB, 1);
        req.onupgradeneeded = function () { req.result.createObjectStore(STORE); };
        req.onsuccess = function () { resolve(req.result); };
        req.onerror = function () { reject(req.error); };
      });
    }
    return dbp;
  }
  // Private windows and full disks refuse IndexedDB. Recovery is a bonus, so it fails quietly.
  function tx(mode, fn) {
    return db().then(function (d) {
      return new Promise(function (resolve, reject) {
        var t = d.transaction(STORE, mode);
        var req = fn(t.objectStore(STORE));
        t.oncomplete = function () { resolve(req && req.result); };
        t.onerror = t.onabort = function () { reject(t.error); };
      });
    }).catch(function (err) {
      console.warn('[sculptgl ext] recovery store', err);
      return null;
    });
  }
  function get(k) { return tx('readonly', function (s) { return s.get(k); }); }
  function put(k, v) { return tx('readwrite', function (s) { return s.put(v, k); }); }
  function del(k) { return tx('readwrite', function (s) { return s.delete(k); }); }

  // Fingerprint of what the server holds, so a local copy is only offered on top of the save
  // it grew from. A save from another computer since then makes it stale.
  function fingerprint(data) {
    if (typeof data !== 'string') return Promise.resolve('none');
    if (window.crypto && crypto.subtle && window.TextEncoder) {
      return crypto.subtle.digest('SHA-256', new TextEncoder().encode(data)).then(function (h) {
        return Array.prototype.map.call(new Uint8Array(h), function (b) { return (b + 256).toString(16).slice(1); }).join('');
      }).catch(function () { return sample(data); });
    }
    return Promise.resolve(sample(data));
  }
  function sample(s) {
    var h = 2166136261, step = Math.max(1, Math.floor(s.length / 65536));
    for (var i = 0; i < s.length; i += step) h = Math.imul(h ^ s.charCodeAt(i), 16777619);
    return s.length + ':' + (h >>> 0);
  }

  function changed() {
    changeSeq++;
    schedule();
  }

  function schedule() {
    if (!attached || offerOpen || timer) return;
    var wait = Math.max(SETTLE, lastWrite + EVERY - Date.now());
    timer = setTimeout(function () { timer = null; writeNow(); }, wait);
  }

  function writeNow() {
    if (!attached || offerOpen || X.loading || X.blocked) return Promise.resolve();
    if (changeSeq === writtenSeq) return Promise.resolve();
    if (writing) return writing;
    var seq = changeSeq, k = key, b = base;
    writing = X.packSGL().then(function (pack) {
      if (!pack) return;
      return put(k, { savedAt: Date.now(), base: b, gz: pack.gz, bytes: pack.bytes }).then(function () {
        writtenSeq = seq;
        lastWrite = Date.now();
      });
    }).catch(function (err) {
      console.warn('[sculptgl ext] local copy failed', err);
    }).then(function () {
      writing = null;
      if (changeSeq !== writtenSeq) schedule();
    });
    return writing;
  }

  // Undo and redo change the model too; the adapter only marks a new state as unsaved.
  function hookStates() {
    var app = X.app();
    var sm = app && app.getStateManager && app.getStateManager();
    if (!sm) return setTimeout(hookStates, 200);
    if (sm.__extHooked) return;
    sm.__extHooked = true;
    ['pushState', 'undo', 'redo'].forEach(function (name) {
      var orig = sm[name];
      if (typeof orig !== 'function') return;
      sm[name] = function () {
        var out = orig.apply(this, arguments);
        if (!X.loading) {
          changed();
          if (name !== 'pushState' && X.hooks.markDirty) X.hooks.markDirty();
        }
        return out;
      };
    });
  }

  function timeText(t) {
    var d = new Date(t);
    var sameDay = d.toDateString() === new Date().toDateString();
    var hm = d.toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' });
    return sameDay ? hm : d.toLocaleDateString([], { weekday: 'long' }) + ' ' + hm;
  }

  function offer() {
    return get(key).then(function (entry) {
      if (!entry) return;
      if (Date.now() - entry.savedAt > KEEP || entry.base !== base) return del(key);
      offerOpen = true;
      X.notify('We found unsaved work from ' + timeText(entry.savedAt) + '. Restore it?', 'info', [
        { label: 'Restore', fn: function () { restore(entry); } },
        { label: 'No thanks', fn: function () { offerOpen = false; del(key); schedule(); } }
      ], true, 'recovery');
    });
  }

  function restore(entry) {
    var open = entry.gz ? X.gunzip(entry.bytes) : Promise.resolve(entry.bytes.buffer);
    open.then(function (buffer) {
      X.loading = true;
      X.loadSGL(buffer);
      X.loading = false;
      offerOpen = false;
      // The copy stays in IndexedDB until the server has it.
      changeSeq++;
      writtenSeq = changeSeq;
      if (X.hooks.markDirty) X.hooks.markDirty();
      X.notify('Your work is back. Save to keep it.', 'info', null, false, 'recovery');
    }).catch(function (err) {
      X.loading = false;
      offerOpen = false;
      console.error('[sculptgl ext] restore', err);
      X.notify('That copy could not be opened.', 'error', null, false, 'recovery');
    });
  }

  // Called by the adapter. hooks: markDirty(), saveNow() -> Promise, reload().
  R.attach = function (hooks) {
    X.hooks = hooks || {};
    attached = true;
  };

  // After every platform load. Only the first one in a page offers recovery: later loads are
  // version previews and restores the student asked for.
  R.loaded = function (projectId, data) {
    if (firstLoad) X.emit('loaded', { projectId: projectId, data: data });
    key = 'p:' + (projectId || 'new');
    changeSeq = writtenSeq = serialSeq = 0;
    return fingerprint(data).then(function (fp) {
      base = fp;
      if (!firstLoad) return;
      firstLoad = false;
      if (!X.blocked) return offer();
    });
  };

  // After the server accepted a save. data is the string it got.
  R.saved = function (data, projectId) {
    X.emit('saved');
    var seq = serialSeq;
    var oldKey = key;
    if (projectId && key === 'p:new') key = 'p:' + projectId;
    return fingerprint(data).then(function (fp) {
      base = fp;
      if (oldKey !== key) del(oldKey);
      if (changeSeq === seq) {
        writtenSeq = changeSeq;
        return del(key);
      }
      // Edits landed while the save was on its way: the next copy carries the new base.
      writtenSeq = -1;
      schedule();
    });
  };

  X.on('serialize', function () { serialSeq = changeSeq; });

  document.addEventListener('visibilitychange', function () {
    if (document.visibilityState === 'hidden') writeNow();
  });

  // The bundle only alert()s here, and the GL objects it holds are dead after a loss. The
  // mesh arrays live in plain memory, so the work is saved first and then the page reloads.
  // Capture on window runs before the canvas's own listeners.
  window.addEventListener('webglcontextlost', function (e) {
    if (!e.target || e.target.id !== 'canvas') return;
    e.preventDefault();
    e.stopImmediatePropagation();
    X.notify('The graphics stopped. Saving your model...', 'warn', null, true, 'gl');
    var save = attached && X.hooks.saveNow ? X.hooks.saveNow() : Promise.resolve(false);
    Promise.all([writeNow(), save]).catch(function () {}).then(function () {
      X.notify('The graphics stopped. Your model is safe. Reload to keep sculpting.', 'warn',
        [{ label: 'Reload', fn: reload }], true, 'gl');
    });
  }, true);
  window.addEventListener('webglcontextrestored', function (e) {
    if (e.target && e.target.id === 'canvas') e.stopImmediatePropagation();
  }, true);

  function reload() {
    if (X.hooks.reload) X.hooks.reload();
    else location.reload();
  }

  hookStates();
})();
