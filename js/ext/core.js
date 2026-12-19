// SculptGL extensions (spec 337). The bundle is a minified fork we do not rebuild, so this
// reaches the app through window.sculptglApp, window.postprocessGui, and window.__sgExport
// (the one handle a bundle patch exposes, see PATCHES.md).
(function () {
  'use strict';

  var X = window.sculptExt = window.sculptExt || {};
  var PREFIX = 'sglz1:';

  X.PREFIX = PREFIX;
  X.hooks = {};
  // An async load in flight: a save now would export the default sphere over the real work.
  X.loading = false;
  // Set when the saved copy could not be opened. Saving stays off so it is never overwritten.
  X.blocked = null;

  X.canGzip = typeof CompressionStream === 'function' && typeof Response === 'function';
  X.canGunzip = typeof DecompressionStream === 'function' && typeof Response === 'function';

  var listeners = {};
  X.on = function (name, fn) { (listeners[name] = listeners[name] || []).push(fn); };
  X.emit = function (name, arg) {
    (listeners[name] || []).forEach(function (fn) {
      try { fn(arg); } catch (err) { console.error('[sculptgl ext] ' + name, err); }
    });
  };

  X.app = function () { return window.sculptglApp || null; };
  X.gui = function () { var a = X.app(); return a && a.getGui ? a.getGui() : null; };

  function blobToBase64(blob) {
    return new Promise(function (resolve, reject) {
      var r = new FileReader();
      r.onloadend = function () { resolve(String(r.result).split(',')[1] || ''); };
      r.onerror = function () { reject(r.error); };
      r.readAsDataURL(blob);
    });
  }

  function base64ToBytes(b64) {
    var bin = atob(b64);
    var out = new Uint8Array(bin.length);
    for (var i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
    return out;
  }

  function pipe(data, stream) {
    var blob = data instanceof Blob ? data : new Blob([data]);
    return new Response(blob.stream().pipeThrough(stream)).arrayBuffer();
  }
  X.gunzip = function (bytes) { return pipe(bytes, new DecompressionStream('gzip')); };

  // Extras saved with the sculpt (paint colors, the reference picture) ride after the SGL bytes:
  // JSON, padded to 4 bytes, its length, then "SGX1". importSGL reads only the counts it
  // finds and stops, so older code opens the sculpt and never sees them.
  var tailParts = {};
  X.addTail = function (name, part) { tailParts[name] = part; };

  function tailBytes() {
    var out = {}, any = false;
    Object.keys(tailParts).forEach(function (k) {
      var v = null;
      try { v = tailParts[k].save(); } catch (err) { console.error('[sculptgl ext] tail ' + k, err); }
      if (v != null) { out[k] = v; any = true; }
    });
    if (!any) return null;
    var json = new TextEncoder().encode(JSON.stringify(out));
    var padded = (json.length + 3) & ~3;
    var bytes = new Uint8Array(padded + 8);
    bytes.fill(32, 0, padded);
    bytes.set(json, 0);
    new DataView(bytes.buffer).setUint32(padded, padded, true);
    bytes.set([83, 71, 88, 49], padded + 4);
    return bytes;
  }

  X.readTail = function (bytes) {
    var n = bytes.length;
    if (n < 8 || bytes[n - 4] !== 83 || bytes[n - 3] !== 71 || bytes[n - 2] !== 88 || bytes[n - 1] !== 49) return null;
    var len = new DataView(bytes.buffer, bytes.byteOffset, n).getUint32(n - 8, true);
    if (len > n - 8) return null;
    try { return JSON.parse(new TextDecoder().decode(bytes.subarray(n - 8 - len, n - 8))); }
    catch (err) { return null; }
  };

  // Every part hears each load: with its saved value, or undefined to start fresh.
  X.applyTail = function (obj) {
    Object.keys(tailParts).forEach(function (k) {
      try { tailParts[k].load(obj ? obj[k] : undefined); }
      catch (err) { console.error('[sculptgl ext] tail ' + k, err); }
    });
  };

  // A plain (legacy form) save can carry a tail too, when the browser had no CompressionStream.
  // Only the last bytes are decoded to look for it.
  function tailFromBase64(b64) {
    try {
      var end = base64ToBytes(b64.slice(-16));
      var trimmed = b64.replace(/=+$/, '');
      if (end.length < 8 || String.fromCharCode.apply(null, end.subarray(end.length - 4)) !== 'SGX1') return null;
      var len = new DataView(end.buffer).getUint32(end.length - 8, true);
      var total = Math.floor(trimmed.length * 3 / 4);
      var from = Math.max(0, total - len - 8);
      var start = Math.floor(from / 3) * 4;
      var bytes = base64ToBytes(b64.slice(start));
      return X.readTail(bytes.subarray(from - Math.floor(from / 3) * 3));
    } catch (err) { return null; }
  }

  X.exportSGL = function () {
    var app = X.app();
    var meshes = app && app.getMeshes();
    if (!meshes || !meshes.length || !window.__sgExport) return null;
    var blob = window.__sgExport.exportSGL(meshes, app);
    var tail = blob && tailBytes();
    return tail ? new Blob([blob, tail]) : blob;
  };

  // The platform's asset picker, set by the adapter. Resolves to a URL, or null.
  X.pickImage = function () {
    return X.hooks.pickImage ? X.hooks.pickImage() : Promise.resolve(null);
  };

  // Loads through fetch into a blob URL, so a WebGL texture or getImageData never meets a
  // tainted canvas.
  X.loadImage = function (url) {
    var made = null;
    var src = /^(data|blob):/.test(url) ? Promise.resolve(url)
      : fetch(url, { credentials: 'same-origin' }).then(function (r) {
        if (!r.ok) throw new Error('HTTP ' + r.status);
        return r.blob();
      }).then(function (b) { made = URL.createObjectURL(b); return made; });
    return src.then(function (u) {
      return new Promise(function (resolve, reject) {
        var img = new Image();
        img.onload = function () { resolve(img); };
        img.onerror = function () { reject(new Error('not a picture')); };
        img.src = u;
      });
    });
  };

  // Resolves to { gz, bytes } for the local recovery copy, or null for an empty scene.
  X.packSGL = function () {
    var blob = X.exportSGL();
    if (!blob) return Promise.resolve(null);
    if (!X.canGzip) {
      return blob.arrayBuffer().then(function (b) { return { gz: false, bytes: new Uint8Array(b) }; });
    }
    return pipe(blob, new CompressionStream('gzip')).then(function (b) {
      return { gz: true, bytes: new Uint8Array(b) };
    });
  };

  // The save string. A browser without CompressionStream, or a gzip that fails, writes the old
  // plain base64 form, which every version opens.
  function serialize() {
    if (X.blocked || X.loading) return Promise.resolve(null);
    X.emit('serialize');
    var blob = X.exportSGL();
    if (!blob) return Promise.resolve(null);
    if (!X.canGzip) return blobToBase64(blob);
    return pipe(blob, new CompressionStream('gzip'))
      .then(function (gz) { return blobToBase64(new Blob([gz])); })
      .then(function (b64) { return PREFIX + b64; })
      .catch(function (err) {
        console.warn('[sculptgl ext] gzip failed, saving uncompressed', err);
        return blobToBase64(blob);
      });
  }
  X.serialize = serialize;

  // Same steps as the bundle's own loadProjectData, from an ArrayBuffer instead of base64.
  X.loadSGL = function (buffer) {
    var app = X.app();
    var keep = app._autoMatrix;
    app._autoMatrix = false;
    app.clearScene();
    app.loadScene(buffer, 'sgl');
    app._autoMatrix = keep;
    X.applyTail(X.readTail(new Uint8Array(buffer)));
    var sm = app.getStateManager && app.getStateManager();
    if (sm && sm.reset) sm.reset();
    setTimeout(function () { app.render(); }, 50);
  };

  function loadCompressed(data) {
    X.loading = true;
    var work = X.canGunzip
      ? X.gunzip(base64ToBytes(data.slice(PREFIX.length)))
      : Promise.reject(new Error('no DecompressionStream'));
    return work.then(function (buffer) {
      X.loadSGL(buffer);
      X.blocked = null;
    }).catch(function (err) {
      console.error('[sculptgl ext] could not open the saved sculpt', err);
      X.blocked = err;
      X.notify(X.canGunzip
        ? 'This sculpt could not be opened. Saving is off so the saved copy stays safe.'
        : 'This browser is too old to open this sculpt. Try it in Chrome. Saving is off so it stays safe.',
        'error', null, true);
    }).then(function () {
      X.loading = false;
    });
  }

  // loadProjectData returns a promise for the compressed form only; the plain form loads
  // synchronously exactly as before.
  function wrapIO() {
    var origLoad = window.loadProjectData;
    if (!origLoad || origLoad.__ext) return;
    window.loadProjectData = function (data) {
      if (typeof data === 'string' && data.indexOf(PREFIX) === 0) return loadCompressed(data);
      X.blocked = null;
      var result = origLoad(data);
      if (typeof data === 'string') X.applyTail(tailFromBase64(data));
      return result;
    };
    window.loadProjectData.__ext = true;
    window.serializeProjectData = serialize;
  }

  // initGui runs again on a language change and redefines the save and load functions,
  // so the wrap is re-applied each time it finishes.
  var prevPost = window.postprocessGui;
  window.postprocessGui = function () {
    if (prevPost) prevPost.apply(this, arguments);
    wrapIO();
    X.emit('gui');
  };

  // A preview must come from a frame drawn now: render() waits on requestAnimationFrame,
  // which a hidden tab never runs.
  // A turntable view (spin GIF, share preview): the camera framed on the sphere around
  // everything the meshes sweep through in a turn about the scene's upright axis, at once rather
  // than with the bundle's 200 ms glide, the student's view direction kept. resetCameraMeshes
  // frames the box as it stands, so a shape off to the side left the frame as it swung forward.
  // Returns a function that puts the camera back exactly.
  X.frameTurn = function (app, meshes) {
    var cam = app.getCamera(), b = app.computeBoundingBoxMeshes(meshes);
    var c = [(b[0] + b[3]) / 2, (b[1] + b[4]) / 2, (b[2] + b[5]) / 2], r = 0;
    meshes.forEach(function (m) {
      if (!m.isVisible()) return;
      var w = m.computeWorldBound();
      [w[0], w[3]].forEach(function (x) {
        [w[2], w[5]].forEach(function (z) { r = Math.max(r, Math.hypot(x - c[0], z - c[2])); });
      });
    });
    var radius = 1.05 * Math.hypot(r, (b[4] - b[1]) / 2) || 1;
    var saved = [cam._center, cam._offset, cam._trans, cam._quatRot].map(function (v) { return Array.prototype.slice.call(v); });
    var rotY = cam._rotY, pivot = cam._usePivot;
    cam._usePivot = false;
    cam.setPivot(c);
    // moveToDelay's target with no delay: trans in the camera's own units, so frustumFit's
    // fov/45 is already in it, and fit = 1/sin(half angle) puts a sphere just inside the view.
    cam.setTrans([cam._offset[0], cam._offset[1], cam._offset[2] + radius * cam.computeFrustumFit()]);
    return function () {
      [cam._center, cam._offset, cam._trans, cam._quatRot].forEach(function (v, k) {
        for (var i = 0; i < saved[k].length; i++) v[i] = saved[k][i];
      });
      cam._rotY = rotY;
      cam._usePivot = pivot;
      cam.setTrans(saved[2]);
    };
  };

  // Turns the view about the world's upright axis through the camera's pivot. The quaternion
  // gets q * rotY(a); _rotY moves with it so ORBIT mode (rotX * rotY) stays in step on the next drag.
  X.turnView = function (app, a) {
    var cam = app.getCamera(), q = cam._quatRot, s = Math.sin(a / 2), w = Math.cos(a / 2);
    var x = q[0], y = q[1], z = q[2], qw = q[3];
    q[0] = x * w - z * s;
    q[1] = y * w + qw * s;
    q[2] = z * w + x * s;
    q[3] = qw * w - y * s;
    if (typeof cam._rotY === 'number') cam._rotY += a;
    cam.updateView();
  };

  // The tool's ring follows the pointer and is drawn after the scene, so it shows up in a
  // picture of the scene. Off while a turntable is drawn; returns the way back.
  X.hideRing = function (app) {
    var sm = app._sculptManager;
    if (!sm || sm.postRender.__off) return function () {};
    var own = Object.prototype.hasOwnProperty.call(sm, 'postRender'), was = sm.postRender;
    var off = function () {};
    off.__off = true;
    sm.postRender = off;
    return function () { if (own) sm.postRender = was; else delete sm.postRender; };
  };

  X.capturePreview = function () {
    var app = X.app();
    var canvas = document.getElementById('canvas');
    if (!app || !canvas || !canvas.width || !canvas.height) return null;
    var gl = app._gl;
    if (gl && gl.isContextLost && gl.isContextLost()) return null;
    try {
      app._drawFullScene = true;
      app.applyRender();
    } catch (err) {
      return null;
    }
    var url = canvas.toDataURL('image/png');
    return looksBlank(canvas) ? null : url;
  };

  function looksBlank(src) {
    var c = document.createElement('canvas');
    c.width = c.height = 24;
    var g = c.getContext('2d');
    g.drawImage(src, 0, 0, 24, 24);
    var d = g.getImageData(0, 0, 24, 24).data;
    for (var i = 4; i < d.length; i += 4) {
      if (Math.abs(d[i] - d[0]) + Math.abs(d[i + 1] - d[1]) + Math.abs(d[i + 2] - d[2]) > 12) return false;
    }
    return true;
  }

  // Notes over the canvas, one per channel, so the budget warning cannot replace the recovery
  // offer (whose buttons are the only way out of it). sticky keeps a note until replaced or
  // an action is clicked.
  var stack = null, notes = {};
  X.notify = function (text, kind, actions, sticky, channel) {
    channel = channel || 'main';
    if (!stack) {
      stack = document.createElement('div');
      stack.className = 'sgx-notes';
      document.body.appendChild(stack);
    }
    var n = notes[channel];
    if (!n) {
      n = notes[channel] = { el: document.createElement('div'), timer: null };
      n.el.setAttribute('role', 'status');
      stack.appendChild(n.el);
    }
    clearTimeout(n.timer);
    n.el.className = 'sgx-note sgx-' + (kind || 'info');
    n.el.textContent = '';
    var span = document.createElement('span');
    span.textContent = text;
    n.el.appendChild(span);
    (actions || []).forEach(function (a) {
      var b = document.createElement('button');
      b.type = 'button';
      b.textContent = a.label;
      b.addEventListener('click', function () { X.hideNote(channel); a.fn(); });
      n.el.appendChild(b);
    });
    n.el.hidden = false;
    if (!sticky) n.timer = setTimeout(function () { X.hideNote(channel); }, 6000);
    return n.el;
  };
  X.hideNote = function (channel) {
    var n = notes[channel || 'main'];
    if (!n) return;
    clearTimeout(n.timer);
    n.el.hidden = true;
  };

  X.saveFailed = function (message) {
    var m = String(message || '');
    // The platform shows its own dialog for these two.
    if (/newer version|trash/i.test(m)) return;
    X.notify('Saving did not work' + (m ? ' (' + m + ')' : '') +
      '. Your work is still here and is kept on this computer. Try Save again in a minute.', 'error', null, true, 'save');
  };
  X.on('saved', function () { X.hideNote('save'); });
  X.on('loaded', function (info) { if (!info || !info.data) X.applyTail(null); });

  // Ctrl+Z with Shift reached the bundle as plain undo, and the bundle reads only Ctrl, so on a Mac
  // Cmd+Z did nothing. Capture runs before its window listener.
  window.addEventListener('keydown', function (e) {
    if (!(e.ctrlKey || e.metaKey) || (e.key || '').toLowerCase() !== 'z') return;
    if (!e.shiftKey && e.ctrlKey) return;
    var tag = e.target && e.target.tagName;
    if (tag === 'INPUT' || tag === 'TEXTAREA') return;
    var gui = X.gui();
    if (!gui || !gui._ctrlStates) return;
    e.preventDefault();
    e.stopImmediatePropagation();
    if (e.shiftKey) gui._ctrlStates.onRedo();
    else gui._ctrlStates.onUndo();
  }, true);

  function setAccept() {
    var input = document.getElementById('fileopen');
    if (input) input.setAttribute('accept', '.obj,.sgl,.stl,.ply,.glb,.gltf');
  }
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', setAccept);
  else setAccept();
})();
