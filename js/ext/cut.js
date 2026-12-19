// Lasso cut and line slice (spec 342 E). What is drawn on the screen becomes a solid that goes
// straight back from the view: a prism in an orthographic view, a frustum from the eye in a
// perspective one, built in the camera's frame with Manifold's extrude and cut out of each
// shape the way Join and Cut are (shapes.js). A line becomes the plane through it and the eye.
(function () {
  'use strict';

  var SENTINEL = -1;

  // Douglas-Peucker on the drawn path, then thinned to at most max points: a 2 s lasso is a few
  // hundred pointer moves, and every point is a side of the solid Manifold has to cut with.
  function simplify(poly, eps, max) {
    var n = poly.length / 2;
    if (n <= 3) return poly.slice();
    // A lasso ends back where it started, so first to last is no segment at all: the loop is
    // split at its point farthest from the start and each half simplified on its own.
    var keep = new Uint8Array(n), mid = 0, best = -1;
    for (var f = 1; f < n; f++) {
      var df = Math.hypot(poly[2 * f] - poly[0], poly[2 * f + 1] - poly[1]);
      if (df > best) { best = df; mid = f; }
    }
    keep[0] = keep[mid] = keep[n - 1] = 1;
    var stack = [[0, mid], [mid, n - 1]];
    while (stack.length) {
      var s = stack.pop(), a = s[0], b = s[1], ax = poly[2 * a], ay = poly[2 * a + 1];
      var dx = poly[2 * b] - ax, dy = poly[2 * b + 1] - ay, len = Math.hypot(dx, dy), far = -1, at = -1;
      for (var i = a + 1; i < b; i++) {
        var px = poly[2 * i] - ax, py = poly[2 * i + 1] - ay;
        var d = len > 1e-9 ? Math.abs(dx * py - dy * px) / len : Math.hypot(px, py);
        if (d > far) { far = d; at = i; }
      }
      if (far > eps) { keep[at] = 1; stack.push([a, at], [at, b]); }
    }
    var out = [];
    for (var k = 0; k < n; k++) if (keep[k]) out.push(poly[2 * k], poly[2 * k + 1]);
    if (out.length / 2 > max) {
      var step = out.length / 2 / max, thin = [];
      for (var q = 0; q < max; q++) { var j = Math.floor(q * step); thin.push(out[2 * j], out[2 * j + 1]); }
      out = thin;
    }
    // the end of a lasso comes back near its start; a second point on top of the first is a zero edge
    var m = out.length;
    if (m > 6 && Math.hypot(out[m - 2] - out[0], out[m - 1] - out[1]) < eps) out.length = m - 2;
    return out;
  }

  // view: the camera's world-to-eye matrix (column-major, rigid). The eye looks down -z.
  function toEye(v, p) {
    return [
      v[0] * p[0] + v[4] * p[1] + v[8] * p[2] + v[12],
      v[1] * p[0] + v[5] * p[1] + v[9] * p[2] + v[13],
      v[2] * p[0] + v[6] * p[1] + v[10] * p[2] + v[14]
    ];
  }

  // Perspective when the near and far points under one screen corner line up with the eye; in an
  // orthographic view they sit one behind the other instead. The bundle's matrices are float32.
  function isPerspective(cam) {
    var v = cam.view, a = toEye(v, cam.unproject(0, 0, 0)), b = toEye(v, cam.unproject(0, 0, 0.5));
    var c = Math.hypot(a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]);
    return c < 1e-3 * Math.hypot(a[0], a[1], a[2]) * Math.hypot(b[0], b[1], b[2]);
  }

  // The depths, along the view, that hold everything in the box b, with room either side.
  function depthRange(view, b, persp) {
    var c = [(b[0] + b[3]) / 2, (b[1] + b[4]) / 2, (b[2] + b[5]) / 2];
    var r = 0.5 * Math.hypot(b[3] - b[0], b[4] - b[1], b[5] - b[2]) || 1;
    var dc = -toEye(view, c)[2];
    var d0 = dc - 1.2 * r, d1 = dc + 1.2 * r;
    if (persp) d0 = Math.max(d0, 0.01 * r);
    if (d1 <= d0) d1 = d0 + 2.4 * r;
    return [d0, d1];
  }

  // The drawn polygon (canvas pixels, y down) as the cross-section at depth d0, in eye x and
  // minus eye y (the frame below flips y and z together, so it is a rotation, not a mirror),
  // and the matrix that takes extrude space (z from 0 to d1 - d0) back to the world.
  function prism(cam, poly, range, persp) {
    var v = cam.view, d0 = range[0], d1 = range[1], pts = [];
    for (var i = 0; i < poly.length; i += 2) {
      var e = toEye(v, cam.unproject(poly[i], poly[i + 1], 0));
      var k = persp ? d0 / -e[2] : 1;
      pts.push({ x: e[0] * k, y: -e[1] * k });
    }
    var q = [-v[12], -v[13], -d0 - v[14]];
    var matrix = [
      v[0], v[4], v[8], 0,
      -v[1], -v[5], -v[9], 0,
      -v[2], -v[6], -v[10], 0,
      v[0] * q[0] + v[1] * q[1] + v[2] * q[2],
      v[4] * q[0] + v[5] * q[1] + v[6] * q[2],
      v[8] * q[0] + v[9] * q[1] + v[10] * q[2], 1
    ];
    return { points: pts, height: d1 - d0, scaleTop: persp ? d1 / d0 : 1, matrix: matrix };
  }

  // The point under screen (x, y) at eye depth d, in the world.
  function atDepth(cam, x, y, d, persp) {
    var v = cam.view, e = toEye(v, cam.unproject(x, y, 0)), k = persp ? d / -e[2] : 1;
    var q = [e[0] * k - v[12], e[1] * k - v[13], -d - v[14]];
    return [v[0] * q[0] + v[1] * q[1] + v[2] * q[2], v[4] * q[0] + v[5] * q[1] + v[6] * q[2], v[8] * q[0] + v[9] * q[1] + v[10] * q[2]];
  }

  var SNAP = Math.tan(4 * Math.PI / 180);

  // The plane a line drawn on the screen cuts: through the line where it crosses the shapes
  // (eye depth d) and along the view direction, not through the eye. Through the eye, a level
  // line in perspective cut a plane tipped toward the camera (Mac pass 13a: a 7 degree slope
  // on what was meant to be a flat bottom). A line within 4 degrees of level is level, and when
  // the screen's level is the world's (no roll) it cuts flat in the world; one within 4 degrees
  // of upright is upright. normal . p = offset.
  function linePlane(cam, a, b, d, persp) {
    var v = cam.view, dx = b[0] - a[0], dy = b[1] - a[1];
    if (!(Math.hypot(dx, dy) > 0)) return null;
    var level = Math.abs(dy) <= SNAP * Math.abs(dx), upright = Math.abs(dx) <= SNAP * Math.abs(dy);
    // snapped about the middle of the line, so it stays where it was drawn
    if (level) { var my = (a[1] + b[1]) / 2; a = [a[0], my]; b = [b[0], my]; }
    else if (upright) { var mx = (a[0] + b[0]) / 2; a = [mx, a[1]]; b = [mx, b[1]]; }
    var mid = atDepth(cam, (a[0] + b[0]) / 2, (a[1] + b[1]) / 2, d, persp), n;
    // the screen's x axis in the world is the view's first row; level when it has no height
    if (level && Math.abs(v[4]) < 1e-3) n = [0, 1, 0];
    else {
      var p1 = atDepth(cam, a[0], a[1], d, persp), p2 = atDepth(cam, b[0], b[1], d, persp);
      var u = [p2[0] - p1[0], p2[1] - p1[1], p2[2] - p1[2]], f = [-v[2], -v[6], -v[10]];
      n = [u[1] * f[2] - u[2] * f[1], u[2] * f[0] - u[0] * f[2], u[0] * f[1] - u[1] * f[0]];
      var l = Math.hypot(n[0], n[1], n[2]);
      if (!(l > 0)) return null;
      n = [n[0] / l, n[1] / l, n[2] / l];
    }
    return { normal: n, offset: n[0] * mid[0] + n[1] * mid[1] + n[2] * mid[2] };
  }

  function solidOf(w, made, ps) {
    var cs = new w.CrossSection([ps.points], 'NonZero');
    made.push(cs);
    // Vectors go to Manifold as objects: its arrays check fails for arrays from another realm.
    var ex = w.Manifold.extrude(cs, ps.height, 0, 0, { x: ps.scaleTop, y: ps.scaleTop });
    made.push(ex);
    var placed = ex.transform(ps.matrix);
    made.push(placed);
    // Nine properties like a shape's, with a color no paint can have, so the cut faces can
    // be told apart afterward and given the color next to them (fillCap).
    var m = placed.getMesh(), n = m.vertProperties.length / 3, props = new Float32Array(9 * n).fill(SENTINEL);
    for (var i = 0; i < n; i++) props.set(m.vertProperties.subarray(3 * i, 3 * i + 3), 9 * i);
    var mesh = new w.Mesh({ numProp: 9, vertProperties: props, triVerts: m.triVerts });
    var out = new w.Manifold(mesh);
    made.push(out);
    return out;
  }

  // Faces the cutter made carry the sentinel. Each such point takes the average color and
  // material of its neighbors that have one, spreading in from the rim (a Manifold cap has
  // no inside points, so this is one or two passes).
  function fillCap(data) {
    var col = data.colors, mat = data.materials, f = data.faces, n = col.length / 3;
    var open = new Uint8Array(n), left = 0;
    for (var i = 0; i < n; i++) if (col[3 * i] === SENTINEL) { open[i] = 1; left++; }
    if (!left) return data;
    var pass = 0;
    while (left && pass++ < 64) {
      var sum = new Float32Array(6 * n), cnt = new Uint32Array(n), any = false;
      for (var t = 0; t < f.length; t += 4) {
        var c = f[t + 3] === 4294967295 ? 3 : 4;
        for (var a = 0; a < c; a++) {
          var p = f[t + a];
          if (!open[p]) continue;
          for (var b = 0; b < c; b++) {
            var o = f[t + b];
            if (open[o]) continue;
            for (var k = 0; k < 3; k++) { sum[6 * p + k] += col[3 * o + k]; sum[6 * p + 3 + k] += mat[3 * o + k]; }
            cnt[p]++;
          }
        }
      }
      for (var j = 0; j < n; j++) {
        if (!open[j] || !cnt[j]) continue;
        for (var q = 0; q < 3; q++) { col[3 * j + q] = sum[6 * j + q] / cnt[j]; mat[3 * j + q] = sum[6 * j + 3 + q] / cnt[j]; }
        open[j] = 0; left--; any = true;
      }
      if (!any) break;
    }
    // a shape with nothing painted next to the cut at all: plain clay, unmasked
    for (var r = 0; r < n; r++) {
      if (!open[r]) continue;
      col[3 * r] = col[3 * r + 1] = col[3 * r + 2] = 1;
      mat[3 * r] = 0.18; mat[3 * r + 1] = 0.08; mat[3 * r + 2] = 1;
    }
    return data;
  }

  // One shape against the cutter. Returns the pieces to put in its place, or a reason not to.
  // solid: the shape; cutter: the drawn solid, or null with a plane for a line.
  function cutOne(solid, op, cutter, plane) {
    var vol = solid.volume(), tiny = 1e-3 * vol, made = [], out;
    if (plane) {
      var two = solid.splitByPlane({ x: plane.normal[0], y: plane.normal[1], z: plane.normal[2] }, plane.offset);
      made.push(two[0], two[1]);
      var va = two[0].volume(), vb = two[1].volume();
      if (va < tiny || vb < tiny) return { miss: true, made: made };
      if (op === 'split' || op === 'slice') out = [two[0], two[1]];
      else out = [va >= vb ? two[0] : two[1]];
    } else {
      var inside = op === 'away' ? null : solid.intersect(cutter);
      var outside = op === 'keep' ? null : solid.subtract(cutter);
      if (inside) made.push(inside);
      if (outside) made.push(outside);
      var vi = inside ? inside.volume() : vol - outside.volume(), vo = vol - vi;
      if (vi < tiny) return { miss: true, made: made };
      if (op === 'away') {
        if (vo < tiny) return { empty: true, made: made };
        out = [outside];
      } else if (op === 'keep') out = [inside];
      else {
        if (vo < tiny) return { miss: true, made: made };
        out = [inside, outside];
      }
    }
    return { pieces: out, made: made };
  }

  var C = { simplify: simplify, toEye: toEye, isPerspective: isPerspective, depthRange: depthRange, prism: prism,
    linePlane: linePlane, atDepth: atDepth, solidOf: solidOf, fillCap: fillCap, cutOne: cutOne, SENTINEL: SENTINEL };
  if (typeof module !== 'undefined' && module.exports) { module.exports = C; return; }

  // ---- in the app ----

  var X = window.sculptExt;
  var mode = null, overlay, ctx, buttons = {};

  var MODES = {
    away: { line: false, note: 'Draw around the part to cut away. It goes straight through, the way you see it. Esc stops.' },
    keep: { line: false, note: 'Draw around the part to keep. Everything outside it goes. Esc stops.' },
    split: { line: false, note: 'Draw around a part to split it off as its own shape. Esc stops.' },
    slice: { line: true, note: 'Drag a line across the shape to slice it in two. Esc stops.' },
    trim: { line: true, note: 'Drag a line across the shape. The smaller side is trimmed off. Esc stops.' }
  };

  function camera(app) {
    var cam = app.getCamera();
    return { view: cam._view, unproject: function (x, y, z) { return cam.unproject(x, y, z); } };
  }

  function targets(app, poly) {
    var list = app.getSelectedMeshes().slice();
    if (list.length) return list;
    var cx = 0, cy = 0, n = poly.length / 2;
    for (var i = 0; i < poly.length; i += 2) { cx += poly[i] / n; cy += poly[i + 1] / n; }
    var pick = app.getPicking();
    pick.intersectionMouseMeshes(app.getMeshes(), cx, cy);
    return pick.getMesh() ? [pick.getMesh()] : [];
  }

  function run(op, poly) {
    var app = X.app(), S = X.shapes;
    if (!app) return;
    var list = targets(app, poly);
    if (!list.length) {
      X.notify('Draw over a shape, or click the shape first.', 'info', null, false, 'cut');
      return;
    }
    if (X.layers && !X.layers.guard(list, function () { run(op, poly); })) return;
    var cam = camera(app), persp = isPerspective(cam), b = S.bound(list);
    var line = MODES[op].line, plane = null, ps = null;
    if (line) {
      var mid = [(b[0] + b[3]) / 2, (b[1] + b[4]) / 2, (b[2] + b[5]) / 2];
      plane = linePlane(cam, [poly[0], poly[1]], [poly[2], poly[3]], -toEye(cam.view, mid)[2], persp);
      if (!plane) return;
    } else {
      poly = simplify(poly, 2 * (app._pixelRatio || 1), 64);
      if (poly.length < 6) return;
      ps = prism(cam, poly, depthRange(cam.view, b, persp), persp);
    }
    var sym = !line && app.getSculptManager().getSymmetry();
    // Manifold has to index the whole shape before it can cut it, about 6 s for 1.5M faces on a
    // fast laptop (Mac pass 13a), and nothing on this side makes that shorter. Over the size
    // meter's red line the student is told before the wait, not left wondering.
    var faces = 0;
    list.forEach(function (m) { faces += m.getNbFaces(); });
    var red = X.budget ? X.budget.red : 600000;
    X.notify(faces > red ? 'Cutting a heavy shape (' + (faces / 1e6).toFixed(1) + 'M faces). This takes several seconds. Make it lighter first for faster cuts.'
      : 'Cutting...', 'info', null, true, 'cut');
    S.manifold().then(function (w) {
      setTimeout(function () { apply(w, app, op, list, ps, plane, sym); }, 30);
    }, function (err) {
      console.error('[sculptgl ext] manifold', err);
      X.notify('The cutting tool did not load. Check the connection and try again.', 'error', null, false, 'cut');
    });
  }

  function apply(w, app, op, list, ps, plane, sym) {
    var S = X.shapes, made = [], sources = [], results = [], drawn = [], empty = false;
    try {
      var cutter = null;
      if (ps) {
        cutter = solidOf(w, made, ps);
        if (sym) {
          var other = cutter.mirror({ x: 1, y: 0, z: 0 });
          made.push(other);
          cutter = w.Manifold.union([cutter, other]);
          made.push(cutter);
        }
      }
      for (var i = 0; i < list.length; i++) {
        var solid;
        try { solid = S.toSolid(w, list[i], i); } catch (err) { if (err.sgxOpen) { X.hideNote('cut'); return; } throw err; }
        made.push(solid);
        var r = cutOne(solid, op, cutter, plane);
        Array.prototype.push.apply(made, r.made);
        if (r.empty) empty = true;
        if (!r.pieces) continue;
        sources.push(list[i]);
        r.pieces.forEach(function (piece, k) {
          var m = S.makeMesh(fillCap(X.geo.fromManifoldMesh(piece.getMesh())), list[i]);
          if (list[i].sgxName) m.sgxName = list[i].sgxName;
          results.push(m);
          // Split's first piece is the part drawn around: that is the one to move away
          if (op === 'split' && k === 0) drawn.push(m);
        });
      }
      if (!results.length) {
        X.notify(empty ? 'That would cut the whole shape away, so nothing was cut.'
          : plane ? 'The line did not cross the shape.' : 'The shape you drew did not reach the shape.',
          'info', null, false, 'cut');
        return;
      }
      // One undo step brings every cut shape back, the way the bundle's remesh swaps meshes.
      var meshes = app.getMeshes();
      sources.forEach(function (m) { meshes.splice(app.getIndexMesh(m), 1); });
      app.getStateManager().pushStateAddRemove(results, sources);
      results.forEach(function (m) { meshes.push(m); });
      var pick = drawn.length ? drawn : [results[results.length - 1]];
      app.setMesh(pick[pick.length - 1]);
      app._selectMeshes.length = 0;
      pick.forEach(function (m) { app._selectMeshes.push(m); });
      app.render();
      X.notify(op === 'split' || op === 'slice' ? 'Cut in two. Use Transform to move a piece away.' : 'Cut.',
        'info', null, false, 'cut');
    } catch (err) {
      console.error('[sculptgl ext] cut', err);
      X.notify('That cut did not work on this shape.', 'error', null, false, 'cut');
    } finally {
      made.forEach(function (m) { try { m.delete(); } catch (e) { /* already freed */ } });
    }
  }

  // ---- drawing ----

  function toScreen(e) {
    var app = X.app();
    return [app._pixelRatio * (e.pageX - app._canvasOffsetLeft), app._pixelRatio * (e.pageY - app._canvasOffsetTop)];
  }

  function buildOverlay() {
    overlay = document.createElement('canvas');
    overlay.className = 'sgx-lasso';
    overlay.hidden = true;
    ctx = overlay.getContext('2d');
    var pts = null, css = null;
    overlay.addEventListener('pointerdown', function (e) {
      if (e.button !== 0 || !mode) return;
      e.preventDefault();
      try { overlay.setPointerCapture(e.pointerId); } catch (err) { /* not capturable */ }
      pts = [toScreen(e)];
      css = [[e.clientX, e.clientY]];
    });
    overlay.addEventListener('pointermove', function (e) {
      if (!pts) return;
      if (MODES[mode].line) { pts = [pts[0], toScreen(e)]; css = [css[0], [e.clientX, e.clientY]]; }
      else { pts.push(toScreen(e)); css.push([e.clientX, e.clientY]); }
      draw(css);
    });
    overlay.addEventListener('pointerup', function () {
      if (!pts) return;
      var op = mode, line = MODES[op].line, poly = [];
      pts.forEach(function (p) { poly.push(p[0], p[1]); });
      var a = css[0], b = css[css.length - 1], far = 0;
      css.forEach(function (p) { far = Math.max(far, Math.hypot(p[0] - a[0], p[1] - a[1])); });
      pts = null;
      ctx.clearRect(0, 0, overlay.width, overlay.height);
      if (far < 8 || (!line && poly.length < 6)) return;
      setMode(null);
      run(op, line ? [poly[0], poly[1], poly[poly.length - 2], poly[poly.length - 1]] : poly);
    });
    overlay.addEventListener('pointercancel', function () { pts = null; ctx.clearRect(0, 0, overlay.width, overlay.height); });
    document.body.appendChild(overlay);
  }

  function draw(css) {
    var r = overlay.getBoundingClientRect();
    ctx.clearRect(0, 0, overlay.width, overlay.height);
    ctx.beginPath();
    if (MODES[mode].line) {
      // drawn across the whole view: the cut is the whole plane, not the stroke
      var a = css[0], b = css[css.length - 1], dx = b[0] - a[0], dy = b[1] - a[1], l = Math.hypot(dx, dy) || 1, big = r.width + r.height;
      ctx.moveTo(a[0] - r.left - dx / l * big, a[1] - r.top - dy / l * big);
      ctx.lineTo(a[0] - r.left + dx / l * big, a[1] - r.top + dy / l * big);
    } else {
      css.forEach(function (p, i) { ctx[i ? 'lineTo' : 'moveTo'](p[0] - r.left, p[1] - r.top); });
      ctx.closePath();
      ctx.fillStyle = 'rgba(255, 80, 60, 0.18)';
      ctx.fill();
    }
    ctx.setLineDash([6, 4]);
    ctx.lineWidth = 2;
    ctx.strokeStyle = '#ff6a4d';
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
    mode = m && mode !== m ? m : null;
    overlay.hidden = !mode;
    Object.keys(buttons).forEach(function (k) { X.ui.setPressed(buttons[k], mode === k); });
    if (mode) {
      placeOverlay();
      X.notify(MODES[mode].note, 'info', null, true, 'cut');
    } else X.hideNote('cut');
  }

  function build() {
    buildOverlay();
    var grid = X.shapes.section('Cut with a drawing', 'Draw on the view. The cut goes straight through the shape, the way you see it.');
    [['away', 'Cut away', 'Draw around a part and it is cut off, straight through'],
      ['keep', 'Keep inside', 'Draw around the part to keep; the rest is cut off'],
      ['split', 'Split in two', 'Draw around a part and it becomes its own shape'],
      ['slice', 'Slice in two', 'Drag a line across a shape to cut it into two shapes'],
      ['trim', 'Trim with a line', 'Drag a line across a shape; the smaller side is cut off. Good for a flat bottom.']
    ].forEach(function (d) {
      var b = X.shapes.textButton(d[1], d[2], function () { X.shapes.toggle(false); setMode(d[0]); });
      X.ui.setPressed(b, false);
      buttons[d[0]] = b;
      grid.appendChild(b);
    });
    window.addEventListener('keydown', function (e) {
      if (e.keyCode === 27 && mode) { setMode(null); e.stopImmediatePropagation(); }
    }, true);
  }

  X.on('tick', function () { if (mode) placeOverlay(); });
  window.addEventListener('resize', placeOverlay);
  X.ui.whenReady(function () { X.shapes.whenPanel(build); });
  X.cut = { run: run, setMode: setMode };
})();
