// Sculpt layers (spec 342 G). A shape with layers keeps its base positions B and, per layer, an
// offset D and a strength w; what the bundle draws and sculpts is always V = B + sum of w D (a
// hidden layer counts as w = 0). The bundle's tools move V as they always have. After a stroke the
// vertices it touched (its undo state's own list) are worked back into the selected layer, and the
// same happens after that stroke is undone or redone. Undo runs strictly last-in-first-out, and every
// strength, eye, add and merge is its own undo step, so when a stroke is undone the strengths are
// the ones it was made with. Anything that changes the vertex count leaves the layers aside; they
// come back only if V still equals B + sum w D when the count does (undo of a subdivide), and are
// otherwise already in the shape.
(function () {
  'use strict';

  var MAX = 8;

  function weight(L) { return L.on ? L.w : 0; }

  function newLayer(n, name) {
    return { name: name, w: 1, on: true, D: new Float32Array(3 * n), mark: new Uint8Array(n), ids: [] };
  }

  function copyLayer(L) {
    return { name: L.name, w: L.w, on: L.on, D: L.D.slice(), mark: L.mark.slice(), ids: L.ids.slice() };
  }

  function makeStack(V, n) {
    return { N: n, B: new Float32Array(V.subarray(0, 3 * n)), layers: [], sel: -1 };
  }

  function touch(L, i) {
    if (!L.mark[i]) { L.mark[i] = 1; L.ids.push(i); }
  }

  // The layers other than k that move anything, with their strengths.
  function others(st, k) {
    var out = [];
    for (var j = 0; j < st.layers.length; j++) {
      var w = weight(st.layers[j]);
      if (j !== k && w) out.push(st.layers[j].D, w);
    }
    return out;
  }

  // Works the current V at ids back into layer k (or into B for k = -1).
  function absorb(st, V, ids, k) {
    var L = k >= 0 ? st.layers[k] : null, wk = L ? weight(L) : 1;
    if (L && !wk) return false;
    var B = st.B, ot = others(st, k), m = ot.length;
    for (var p = 0; p < ids.length; p++) {
      var i = ids[p], o = 3 * i;
      for (var c = 0; c < 3; c++) {
        var s = 0;
        for (var j = 0; j < m; j += 2) s += ot[j + 1] * ot[j][o + c];
        if (L) L.D[o + c] = (V[o + c] - B[o + c] - s) / wk;
        else B[o + c] = V[o + c] - s;
      }
      if (L) touch(L, i);
    }
    return true;
  }

  // V = B + sum w D at ids.
  function compose(st, V, ids) {
    var B = st.B, ot = others(st, -1), m = ot.length;
    for (var p = 0; p < ids.length; p++) {
      var o = 3 * ids[p];
      for (var c = 0; c < 3; c++) {
        var s = B[o + c];
        for (var j = 0; j < m; j += 2) s += ot[j + 1] * ot[j][o + c];
        V[o + c] = s;
      }
    }
  }

  function residual(st, V) {
    var B = st.B, ot = others(st, -1), m = ot.length, worst = 0;
    for (var o = 0; o < 3 * st.N; o++) {
      var s = B[o];
      for (var j = 0; j < m; j += 2) s += ot[j + 1] * ot[j][o];
      var e = Math.abs(V[o] - s) / (1 + Math.abs(V[o]));
      if (e > worst) worst = e;
    }
    return worst;
  }

  // Structural edits return a new stack and leave the old one as it was, so undo can put it back.
  function withLayers(st, layers, sel, B) {
    return { N: st.N, B: B || st.B, layers: layers, sel: sel };
  }

  function addLayer(st, name) {
    var layers = st.layers.concat([newLayer(st.N, name)]);
    return withLayers(st, layers, layers.length - 1);
  }

  function deleteLayer(st, k, V) {
    var layers = st.layers.slice();
    layers.splice(k, 1);
    var out = withLayers(st, layers, Math.min(st.sel, layers.length - 1));
    // the shape keeps nothing of a deleted layer, so V follows
    compose(out, V, st.layers[k].ids);
    return out;
  }

  // Layer k into the one under it, keeping V: into B when it is the lowest, or when the one under it
  // is off (nothing can be scaled into a layer at 0).
  function mergeDown(st, k) {
    var L = st.layers[k], wk = weight(L);
    var layers = st.layers.slice(), B = st.B;
    var under = k > 0 ? st.layers[k - 1] : null, wu = under ? weight(under) : 0;
    if (under && wu) {
      var U = copyLayer(under), f = wk / wu;
      for (var p = 0; p < L.ids.length; p++) {
        var i = L.ids[p], o = 3 * i;
        U.D[o] += f * L.D[o]; U.D[o + 1] += f * L.D[o + 1]; U.D[o + 2] += f * L.D[o + 2];
        touch(U, i);
      }
      layers[k - 1] = U;
    } else {
      B = st.B.slice();
      for (var q = 0; q < L.ids.length; q++) {
        var oo = 3 * L.ids[q];
        B[oo] += wk * L.D[oo]; B[oo + 1] += wk * L.D[oo + 1]; B[oo + 2] += wk * L.D[oo + 2];
      }
    }
    layers.splice(k, 1);
    return withLayers(st, layers, Math.max(-1, k - 1), B);
  }

  function mergeAll(st, V) {
    return withLayers(st, [], -1, new Float32Array(V.subarray(0, 3 * st.N)));
  }

  // ---- save ----

  function toB64(arr) {
    var b = new Uint8Array(arr.buffer, arr.byteOffset, arr.byteLength), s = '';
    for (var i = 0; i < b.length; i += 0x8000) s += String.fromCharCode.apply(null, b.subarray(i, i + 0x8000));
    return btoa(s);
  }

  function fromB64(s, Type) {
    var bin = atob(s), b = new Uint8Array(bin.length);
    for (var i = 0; i < bin.length; i++) b[i] = bin.charCodeAt(i);
    return new Type(b.buffer);
  }

  // Only the vertices a layer moves are stored; B is not stored, it is V - sum w D on load.
  // A load reorders vertices (the bundle's Mesh.optimize, run by init, sorts them for the GPU
  // cache), so a layer cannot be saved by vertex number. It is saved by the exact position of each
  // vertex it moves; a load copies positions bit for bit, so they are found again in the new order.
  // A 32-bit hash of a point's three float bit patterns; a lookup still compares the bits exactly,
  // so two points sharing a hash cannot be mixed up. String keys took 1.3 s on a 300k shape.
  function key(u, i) {
    var h = Math.imul(u[3 * i] ^ Math.imul(u[3 * i + 1], 0x9e3779b1) ^ Math.imul(u[3 * i + 2], 0x85ebca77), 0xc2b2ae3d);
    return (h ^ (h >>> 15)) >>> 0;
  }

  function positionIndex(V, n) {
    var u = new Uint32Array(V.buffer, V.byteOffset, 3 * n), map = new Map();
    for (var i = 0; i < n; i++) {
      var k = key(u, i), had = map.get(k);
      if (had === undefined) map.set(k, i);
      else if (typeof had === 'number') map.set(k, [had, i]);
      else had.push(i);
    }
    return { map: map, u: u };
  }

  function samePoint(a, i, b, j) {
    return a[3 * i] === b[3 * j] && a[3 * i + 1] === b[3 * j + 1] && a[3 * i + 2] === b[3 * j + 2];
  }

  function saveStack(st, V) {
    return {
      n: st.N, sel: st.sel,
      layers: st.layers.map(function (L) {
        var ids = [];
        for (var p = 0; p < L.ids.length; p++) {
          var o = 3 * L.ids[p];
          if (L.D[o] || L.D[o + 1] || L.D[o + 2]) ids.push(L.ids[p]);
        }
        var pos = new Float32Array(3 * ids.length), big = 0, q;
        for (q = 0; q < ids.length; q++) {
          pos.set(V.subarray(3 * ids[q], 3 * ids[q] + 3), 3 * q);
          for (var c = 0; c < 3; c++) big = Math.max(big, Math.abs(L.D[3 * ids[q] + c]));
        }
        // Offsets as 16-bit steps of the layer's largest move: positions have to be exact, offsets
        // do not (B is rebuilt from what loads), and this kept a 3-layer 300k save under +40 percent.
        var scale = big / 32767 || 1, d = new Int16Array(3 * ids.length);
        for (q = 0; q < ids.length; q++) {
          for (var k = 0; k < 3; k++) d[3 * q + k] = Math.round(L.D[3 * ids[q] + k] / scale);
        }
        return { name: L.name, w: L.w, on: L.on, p: toB64(pos), d: toB64(d), s: scale };
      })
    };
  }

  // Where each saved vertex is now, or null when the shape does not hold them (another shape, or a
  // changed one). Points that sit on the same spot are handed out in turn.
  function locate(saved, V, n, index) {
    if (saved.n !== n) return null;
    var out = [], missing = 0, total = 0, map = index.map, mu = index.u;
    saved.layers.forEach(function (s) {
      var pos = fromB64(s.p, Float32Array), u = new Uint32Array(pos.buffer), used = new Map(), at = [];
      if (fromB64(s.d, Int16Array).length !== pos.length) throw new Error('layer data does not match');
      for (var q = 0; q < pos.length / 3; q++) {
        var k = key(u, q), hit = map.get(k), found = -1;
        if (typeof hit === 'number') {
          if (samePoint(mu, hit, u, q)) found = hit;
        } else if (hit) {
          // points on the very same spot are handed out in turn
          var c = used.get(k) || 0, seen = 0;
          for (var h = 0; h < hit.length && found < 0; h++) {
            if (samePoint(mu, hit[h], u, q) && seen++ === c % hit.length) found = hit[h];
          }
          if (found < 0) for (var h2 = 0; h2 < hit.length && found < 0; h2++) if (samePoint(mu, hit[h2], u, q)) found = hit[h2];
          used.set(k, c + 1);
        }
        if (found < 0) missing++;
        at.push(found);
      }
      total += at.length;
      out.push(at);
    });
    return missing > 0.01 * total ? null : out;
  }

  function loadStack(saved, V, n, where) {
    var st = { N: n, B: null, layers: [], sel: -1 };
    saved.layers.forEach(function (s, li) {
      var L = newLayer(n, String(s.name || 'Layer').slice(0, 40));
      L.w = Math.max(0, Math.min(1.5, +s.w || 0));
      L.on = s.on !== false;
      var d = fromB64(s.d, Int16Array), sc = +s.s || 0, at = where[li];
      for (var q = 0; q < at.length; q++) {
        if (at[q] < 0) continue;
        var o = 3 * at[q];
        L.D[o] = d[3 * q] * sc; L.D[o + 1] = d[3 * q + 1] * sc; L.D[o + 2] = d[3 * q + 2] * sc;
        touch(L, at[q]);
      }
      st.layers.push(L);
    });
    st.B = new Float32Array(V.subarray(0, 3 * n));
    var ot = others(st, -1);
    for (var o = 0; o < 3 * n; o++) for (var j = 0; j < ot.length; j += 2) st.B[o] -= ot[j + 1] * ot[j][o];
    st.sel = Math.max(-1, Math.min(st.layers.length - 1, saved.sel | 0));
    return st;
  }

  var M = {
    weight: weight, newLayer: newLayer, makeStack: makeStack, absorb: absorb, compose: compose, residual: residual,
    addLayer: addLayer, deleteLayer: deleteLayer, mergeDown: mergeDown, mergeAll: mergeAll,
    saveStack: saveStack, loadStack: loadStack, locate: locate, positionIndex: positionIndex, MAX: MAX
  };
  if (typeof module !== 'undefined' && module.exports && typeof window === 'undefined') { module.exports = M; return; }

  var X = window.sculptExt;
  if (!X) return;
  var app = function () { return X.app(); };

  // ---- which stack a mesh has, if its layers are in play ----

  function stackOf(mesh) {
    var st = mesh && mesh._sgxLayers;
    if (!st) return null;
    if (mesh.getNbVertices() !== st.N) { st.away = true; return null; }
    if (st.away) {
      st.away = false;
      if (st.layers.length && residual(st, mesh.getVertices()) > 1e-5) {
        mesh._sgxLayers = null;
        X.notify('The layers went into the shape when its detail changed.', 'info', null, false, 'layers');
        return null;
      }
    }
    return st;
  }
  function hasLayers(mesh) { var st = stackOf(mesh); return !!(st && st.layers.length); }

  var ids = new WeakMap(), nextId = 1;
  function uid(mesh) {
    if (!ids.has(mesh)) ids.set(mesh, nextId++);
    return ids.get(mesh);
  }

  function refresh(mesh, ids) {
    if (!ids.length) return;
    mesh.updateGeometry(mesh.getFacesFromVertices(ids), ids);
    mesh.updateGeometryBuffers();
    app().render();
  }

  // ---- strokes and their undo ----

  // The stroke in progress stays queued until release: settling it on a tick mid-stroke stored the
  // vertices touched so far and dropped the rest (Mac pass 15a).
  var pending = [], active = null;

  function absorbState(s) {
    var t = s._sgx, st = stackOf(t.mesh);
    if (!st) return;
    var k = t.layer ? st.layers.indexOf(t.layer) : -1;
    if (t.layer && k < 0) return;
    absorb(st, t.mesh.getVertices(), s._idVertState, k);
  }

  function settle() {
    var list = pending;
    pending = active && list.indexOf(active) >= 0 ? [active] : [];
    list.forEach(function (s) { if (s !== active) absorbState(s); });
  }

  function tag(s, t) {
    s._sgx = t;
    var undo = s.undo, createRedo = s.createRedo;
    s.undo = function () {
      settle();
      undo.call(this);
      absorbState(this);
    };
    if (createRedo) s.createRedo = function () { return tag(createRedo.call(this), t); };
    return s;
  }

  var stroking = false;
  function install() {
    var a = app(), sm = a && a.getStateManager(), sc = a && a.getSculptManager();
    if (!a || !sm || !sc || sm._sgxLayers) return;
    sm._sgxLayers = true;
    var push = sm.pushStateGeometry;
    sm.pushStateGeometry = function (mesh) {
      settle();
      var r = push.apply(this, arguments);
      var st = !mesh.isDynamic && stackOf(mesh);
      if (st && st.layers.length) {
        var s = this.getCurrentState();
        if (s && s._idVertState) {
          tag(s, { mesh: mesh, layer: st.sel >= 0 ? st.layers[st.sel] : null });
          pending.push(s);
          if (stroking) active = s;
        }
      }
      return r;
    };
    var start = sc.start, end = sc.end, refused = false;
    sc.start = function () {
      active = null;
      settle();
      var mesh = a.getMesh(), st = stackOf(mesh);
      var L = st && st.sel >= 0 ? st.layers[st.sel] : null;
      // Only a shaping stroke on this shape is refused: a click on another shape still picks it,
      // and Paint, Mask and Transform do not move vertices.
      var tool = sc.getToolIndex(), p = a.getPicking();
      if (L && !weight(L) && tool !== 8 && tool !== 10 && tool !== 12 &&
          p.intersectionMouseMeshes() && p.getMesh() === mesh) {
        X.notify('This layer is turned off. Turn it up to sculpt on it.', 'info', null, false, 'layers');
        refused = true;
        return false;
      }
      stroking = true;
      try { return start.apply(this, arguments); } finally { stroking = false; }
    };
    sc.end = function () {
      var r = end.apply(this, arguments);
      active = null;
      settle();
      return r;
    };
    // a refused stroke would otherwise turn the view, as a press beside the shape does
    var down = a.onDeviceDown;
    a.onDeviceDown = function () {
      refused = false;
      var r = down.apply(this, arguments);
      if (refused) { this._action = 0; refused = false; }
      return r;
    };
  }

  // ---- custom undo steps ----

  function setStack(mesh, st) {
    mesh._sgxLayers = st;
    if (st) st.away = true;
    sync();
  }

  function pushSwap(mesh, before, after, ids) {
    a().getStateManager().pushStateCustom(function () {
      setStack(mesh, before);
      if (before && ids) { compose(before, mesh.getVertices(), ids); refresh(mesh, ids); }
    }, function () {
      setStack(mesh, after);
      if (after && ids) { compose(after, mesh.getVertices(), ids); refresh(mesh, ids); }
    });
  }
  function a() { return app(); }

  function setLayer(mesh, L, w, on) {
    settle();
    var st = stackOf(mesh);
    if (!st) return;
    L.w = w;
    L.on = on;
    compose(st, mesh.getVertices(), L.ids);
    refresh(mesh, L.ids);
  }

  function pushWeight(mesh, L, w0, on0) {
    var w1 = L.w, on1 = L.on;
    if (w0 === w1 && on0 === on1) return;
    a().getStateManager().pushStateCustom(
      function () { setLayer(mesh, L, w0, on0); sync(); },
      function () { setLayer(mesh, L, w1, on1); sync(); });
  }

  // ---- what the panel and other tools call ----

  function current() {
    var m = a() && a().getMesh();
    return m ? { mesh: m, st: stackOf(m) } : null;
  }

  function add() {
    var c = current();
    if (!c) return;
    if (c.mesh.isDynamic) return;
    settle();
    // a stack set aside (vertex count changed) is kept as the undo target, so undoing past the
    // change can still bring it back
    var before = c.mesh._sgxLayers || null;
    // with no layers B means nothing (strokes are not worked back into it), so start from the shape
    var base = c.st && c.st.layers.length ? c.st : makeStack(c.mesh.getVertices(), c.mesh.getNbVertices());
    if (base.layers.length >= MAX) return;
    var used = {}, n = 1;
    base.layers.forEach(function (L) { used[L.name] = 1; });
    while (used['Layer ' + n]) n++;
    var after = addLayer(base, 'Layer ' + n);
    setStack(c.mesh, after);
    pushSwap(c.mesh, before, after, null);
  }

  function remove(k) {
    var c = current();
    if (!c || !c.st) return;
    settle();
    var V = c.mesh.getVertices(), L = c.st.layers[k], after = deleteLayer(c.st, k, V);
    c.mesh._sgxLayers = after;
    refresh(c.mesh, L.ids);
    pushSwap(c.mesh, c.st, after, L.ids);
    sync();
  }

  function mergeDownAt(k) {
    var c = current();
    if (!c || !c.st) return;
    var L = c.st.layers[k];
    if (!weight(L)) {
      X.notify('This layer is turned off, so merging it would add nothing. Turn it up first, or delete it.', 'info', null, false, 'layers');
      return;
    }
    settle();
    var after = mergeDown(c.st, k);
    setStack(c.mesh, after);
    pushSwap(c.mesh, c.st, after, null);
  }

  function mergeEverything(mesh) {
    var st = stackOf(mesh);
    if (!st || !st.layers.length) return;
    settle();
    var after = mergeAll(st, mesh.getVertices());
    setStack(mesh, after);
    pushSwap(mesh, st, after, null);
  }

  // Anything that changes a shape's vertex count asks first. Undo brings the layers back either way
  // (a replaced shape returns with them; a subdivided one gets its old count back), so the question
  // is for the student, not for the data.
  var passing = false;
  function guard(meshes, go) {
    if (passing) return true;
    var hit = (meshes || []).filter(hasLayers);
    if (!hit.length) return true;
    X.notify('This merges your layers into the shape first. Merge and go on?', 'info', [
      { label: 'Merge and go on', fn: function () {
        passing = true;
        try { go(); } finally { passing = false; }
      } },
      { label: 'Cancel', fn: function () {} }
    ], true, 'layers');
    return false;
  }

  function selected() {
    var A = a();
    var list = A.getSelectedMeshes ? A.getSelectedMeshes().slice() : [];
    if (A.getMesh() && list.indexOf(A.getMesh()) < 0) list.push(A.getMesh());
    return list;
  }

  // The bundle's buttons are bound when its panel is built, so they are caught on the way in.
  var BUTTONS = { 'Subdivide': 1, 'Reverse': 1, 'Remesh': 1, 'Merge': 1 };
  function catchButtons() {
    document.addEventListener('click', function (e) {
      if (passing) return;
      var b = e.target && e.target.closest && e.target.closest('button');
      if (!b || b.closest('.sgx-panel, .sgx-bar, .sgx-notes, .sgx-layers')) return;
      if (!BUTTONS[(b.textContent || '').trim()] || !a()) return;
      if (guard(selected(), function () { b.click(); })) return;
      e.preventDefault();
      e.stopImmediatePropagation();
    }, true);
  }

  function wrapTopology() {
    var g = X.gui(), topo = g && g._ctrlTopology;
    if (!topo || topo._sgxLayers) return;
    topo._sgxLayers = true;
    var dyn = topo._ctrlDynamic;
    if (dyn && dyn.callback) {
      var cb = dyn.callback;
      dyn.callback = function (on) {
        var m = a().getMesh();
        if (on && m && !m.isDynamic && !guard([m], function () { dyn.setValue(true); })) {
          dyn.setValue(false, true);
          return;
        }
        return cb.apply(this, arguments);
      };
    }
    var res = topo._ctrlResolution;
    if (res && res.callback) {
      var rcb = res.callback;
      res.callback = function (v) {
        // the bundle sets this slider itself when another shape is picked, so the level shown
        // before the drag is read from the shape, not remembered
        var m = a().getMesh(), now = m && m._meshes ? m._sel + 1 : 1;
        if (v !== now && !guard([m], function () { res.setValue(v); })) {
          res.setValue(now, true);
          return;
        }
        return rcb.apply(this, arguments);
      };
    }
  }

  // ---- panel ----

  var panel, openBtn, list, addBtn, mergeAllBtn, drawn = '';

  function svgEye(on) {
    return '<svg viewBox="0 0 24 24" width="18" height="18" aria-hidden="true"><path d="' +
      (on ? 'M2 12s4-7 10-7 10 7 10 7-4 7-10 7S2 12 2 12zM12 9a3 3 0 1 0 .01 0'
        : 'M2 12s4-7 10-7 10 7 10 7-4 7-10 7S2 12 2 12zM4 4l16 16') + '"/></svg>';
  }

  function row(mesh, st, k) {
    var L = k >= 0 ? st.layers[k] : null;
    var r = X.ui.h('div', 'sgx-layer' + ((st ? st.sel : -1) === k ? ' sgx-on' : ''));
    var pick = X.ui.h('button', 'sgx-layer-name');
    pick.type = 'button';
    pick.textContent = L ? L.name : 'Base';
    pick.title = L ? 'Sculpt on ' + L.name + '. Double-click to rename.' : 'Sculpt on the shape itself';
    pick.addEventListener('click', function () {
      var s = stackOf(mesh);
      if (s) { s.sel = k; sync(); }
    });
    r.appendChild(pick);
    if (!L) return r;
    pick.addEventListener('dblclick', function () {
      var input = X.ui.h('input', 'sgx-layer-edit');
      input.type = 'text';
      input.maxLength = 40;
      input.value = L.name;
      var done = false;
      function finish(keep) {
        if (done) return;
        done = true;
        var name = input.value.trim();
        if (keep && name) L.name = name;
        sync(true);
      }
      input.addEventListener('keydown', function (e) {
        if (e.key === 'Enter') finish(true);
        else if (e.key === 'Escape') finish(false);
      });
      input.addEventListener('blur', function () { finish(true); });
      r.replaceChild(input, pick);
      input.focus();
      input.select();
    });
    var eye = X.ui.h('button', 'sgx-small sgx-eye', svgEye(L.on));
    eye.type = 'button';
    eye.title = L.on ? 'Hide this layer' : 'Show this layer';
    eye.addEventListener('click', function () {
      var w0 = L.w, on0 = L.on;
      setLayer(mesh, L, L.w, !L.on);
      pushWeight(mesh, L, w0, on0);
      sync(true);
    });
    r.appendChild(eye);
    var range = X.ui.h('input', 'sgx-layer-w');
    range.type = 'range';
    range.min = 0; range.max = 150; range.step = 1;
    range.value = Math.round(L.w * 100);
    range.title = 'How strong this layer is: 100 is as sculpted, 0 is gone, 150 is half again as much';
    var val = X.ui.h('span', 'sgx-layer-v');
    val.textContent = Math.round(L.w * 100) + '%';
    var w0 = null, frame = 0;
    range.addEventListener('input', function () {
      if (w0 === null) w0 = L.w;
      // a click on the track lands a few off; the round strengths are what students aim for
      var v = +range.value;
      [0, 50, 100, 150].forEach(function (t) { if (Math.abs(v - t) <= 4) v = t; });
      range.value = v;
      var w = v / 100;
      val.textContent = range.value + '%';
      if (frame) return;
      // one update per frame while dragging
      frame = requestAnimationFrame(function () { frame = 0; setLayer(mesh, L, w, L.on); });
    });
    range.addEventListener('change', function () {
      if (frame) { cancelAnimationFrame(frame); frame = 0; }
      setLayer(mesh, L, range.value / 100, L.on);
      if (w0 !== null) pushWeight(mesh, L, w0, L.on);
      w0 = null;
      range.blur();
    });
    r.appendChild(range);
    r.appendChild(val);
    var down = X.ui.h('button', 'sgx-small', '<svg viewBox="0 0 24 24" width="16" height="16" aria-hidden="true"><path d="M12 4v14M6 12l6 6 6-6"/></svg>');
    down.type = 'button';
    down.title = k > 0 ? 'Merge down into ' + st.layers[k - 1].name : 'Merge down into Base';
    down.addEventListener('click', function () { mergeDownAt(k); });
    r.appendChild(down);
    var del = X.ui.h('button', 'sgx-small', '<svg viewBox="0 0 24 24" width="16" height="16" aria-hidden="true"><path d="M6 6l12 12M18 6L6 18"/></svg>');
    del.type = 'button';
    del.title = 'Delete this layer (what it moved goes away)';
    del.addEventListener('click', function () { remove(k); });
    r.appendChild(del);
    return r;
  }

  // Redrawn only when what it shows changed, so a slider being dragged is not replaced under the pointer.
  function sync(force) {
    if (!panel || panel.hidden) return;
    var c = current(), st = c && c.st;
    var key = !c ? 'none' : [uid(c.mesh), c.mesh.isDynamic, st ? st.sel : -1,
      st ? st.layers.map(function (L) { return L.name + '|' + L.on + '|' + L.w; }).join(',') : ''].join('/');
    if (!force && key === drawn) return;
    drawn = key;
    list.textContent = '';
    if (!c) {
      list.appendChild(X.ui.h('div', 'sgx-help', 'Click a shape to see its layers.'));
    } else {
      for (var k = st ? st.layers.length - 1 : -1; k >= 0; k--) list.appendChild(row(c.mesh, st, k));
      list.appendChild(row(c.mesh, st, -1));
    }
    var dyn = c && c.mesh.isDynamic, full = st && st.layers.length >= MAX;
    addBtn.disabled = !c || dyn || full;
    addBtn.title = dyn ? 'Layers do not work with Dynamic topology. Turn it off in the Topology panel first.'
      : full ? 'A shape can have up to ' + MAX + ' layers' : 'A new layer on top. What you sculpt goes on it.';
    mergeAllBtn.disabled = !(st && st.layers.length);
  }

  function buildPanel() {
    openBtn = X.ui.button('sgx-toggle sgx-wide', 'M12 3l9 5-9 5-9-5zM3 12l9 5 9-5M3 16l9 5 9-5', 'Layers');
    openBtn.title = 'Sculpt on layers you can turn up, down or off';
    openBtn.addEventListener('click', function () { toggle(); });
    X.ui.slots.shapes.appendChild(openBtn);

    panel = X.ui.h('div', 'sgx-panel sgx-layers');
    panel.hidden = true;
    var title = X.ui.h('div', 'sgx-section-title');
    title.textContent = 'Layers';
    panel.appendChild(title);
    var help = X.ui.h('div', 'sgx-help');
    help.textContent = 'What you sculpt goes on the layer you picked. Slide a layer to turn it up or down.';
    panel.appendChild(help);
    list = X.ui.h('div', 'sgx-layer-list');
    panel.appendChild(list);
    var grid = X.ui.h('div', 'sgx-grid2');
    addBtn = X.shapes.textButton('Add layer', null, add);
    mergeAllBtn = X.shapes.textButton('Merge all', 'Puts every layer into the shape and removes the layers',
      function () { var c = current(); if (c) mergeEverything(c.mesh); });
    grid.appendChild(addBtn);
    grid.appendChild(mergeAllBtn);
    panel.appendChild(grid);
    panel.addEventListener('keydown', function (e) { e.stopPropagation(); });
    document.body.appendChild(panel);
  }

  function toggle(on) {
    panel.hidden = on === undefined ? !panel.hidden : !on;
    X.ui.setPressed(openBtn, !panel.hidden);
    if (!panel.hidden) {
      if (X.shapes && X.shapes.toggle) X.shapes.toggle(false);
      place();
      sync(true);
    }
  }

  function place() {
    var bar = X.ui.bar(), r = bar.getBoundingClientRect(), b = openBtn.getBoundingClientRect();
    panel.style.left = (r.right + 8) + 'px';
    // A note under the panel covered Merge all (recheck 15e): the panel ends above any note it
    // overlaps, and scrolls if that leaves too little room.
    var limit = window.innerHeight - 8, pr = panel.getBoundingClientRect();
    Array.prototype.forEach.call(document.querySelectorAll('.sgx-notes > :not([hidden])'), function (n) {
      var nr = n.getBoundingClientRect();
      if (nr.height && nr.left < pr.right && nr.right > pr.left) limit = Math.min(limit, nr.top - 8);
    });
    panel.style.maxHeight = '';
    var top = Math.max(8, Math.min(b.top, limit - panel.offsetHeight));
    panel.style.top = top + 'px';
    panel.style.maxHeight = Math.max(120, limit - top) + 'px';
  }

  X.ui.whenReady(function () { buildPanel(); catchButtons(); });
  X.on('gui', function () { install(); wrapTopology(); });
  X.on('tick', function () {
    settle();
    if (panel && !panel.hidden) { place(); sync(); }
  });

  X.addTail('layers', {
    save: function () {
      settle();
      var out = [];
      (a() ? a().getMeshes() : []).forEach(function (m) {
        var st = stackOf(m);
        if (st && st.layers.length) out.push(saveStack(st, m.getVertices()));
      });
      return out.length ? { v: 2, meshes: out } : null;
    },
    load: function (v) {
      pending = [];
      // v1 saved vertex numbers, which a load reorders; only dev test projects have it
      if (!v || v.v !== 2 || !Array.isArray(v.meshes) || !a()) return;
      var free = a().getMeshes().slice(), lost = 0, maps = new Map();
      v.meshes.forEach(function (s) {
        var found = null;
        for (var i = 0; i < free.length && !found; i++) {
          var m = free[i], n = m.getNbVertices();
          if (n !== s.n) continue;
          if (!maps.has(m)) maps.set(m, positionIndex(m.getVertices(), n));
          try {
            var where = locate(s, m.getVertices(), n, maps.get(m));
            if (where) found = { m: m, st: loadStack(s, m.getVertices(), n, where) };
          } catch (err) { console.error('[sculptgl ext] layers', err); }
        }
        if (!found) { lost++; return; }
        found.m._sgxLayers = found.st;
        free.splice(free.indexOf(found.m), 1);
      });
      if (lost) X.notify('The layers of ' + (lost === 1 ? 'one shape' : lost + ' shapes') +
        ' could not be opened, so that shape opens without them.', 'info', null, false, 'layers');
      sync(true);
    }
  });

  X.layers = {
    setWeight: function (k, w, on) {
      var c = current();
      if (!c || !c.st || !c.st.layers[k]) return;
      var L = c.st.layers[k], w0 = L.w, on0 = L.on;
      setLayer(c.mesh, L, w, on === undefined ? L.on : on);
      pushWeight(c.mesh, L, w0, on0);
      sync(true);
    },
    select: function (k) { var c = current(); if (c && c.st) { c.st.sel = k; sync(true); } },
    guard: guard, has: hasLayers, stackOf: stackOf, add: add, remove: remove, mergeDown: mergeDownAt,
    mergeAll: mergeEverything, settle: settle, toggle: function (on) { if (panel) toggle(on); }, model: M
  };
})();
