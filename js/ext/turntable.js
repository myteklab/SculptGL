// Spin GIF (spec 337 D4): 36 frames of the sculpt turning once, saved to the student's Assets.
// The meshes turn, not the camera, like a real turntable: about the upright axis through the
// middle of the scene, lit from the same side the whole way round. Their matrices are put back
// exactly afterward, and nothing is pushed on the undo stack. The camera is framed on the whole
// turn for the recording (X.frameTurn) and put back too.
(function () {
  'use strict';

  var FRAMES = 36, SIZE = 360, DELAY = 70;

  // L * m with L = T(c) R_y(a) T(-c), on the bundle's column-major 4x4 matrices.
  function spun(m, c, a) {
    var cs = Math.cos(a), sn = Math.sin(a), out = new Array(16);
    for (var j = 0; j < 4; j++) {
      var w = m[4 * j + 3], x = m[4 * j] - c[0] * w, z = m[4 * j + 2] - c[2] * w;
      out[4 * j] = cs * x + sn * z + c[0] * w;
      out[4 * j + 1] = m[4 * j + 1];
      out[4 * j + 2] = -sn * x + cs * z + c[2] * w;
      out[4 * j + 3] = w;
    }
    return out;
  }

  if (typeof window === 'undefined') { module.exports = { spun: spun, FRAMES: FRAMES }; return; }

  var X = window.sculptExt, ui = X.ui, busy = false, gifLib = null;

  function loadGif() {
    if (window.GIF) return Promise.resolve(window.GIF);
    if (!gifLib) {
      gifLib = new Promise(function (resolve, reject) {
        var s = document.createElement('script');
        s.src = 'vendor/gif/gif.js';
        s.onload = function () { window.GIF ? resolve(window.GIF) : reject(new Error('no GIF')); };
        s.onerror = function () { gifLib = null; reject(new Error('gif.js did not load')); };
        document.head.appendChild(s);
      });
    }
    return gifLib;
  }

  function stamp() {
    var d = new Date(), two = function (n) { return (n < 10 ? '0' : '') + n; };
    return d.getFullYear() + '-' + two(d.getMonth() + 1) + '-' + two(d.getDate()) + '-' + two(d.getHours()) + two(d.getMinutes());
  }

  function setMatrix(mesh, v) {
    var m = mesh.getMatrix();
    for (var i = 0; i < 16; i++) m[i] = v[i];
  }

  function save(blob) {
    var name = 'spin-' + stamp() + '.gif', h = X.hooks || {};
    if (!h.uploadAsset) {
      var a = document.createElement('a');
      a.href = URL.createObjectURL(blob);
      a.download = name;
      document.body.appendChild(a);
      a.click();
      a.remove();
      X.hideNote('turntable');
      return;
    }
    X.notify('Saving ' + name + ' to your Assets...', 'info', null, true, 'turntable');
    h.uploadAsset(blob, name, 'image/gif', false).then(function (file) {
      X.notify('Saved ' + file.name + ' to your Assets.', 'info', null, false, 'turntable');
    }, function (err) {
      X.notify((err && err.message) || 'The GIF did not save. Try again in a moment.', 'error', null, false, 'turntable');
    });
  }

  function record() {
    var a = X.app();
    if (busy || !a || !a.getMeshes().length) return;
    var canvas = document.getElementById('canvas');
    if (!canvas || !canvas.width || !canvas.height) return;
    busy = true;
    var meshes = a.getMeshes().slice();
    var saved = meshes.map(function (m) { return Array.prototype.slice.call(m.getMatrix(), 0, 16); });
    var b = [Infinity, Infinity, Infinity, -Infinity, -Infinity, -Infinity];
    meshes.forEach(function (m) {
      var w = m.computeWorldBound();
      for (var k = 0; k < 3; k++) { b[k] = Math.min(b[k], w[k]); b[k + 3] = Math.max(b[k + 3], w[k + 3]); }
    });
    var center = [(b[0] + b[3]) / 2, (b[1] + b[4]) / 2, (b[2] + b[5]) / 2];
    var side = Math.min(canvas.width, canvas.height);
    var frame = document.createElement('canvas');
    frame.width = frame.height = SIZE;
    var g = frame.getContext('2d');
    // A stroke now would land on a turned mesh, so the view takes no input while it records.
    var shield = ui.h('div', 'sgx-shield');
    document.body.appendChild(shield);
    var camBack = X.frameTurn(a, meshes), ringBack = X.hideRing(a), restored = false;
    function restore() {
      if (restored) return;
      restored = true;
      meshes.forEach(function (m, k) { setMatrix(m, saved[k]); });
      ringBack();
      camBack();
      shield.remove();
      a.render();
    }
    function fail(err) {
      console.error('[sculptgl ext] spin gif', err);
      restore();
      busy = false;
      X.notify('The spin GIF did not work. Try again in a moment.', 'error', null, false, 'turntable');
    }
    X.notify('Making a spin GIF...', 'info', null, true, 'turntable');
    loadGif().then(function (GIF) {
      var gif = new GIF({ workers: 2, quality: 10, width: SIZE, height: SIZE, workerScript: 'vendor/gif/gif.worker.js' });
      var i = 0;
      function step() {
        try {
          meshes.forEach(function (m, k) { setMatrix(m, spun(saved[k], center, 2 * Math.PI * i / FRAMES)); });
          // Drawn now and read in the same task, the way core.js takes the save's picture.
          a._drawFullScene = true;
          a.applyRender();
          g.drawImage(canvas, (canvas.width - side) / 2, (canvas.height - side) / 2, side, side, 0, 0, SIZE, SIZE);
          gif.addFrame(frame, { copy: true, delay: DELAY });
        } catch (err) { fail(err); return; }
        i++;
        if (i < FRAMES) {
          X.notify('Making a spin GIF... ' + Math.round(50 * i / FRAMES) + '%', 'info', null, true, 'turntable');
          setTimeout(step, 0);
          return;
        }
        restore();
        gif.on('progress', function (p) {
          X.notify('Making a spin GIF... ' + Math.round(50 + 50 * p) + '%', 'info', null, true, 'turntable');
        });
        gif.on('finished', function (blob) { busy = false; save(blob); });
        gif.on('abort', function () { busy = false; X.hideNote('turntable'); });
        gif.render();
      }
      step();
    }, fail);
  }

  ui.whenReady(function () {
    var btn = ui.button('sgx-tool', 'M12 5c4.4 0 8 1.8 8 4s-3.6 4-8 4-8-1.8-8-4M4 9v6c0 2.2 3.6 4 8 4s8-1.8 8-4V9M9 20l3-1-1-3', 'Make a spin GIF');
    btn.title = 'Make a GIF of your sculpt turning around once, saved to your Assets';
    btn.addEventListener('click', record);
    ui.slots.pad.appendChild(btn);
  });

  X.turntable = { record: record, spun: spun };
})();
