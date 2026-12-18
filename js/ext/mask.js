// Lasso and box mask (spec 337 C4). The mask lives in the third material channel (1 is free,
// 0 is masked), so it saves already. A shape drawn on screen masks every vertex of the picked
// meshes that projects inside it and faces the camera, or every one with "Through" on.
(function () {
  'use strict';

  // Ray casting against the polygon [x0, y0, x1, y1, ...].
  function inside(poly, x, y) {
    var hit = false;
    for (var i = 0, j = poly.length - 2; i < poly.length; j = i, i += 2) {
      var yi = poly[i + 1], yj = poly[j + 1];
      if ((yi > y) !== (yj > y) && x < (poly[j] - poly[i]) * (y - yi) / (yj - yi) + poly[i]) hit = !hit;
    }
    return hit;
  }

  // Projects with the camera's world-to-screen matrix times the mesh matrix, the way
  // Camera.project does, then flips y because the screen counts down from the top.
  function select(mesh, w2s, camPos, height, poly, through) {
    var m = mesh.getMatrix(), v = mesh.getVertices(), nrm = mesh.getNormals(), n = mesh.getNbVertices();
    var a = mul(w2s, m);
    var minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;
    for (var p = 0; p < poly.length; p += 2) {
      minX = Math.min(minX, poly[p]); maxX = Math.max(maxX, poly[p]);
      minY = Math.min(minY, poly[p + 1]); maxY = Math.max(maxY, poly[p + 1]);
    }
    var ids = [];
    for (var i = 0; i < n; i++) {
      var x = v[3 * i], y = v[3 * i + 1], z = v[3 * i + 2];
      var w = a[3] * x + a[7] * y + a[11] * z + a[15];
      var sx = (a[0] * x + a[4] * y + a[8] * z + a[12]) / w;
      var sy = height - (a[1] * x + a[5] * y + a[9] * z + a[13]) / w;
      if (sx < minX || sx > maxX || sy < minY || sy > maxY || !inside(poly, sx, sy)) continue;
      if (!through) {
        var nx = nrm[3 * i], ny = nrm[3 * i + 1], nz = nrm[3 * i + 2];
        var wx = m[0] * nx + m[4] * ny + m[8] * nz, wy = m[1] * nx + m[5] * ny + m[9] * nz, wz = m[2] * nx + m[6] * ny + m[10] * nz;
        var px = m[0] * x + m[4] * y + m[8] * z + m[12], py = m[1] * x + m[5] * y + m[9] * z + m[13], pz = m[2] * x + m[6] * y + m[10] * z + m[14];
        if (wx * (camPos[0] - px) + wy * (camPos[1] - py) + wz * (camPos[2] - pz) <= 0) continue;
      }
      ids.push(i);
    }
    return ids;
  }

  function mul(a, b) {
    var o = new Float64Array(16);
    for (var c = 0; c < 4; c++) {
      for (var r = 0; r < 4; r++) {
        o[4 * c + r] = a[r] * b[4 * c] + a[4 + r] * b[4 * c + 1] + a[8 + r] * b[4 * c + 2] + a[12 + r] * b[4 * c + 3];
      }
    }
    return o;
  }

  var M = { inside: inside, select: select, mul: mul };
  if (typeof module !== 'undefined' && module.exports) { module.exports = M; return; }

  var X = window.sculptExt;
  var mode = null, through = false, overlay, ctx, row, lassoBtn, boxBtn, throughBtn;

  // One undo step for all the picked meshes: each state after the first is squashed into it.
  function apply(poly, unmask) {
    var app = X.app();
    if (!app) return;
    var cam = app.getCamera(), w2s = cam.computeWorldToScreenMatrix(), camPos = cam.computePosition();
    var sm = app.getStateManager(), first = true, any = false;
    app.getSelectedMeshes().forEach(function (mesh) {
      var ids = select(mesh, w2s, camPos, cam._height, poly, through);
      if (!ids.length) return;
      sm.pushStateColorAndMaterial(mesh);
      if (!first) sm._undos[sm._curUndoIndex].squash = true;
      first = false;
      sm.pushVertices(ids);
      var mat = mesh.getMaterials(), val = unmask ? 1 : 0;
      for (var i = 0; i < ids.length; i++) mat[3 * ids[i] + 2] = val;
      mesh.updateDuplicateColorsAndMaterials();
      mesh.updateDrawArrays();
      if (mesh.isDynamic) mesh.updateBuffers();
      else { mesh.updateColorBuffer(); mesh.updateMaterialBuffer(); }
      any = true;
    });
    if (any) app.render();
    else X.notify('Nothing was inside the shape you drew.', 'info', null, false, 'mask');
  }

  function toScreen(e) {
    var app = X.app();
    return [app._pixelRatio * (e.pageX - app._canvasOffsetLeft), app._pixelRatio * (e.pageY - app._canvasOffsetTop)];
  }

  function buildOverlay() {
    overlay = document.createElement('canvas');
    overlay.className = 'sgx-lasso';
    overlay.hidden = true;
    ctx = overlay.getContext('2d');
    var pts = null, start = null, css = null;
    overlay.addEventListener('pointerdown', function (e) {
      if (e.button !== 0) return;
      e.preventDefault();
      overlay.setPointerCapture(e.pointerId);
      pts = [toScreen(e)];
      start = [e.clientX, e.clientY];
      css = [[e.clientX, e.clientY]];
    });
    overlay.addEventListener('pointermove', function (e) {
      if (!pts) return;
      var s = toScreen(e);
      if (mode === 'box') { pts = [pts[0], s]; css = [css[0], [e.clientX, e.clientY]]; }
      else { pts.push(s); css.push([e.clientX, e.clientY]); }
      draw(css, e.shiftKey);
    });
    function finish(e) {
      if (!pts) return;
      var poly = [];
      if (mode === 'box') {
        var a = pts[0], b = pts[pts.length - 1];
        poly = [a[0], a[1], b[0], a[1], b[0], b[1], a[0], b[1]];
      } else pts.forEach(function (p) { poly.push(p[0], p[1]); });
      var big = Math.abs(e.clientX - start[0]) + Math.abs(e.clientY - start[1]) > 4 || poly.length > 8;
      pts = null;
      ctx.clearRect(0, 0, overlay.width, overlay.height);
      if (big && poly.length >= 6) apply(poly, e.shiftKey);
    }
    overlay.addEventListener('pointerup', finish);
    overlay.addEventListener('pointercancel', function () { pts = null; ctx.clearRect(0, 0, overlay.width, overlay.height); });
    document.body.appendChild(overlay);
  }

  function draw(css, unmask) {
    var r = overlay.getBoundingClientRect();
    ctx.clearRect(0, 0, overlay.width, overlay.height);
    ctx.beginPath();
    if (mode === 'box') {
      var a = css[0], b = css[css.length - 1];
      ctx.rect(a[0] - r.left, a[1] - r.top, b[0] - a[0], b[1] - a[1]);
    } else {
      css.forEach(function (p, i) { ctx[i ? 'lineTo' : 'moveTo'](p[0] - r.left, p[1] - r.top); });
      ctx.closePath();
    }
    ctx.fillStyle = unmask ? 'rgba(255,255,255,0.15)' : 'rgba(40,40,40,0.25)';
    ctx.fill();
    ctx.setLineDash([6, 4]);
    ctx.lineWidth = 2;
    ctx.strokeStyle = unmask ? '#fff' : '#ffcc33';
    ctx.stroke();
  }

  function placeOverlay() {
    var c = document.getElementById('canvas');
    if (!c || !overlay) return;
    var r = c.getBoundingClientRect();
    overlay.style.left = r.left + 'px';
    overlay.style.top = r.top + 'px';
    overlay.style.width = r.width + 'px';
    overlay.style.height = r.height + 'px';
    if (overlay.width !== Math.round(r.width) || overlay.height !== Math.round(r.height)) {
      overlay.width = Math.round(r.width);
      overlay.height = Math.round(r.height);
    }
  }

  function setMode(m) {
    mode = mode === m ? null : m;
    overlay.hidden = !mode;
    if (mode) placeOverlay();
    X.ui.setPressed(lassoBtn, mode === 'lasso');
    X.ui.setPressed(boxBtn, mode === 'box');
  }

  function maskTool() {
    var sm = X.ui.manager();
    return sm && sm.getTool(X.ui.T.MASKING);
  }

  function build() {
    buildOverlay();
    var ui = X.ui;
    row = ui.h('div', 'sgx-ctx');
    lassoBtn = ui.button('sgx-toggle sgx-wide', 'M12 4c5 0 8 2 8 5s-4 5-8 5-8-2-8-5 3-5 8-5zM6 13c-1 3 0 6 3 7', 'Lasso');
    lassoBtn.title = 'Draw around a part to mask it. Hold Shift to unmask.';
    boxBtn = ui.button('sgx-toggle sgx-wide', 'M4 6h16v12H4z', 'Box');
    boxBtn.title = 'Drag a box to mask what is inside. Hold Shift to unmask.';
    throughBtn = ui.button('sgx-toggle sgx-wide', 'M4 12h16M8 8l-4 4 4 4M16 8l4 4-4 4', 'Through');
    throughBtn.title = 'Also mask the back, the parts you cannot see';
    lassoBtn.addEventListener('click', function () { setMode('lasso'); });
    boxBtn.addEventListener('click', function () { setMode('box'); });
    throughBtn.addEventListener('click', function () { through = !through; ui.setPressed(throughBtn, through); });
    ui.setPressed(lassoBtn, false); ui.setPressed(boxBtn, false); ui.setPressed(throughBtn, false);
    var invert = ui.button('sgx-wide', 'M12 3a9 9 0 1 0 .01 0M12 3v18', 'Invert');
    invert.title = 'Swap masked and free';
    invert.addEventListener('click', function () { var t = maskTool(); if (t) t.invert(); });
    var clear = ui.button('sgx-wide', 'M5 5l14 14M19 5L5 19', 'Clear');
    clear.title = 'Remove the whole mask';
    clear.addEventListener('click', function () { var t = maskTool(); if (t) t.clear(); });
    [lassoBtn, boxBtn, throughBtn, invert, clear].forEach(function (b) { row.appendChild(b); });
    ui.slots.tool.appendChild(row);

    window.addEventListener('keydown', function (e) {
      if (e.keyCode === 27 && mode) { setMode(mode); e.stopImmediatePropagation(); }
    }, true);
  }

  X.on('tick', function () {
    if (!row) return;
    var sm = X.ui.manager(), on = !!sm && sm.getToolIndex() === X.ui.T.MASKING;
    X.ui.show(row, on);
    if (!on && mode) setMode(mode);
    if (mode) placeOverlay();
  });
  window.addEventListener('resize', placeOverlay);
  X.ui.whenReady(build);
  X.mask = { apply: apply, select: select };
})();
