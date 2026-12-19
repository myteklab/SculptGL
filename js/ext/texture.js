// Spec 342 H1: Make a texture. The light mesh the exports send (print.js cluster) is unwrapped and
// the sculpt's full-detail vertex colors are baked into an image laid on it, so a light export
// keeps sharp paint. No library: xatlas took 14 s to find charts on a 40k ball (spec 342 sec 16d).
// Charts here are faces grouped by the nearest of the six cube directions, split into connected
// pieces and projected flat along their direction, the idea of Blender's cube projection.
(function () {
  var AXES = [[1, 0, 0], [-1, 0, 0], [0, 1, 0], [0, -1, 0], [0, 0, 1], [0, 0, -1]];

  function faceNormals(P, tv) {
    var nf = tv.length / 3, N = new Float32Array(3 * nf);
    for (var f = 0; f < nf; f++) {
      var a = 3 * tv[3 * f], b = 3 * tv[3 * f + 1], c = 3 * tv[3 * f + 2];
      var ux = P[b] - P[a], uy = P[b + 1] - P[a + 1], uz = P[b + 2] - P[a + 2];
      var vx = P[c] - P[a], vy = P[c + 1] - P[a + 1], vz = P[c + 2] - P[a + 2];
      var x = uy * vz - uz * vy, y = uz * vx - ux * vz, z = ux * vy - uy * vx, l = Math.sqrt(x * x + y * y + z * z) || 1;
      N[3 * f] = x / l; N[3 * f + 1] = y / l; N[3 * f + 2] = z / l;
    }
    return N;
  }

  // For each face, the faces across its three edges (-1 on an open edge).
  function adjacency(tv, nv) {
    var nf = tv.length / 3, adj = new Int32Array(3 * nf).fill(-1), open = new Map();
    for (var f = 0; f < nf; f++) {
      for (var e = 0; e < 3; e++) {
        var a = tv[3 * f + e], b = tv[3 * f + (e + 1) % 3], key = a < b ? a * nv + b : b * nv + a;
        var other = open.get(key);
        if (other === undefined) open.set(key, 3 * f + e);
        else { adj[3 * f + e] = (other / 3) | 0; adj[other] = f; open.delete(key); }
      }
    }
    return adj;
  }

  function components(label, adj, nf) {
    var parent = new Int32Array(nf);
    for (var i = 0; i < nf; i++) parent[i] = i;
    var find = function (x) { while (parent[x] !== x) { parent[x] = parent[parent[x]]; x = parent[x]; } return x; };
    for (var f = 0; f < nf; f++) {
      for (var e = 0; e < 3; e++) {
        var g = adj[3 * f + e];
        if (g > f && label[g] === label[f]) { var a = find(f), b = find(g); if (a !== b) parent[a] = b; }
      }
    }
    var id = new Int32Array(nf), map = new Map(), sizes = [];
    for (f = 0; f < nf; f++) {
      var r = find(f), k = map.get(r);
      if (k === undefined) { k = sizes.length; map.set(r, k); sizes.push(0); }
      id[f] = k; sizes[k]++;
    }
    return { id: id, sizes: sizes };
  }

  // Shelf packing of the charts' boxes, tallest first, a tall box turned on its side. The scale
  // (texels per unit) shrinks until everything fits.
  function pack(boxes, S, pad) {
    var area = 0;
    boxes.forEach(function (b) { area += b.w * b.h; });
    var order = boxes.map(function (b, i) { return i; }).sort(function (i, j) {
      return Math.min(boxes[j].w, boxes[j].h) - Math.min(boxes[i].w, boxes[i].h);
    });
    function at(scale) {
      var x = 0, y = 0, shelf = 0, place = new Array(boxes.length);
      for (var k = 0; k < order.length; k++) {
        var b = boxes[order[k]], turn = b.h > b.w;
        var w = Math.ceil((turn ? b.h : b.w) * scale) + 2 * pad, h = Math.ceil((turn ? b.w : b.h) * scale) + 2 * pad;
        if (x + w > S) { x = 0; y += shelf; shelf = 0; }
        if (w > S || y + h > S) return null;
        place[order[k]] = { x: x + pad, y: y + pad, turn: turn };
        x += w; shelf = Math.max(shelf, h);
      }
      return place;
    }
    var scale = Math.sqrt(0.6 * S * S / (area || 1)), place = null;
    for (var tries = 0; tries < 60 && !(place = at(scale)); tries++) scale *= 0.94;
    if (!place) throw new Error('the shape did not fit the texture');
    // Shelves leave gaps, so the first scale that fits is often well under the best: grow it in
    // small steps while it still fits. Bigger pieces are a sharper texture.
    for (var grow = 0; grow < 25; grow++) {
      var more = at(scale * 1.03);
      if (!more) break;
      scale *= 1.03; place = more;
    }
    return { scale: scale, place: place };
  }

  // m: { pos (3 per vertex), tv, nv, normals? } from print.js cluster(). Returns the seam-split
  // mesh: every vertex of a chart is its own, with `from` naming the vertex of m it came from.
  function unwrap(m, S, pad) {
    pad = pad || 3;
    var P = m.pos, tv = m.tv, nf = tv.length / 3, N = faceNormals(P, tv), adj = adjacency(tv, m.nv);
    var label = new Uint8Array(nf);
    for (var f = 0; f < nf; f++) {
      var x = N[3 * f], y = N[3 * f + 1], z = N[3 * f + 2], ax = Math.abs(x), ay = Math.abs(y), az = Math.abs(z);
      label[f] = ax >= ay && ax >= az ? (x < 0 ? 1 : 0) : ay >= az ? (y < 0 ? 3 : 2) : (z < 0 ? 5 : 4);
    }
    // m.tie pairs a quad's two halves (texpaint.js): a quad has one set of texture corners, so both
    // halves go in the same chart.
    var tie = m.tie;
    function tied() { if (tie) for (var t = 0; t < nf; t++) if (tie[t] > t) label[tie[t]] = label[t]; }
    tied();
    // A bumpy sculpt leaves crumbs of a few faces between bigger charts, each costing its padding.
    // A crumb's faces join a neighbor's direction when they still face that way enough to project
    // flat without folding.
    var comp = components(label, adj, nf);
    for (var pass = 0; pass < 3; pass++) {
      var moved = 0;
      for (f = 0; f < nf; f++) {
        if (comp.sizes[comp.id[f]] >= 12) continue;
        var best = -1, bestDot = 0.35;
        for (var e = 0; e < 3; e++) {
          var g = adj[3 * f + e];
          if (g < 0 || label[g] === label[f] || comp.sizes[comp.id[g]] < comp.sizes[comp.id[f]]) continue;
          var A = AXES[label[g]], d = N[3 * f] * A[0] + N[3 * f + 1] * A[1] + N[3 * f + 2] * A[2];
          if (d > bestDot) { bestDot = d; best = label[g]; }
        }
        if (best >= 0) { label[f] = best; moved++; }
      }
      tied();
      comp = components(label, adj, nf);
      if (!moved) break;
    }
    // The two axes each direction projects onto: +-X onto (z, y), +-Y onto (x, z), +-Z onto (x, y).
    var nc = comp.sizes.length, U = [2, 2, 0, 0, 0, 0], V = [1, 1, 2, 2, 1, 1];
    var lo = new Float64Array(2 * nc).fill(Infinity), hi = new Float64Array(2 * nc).fill(-Infinity), cl = new Uint8Array(nc);
    for (f = 0; f < nf; f++) {
      var c = comp.id[f], l = label[f];
      cl[c] = l;
      for (var j = 0; j < 3; j++) {
        var vi = tv[3 * f + j], u = P[3 * vi + U[l]], v = P[3 * vi + V[l]];
        if (u < lo[2 * c]) lo[2 * c] = u;
        if (u > hi[2 * c]) hi[2 * c] = u;
        if (v < lo[2 * c + 1]) lo[2 * c + 1] = v;
        if (v > hi[2 * c + 1]) hi[2 * c + 1] = v;
      }
    }
    var boxes = [];
    for (c = 0; c < nc; c++) boxes.push({ w: Math.max(hi[2 * c] - lo[2 * c], 1e-9), h: Math.max(hi[2 * c + 1] - lo[2 * c + 1], 1e-9) });
    var packed = pack(boxes, S, pad), s = packed.scale;

    var key = new Map(), from = [], uv = [], out = new Uint32Array(tv.length);
    for (f = 0; f < nf; f++) {
      c = comp.id[f]; l = cl[c];
      var pl = packed.place[c];
      for (j = 0; j < 3; j++) {
        vi = tv[3 * f + j];
        var k = c * m.nv + vi, at = key.get(k);
        if (at === undefined) {
          at = from.length;
          key.set(k, at);
          from.push(vi);
          var du = (P[3 * vi + U[l]] - lo[2 * c]) * s, dv = (P[3 * vi + V[l]] - lo[2 * c + 1]) * s;
          var px = pl.turn ? dv : du, py = pl.turn ? du : dv;
          uv.push((pl.x + px) / S, (pl.y + py) / S);
        }
        out[3 * f + j] = at;
      }
    }
    var n = from.length, pos = new Float32Array(3 * n), nor = new Float32Array(3 * n);
    for (var i = 0; i < n; i++) {
      for (k = 0; k < 3; k++) {
        pos[3 * i + k] = P[3 * from[i] + k];
        if (m.normals) nor[3 * i + k] = m.normals[3 * from[i] + k];
      }
    }
    return { pos: pos, normals: m.normals ? nor : null, tv: out, uv: new Float32Array(uv), nv: n, from: new Uint32Array(from), charts: nc, scale: s, size: S, chartOf: comp.id, axisOf: label };
  }

  // A hash grid of the full-detail vertices, so each texel finds the few near it.
  function grid(P, nv, cell) {
    var bits = 1;
    while ((1 << bits) < nv * 2 && bits < 24) bits++;
    var mask = (1 << bits) - 1, cx = new Int32Array(nv), cy = new Int32Array(nv), cz = new Int32Array(nv), h = new Uint32Array(nv);
    var start = new Uint32Array(mask + 2);
    for (var i = 0; i < nv; i++) {
      cx[i] = Math.floor(P[3 * i] / cell); cy[i] = Math.floor(P[3 * i + 1] / cell); cz[i] = Math.floor(P[3 * i + 2] / cell);
      h[i] = hash(cx[i], cy[i], cz[i]) & mask;
      start[h[i] + 1]++;
    }
    for (i = 0; i <= mask; i++) start[i + 1] += start[i];
    var fill = start.slice(0, mask + 1), items = new Uint32Array(nv);
    for (i = 0; i < nv; i++) items[fill[h[i]]++] = i;
    return { cell: cell, mask: mask, start: start, items: items, cx: cx, cy: cy, cz: cz };
  }
  function hash(x, y, z) { return (Math.imul(x, 73856093) ^ Math.imul(y, 19349663) ^ Math.imul(z, 83492791)) >>> 0; }

  function averageEdge(P, tv) {
    var n = Math.min(tv.length / 3, 20000), sum = 0;
    for (var f = 0; f < n; f++) {
      var a = 3 * tv[3 * f], b = 3 * tv[3 * f + 1];
      sum += Math.sqrt((P[a] - P[b]) * (P[a] - P[b]) + (P[a + 1] - P[b + 1]) * (P[a + 1] - P[b + 1]) + (P[a + 2] - P[b + 2]) * (P[a + 2] - P[b + 2]));
    }
    return n ? sum / n : 1;
  }

  // Colors of the full-detail vertices near p, weighted by closeness, from those that face the
  // same way as the light triangle: across a thin part (a lip, an ear) the other side is near too.
  function sample(G, high, hn, px, py, pz, nx, ny, nz, r, out) {
    for (var grow = 0; grow < 3; grow++, r *= 2) {
      var R = Math.ceil(r / G.cell), ix = Math.floor(px / G.cell), iy = Math.floor(py / G.cell), iz = Math.floor(pz / G.cell);
      var r2 = r * r, soft = 0.01 * r2, wr = 0, wg = 0, wb = 0, ws = 0;
      for (var x = ix - R; x <= ix + R; x++) for (var y = iy - R; y <= iy + R; y++) for (var z = iz - R; z <= iz + R; z++) {
        var b = hash(x, y, z) & G.mask;
        for (var k = G.start[b]; k < G.start[b + 1]; k++) {
          var i = G.items[k];
          if (G.cx[i] !== x || G.cy[i] !== y || G.cz[i] !== z) continue;
          if (hn[3 * i] * nx + hn[3 * i + 1] * ny + hn[3 * i + 2] * nz < 0) continue;
          var dx = high.pos[3 * i] - px, dy = high.pos[3 * i + 1] - py, dz = high.pos[3 * i + 2] - pz, d2 = dx * dx + dy * dy + dz * dz;
          if (d2 > r2) continue;
          var w = 1 / (d2 + soft);
          wr += w * high.colors[3 * i]; wg += w * high.colors[3 * i + 1]; wb += w * high.colors[3 * i + 2]; ws += w;
        }
      }
      if (ws > 0) { out[0] = wr / ws; out[1] = wg / ws; out[2] = wb / ws; return true; }
    }
    return false;
  }

  // low: unwrap()'s result; high: print.js merge() of the sculpt at full detail (pos, tv, colors
  // in 0..1 as on screen, nv). Returns RGBA rows, top row first, as a canvas and glTF read them.
  function bake(low, high, lowColors) {
    var S = low.size, rgba = new Uint8ClampedArray(4 * S * S), filled = new Uint8Array(S * S);
    var hn = new Float32Array(3 * high.nv), N = faceNormals(high.pos, high.tv);
    for (var f = 0; f < high.tv.length / 3; f++) {
      for (var j = 0; j < 3; j++) { var v = 3 * high.tv[3 * f + j]; hn[v] += N[3 * f]; hn[v + 1] += N[3 * f + 1]; hn[v + 2] += N[3 * f + 2]; }
    }
    var r = Math.max(1.2 * averageEdge(high.pos, high.tv), 0.75 / low.scale), G = grid(high.pos, high.nv, r);
    var LN = faceNormals(low.pos, low.tv), col = [0, 0, 0], U = low.uv, P = low.pos;
    for (f = 0; f < low.tv.length / 3; f++) {
      var a = low.tv[3 * f], b = low.tv[3 * f + 1], c = low.tv[3 * f + 2];
      var ax = U[2 * a] * S, ay = U[2 * a + 1] * S, bx = U[2 * b] * S, by = U[2 * b + 1] * S, cx = U[2 * c] * S, cy = U[2 * c + 1] * S;
      var area = (bx - ax) * (cy - ay) - (cx - ax) * (by - ay);
      if (Math.abs(area) < 1e-12) continue;
      var x0 = Math.max(0, Math.floor(Math.min(ax, bx, cx))), x1 = Math.min(S - 1, Math.ceil(Math.max(ax, bx, cx)));
      var y0 = Math.max(0, Math.floor(Math.min(ay, by, cy))), y1 = Math.min(S - 1, Math.ceil(Math.max(ay, by, cy)));
      for (var y = y0; y <= y1; y++) {
        for (var x = x0; x <= x1; x++) {
          var qx = x + 0.5, qy = y + 0.5;
          var wa = ((bx - qx) * (cy - qy) - (cx - qx) * (by - qy)) / area;
          var wb = ((cx - qx) * (ay - qy) - (ax - qx) * (cy - qy)) / area;
          var wc = 1 - wa - wb;
          if (wa < -1e-6 || wb < -1e-6 || wc < -1e-6) continue;
          var px = wa * P[3 * a] + wb * P[3 * b] + wc * P[3 * c];
          var py = wa * P[3 * a + 1] + wb * P[3 * b + 1] + wc * P[3 * c + 1];
          var pz = wa * P[3 * a + 2] + wb * P[3 * b + 2] + wc * P[3 * c + 2];
          if (!sample(G, high, hn, px, py, pz, LN[3 * f], LN[3 * f + 1], LN[3 * f + 2], r, col)) {
            var A = low.from[a], B = low.from[b], C = low.from[c];
            for (var k = 0; k < 3; k++) col[k] = lowColors ? wa * lowColors[3 * A + k] + wb * lowColors[3 * B + k] + wc * lowColors[3 * C + k] : 1;
          }
          var o = y * S + x;
          rgba[4 * o] = col[0] * 255 + 0.5; rgba[4 * o + 1] = col[1] * 255 + 0.5; rgba[4 * o + 2] = col[2] * 255 + 0.5; rgba[4 * o + 3] = 255;
          filled[o] = 1;
        }
      }
    }
    dilate(rgba, filled, S, 4);
    // The space between pieces takes the average color: left black, the GPU's smaller copies of
    // the image would blend it into the pieces' edges and draw dark seams on a model seen from afar.
    var sum = [0, 0, 0], n = 0;
    for (var i = 0; i < S * S; i++) if (filled[i]) { sum[0] += rgba[4 * i]; sum[1] += rgba[4 * i + 1]; sum[2] += rgba[4 * i + 2]; n++; }
    if (n) {
      for (i = 0; i < S * S; i++) {
        if (filled[i]) continue;
        rgba[4 * i] = sum[0] / n; rgba[4 * i + 1] = sum[1] / n; rgba[4 * i + 2] = sum[2] / n; rgba[4 * i + 3] = 255;
      }
    }
    return rgba;
  }

  // Edge texels a triangle only grazes, and the padding around each chart, take their neighbors'
  // colors, so filtering and mipmaps never pull in the empty background along a seam.
  function dilate(rgba, filled, S, passes) {
    for (var p = 0; p < passes; p++) {
      var add = [];
      for (var y = 0; y < S; y++) {
        for (var x = 0; x < S; x++) {
          var o = y * S + x;
          if (filled[o]) continue;
          var r = 0, g = 0, b = 0, n = 0;
          for (var dy = -1; dy <= 1; dy++) for (var dx = -1; dx <= 1; dx++) {
            var X = x + dx, Y = y + dy;
            if (X < 0 || Y < 0 || X >= S || Y >= S) continue;
            var q = Y * S + X;
            if (filled[q] !== 1) continue;
            r += rgba[4 * q]; g += rgba[4 * q + 1]; b += rgba[4 * q + 2]; n++;
          }
          if (n) add.push(o, r / n, g / n, b / n);
        }
      }
      if (!add.length) break;
      for (var i = 0; i < add.length; i += 4) {
        var t = add[i];
        rgba[4 * t] = add[i + 1]; rgba[4 * t + 1] = add[i + 2]; rgba[4 * t + 2] = add[i + 3]; rgba[4 * t + 3] = 255;
        filled[t] = 1;
      }
    }
  }

  var T = { unwrap: unwrap, bake: bake, pack: pack, adjacency: adjacency, faceNormals: faceNormals, dilate: dilate };
  if (typeof window === 'undefined') { module.exports = T; return; }

  // ---- in the app: the Texture section of the Print panel ----

  var X = window.sculptExt;
  var size = 1024, tex = null, busy = false, box, pick, makeBtn, saveBtn, img, status;

  // Every stroke, paint dab, layer change and undo moves the undo history, so the entry it is on
  // (and the shape count) says whether the sculpt is still the one the texture was made from.
  function mark() {
    var a = X.app(), sm = a && a.getStateManager && a.getStateManager();
    if (!sm) return null;
    return { state: sm._undos[sm._curUndoIndex] || null, index: sm._curUndoIndex, count: a.getMeshes().length };
  }
  function same(p, q) { return !!p && !!q && p.state === q.state && p.index === q.index && p.count === q.count; }

  function current() {
    if (!tex) return null;
    return { stale: !same(tex.mark, mark()), mesh: tex.mesh, png: tex.png, size: tex.size };
  }

  function pngOf(rgba, S) {
    var c = document.createElement('canvas');
    c.width = S; c.height = S;
    c.getContext('2d').putImageData(new ImageData(rgba, S, S), 0, 0);
    return new Promise(function (resolve, reject) {
      c.toBlob(function (b) { b ? resolve(b) : reject(new Error('the image did not encode')); }, 'image/png');
    });
  }

  // The light mesh is the one Mesh2Motion gets (print.js sendToMotion, 40,000 triangles).
  function make() {
    if (busy) return Promise.resolve(false);
    var P = X.print.P, now = X.print.partsNow();
    if (!now.parts.length) return Promise.resolve(false);
    busy = true;
    sync();
    X.notify('Making the texture...', 'info', null, true, 'texture');
    var t0 = Date.now(), at = mark(), S = size;
    return new Promise(function (resolve) { setTimeout(resolve, 30); }).then(function () {
      var prep = P.prepare(now.parts, 1), low = P.cluster(prep, 40000), un = unwrap(low, S);
      var high = P.merge(prep), tv = new Uint32Array(high.tv.length), off = 0, k = 0;
      prep.parts.forEach(function (p) { for (var i = 0; i < p.tv.length; i++) tv[k++] = p.tv[i] + off; off += p.nv; });
      high.tv = tv;
      var rgba = bake(un, high, low.colors);
      return pngOf(rgba, S).then(function (blob) {
        return blob.arrayBuffer().then(function (buf) {
          if (tex && tex.url) URL.revokeObjectURL(tex.url);
          tex = {
            mark: at, size: S, png: new Uint8Array(buf), url: URL.createObjectURL(blob), charts: un.charts, tris: un.tv.length / 3,
            mesh: { pos: un.pos, tv: un.tv, nv: un.nv, normals: un.normals, uv: un.uv, colors: new Float32Array(3 * un.nv).fill(1) }
          };
          X.notify('Texture made in ' + ((Date.now() - t0) / 1000).toFixed(1) + ' s. Mesh2Motion and Save as GLB use it now.', 'info', null, false, 'texture');
          return true;
        });
      });
    }).catch(function (err) {
      console.warn('[sculptgl ext] texture', err);
      X.notify('The texture could not be made. ' + ((err && err.message) || ''), 'error', null, false, 'texture');
      return false;
    }).then(function (made) {
      busy = false;
      sync();
      return made;
    });
  }

  // A GLB with the texture in the student's Assets, for Blockbench or any glTF viewer.
  function saveGLB() {
    if (!X.print.ready()) return;
    var t = current();
    if (!t) return;
    var go = function () {
      var t2 = current(), name = 'sculpt-' + X.print.stamp() + '.glb';
      X.notify('Saving ' + name + ' to your Assets...', 'info', null, true, 'texture');
      var blob = new Blob([X.print.P.toGLB(t2.mesh, 1.8, t2.png)], { type: 'model/gltf-binary' });
      X.hooks.uploadAsset(blob, name, 'model/gltf-binary', false).then(function (file) {
        X.notify('Saved to your Assets as ' + (file && file.name || name) + '.', 'info', null, false, 'texture');
      }).catch(X.print.failed);
    };
    if (!t.stale) { go(); return; }
    X.notify('Your sculpt changed since its texture was made. Make the texture again first?', 'info', [
      { label: 'Make it again', fn: function () { make().then(function (made) { if (made) go(); }); } },
      { label: 'Save the old one', fn: go }
    ], true, 'texture');
  }

  function sync() {
    if (!box) return;
    var t = current();
    makeBtn.disabled = busy;
    makeBtn.textContent = busy ? 'Making...' : t ? 'Make it again' : 'Make a texture';
    saveBtn.disabled = !t || busy;
    img.hidden = !t;
    if (t && img.getAttribute('src') !== tex.url) img.src = tex.url;
    status.textContent = !t ? 'Turns your paint into a picture wrapped on a light copy of the model, so it keeps sharp colors in Mesh2Motion and other apps.'
      : t.stale ? 'Your sculpt changed since the texture was made. Make it again?'
        : t.size + ' x ' + t.size + ', ' + Math.round(tex.tris).toLocaleString() + ' triangles in ' + tex.charts + ' pieces.';
    var b = X.print.button();
    if (b) b.classList.toggle('sgx-dot', !!(t && t.stale));
  }

  function build() {
    box = X.print.section('Texture');
    status = X.ui.h('div', 'sgx-help');
    box.appendChild(status);
    var label = X.ui.h('label', 'sgx-field');
    var words = X.ui.h('span');
    words.textContent = 'Texture size';
    label.appendChild(words);
    pick = X.ui.h('select');
    [[1024, '1024 (lighter)'], [2048, '2048 (sharper)']].forEach(function (o) {
      var opt = document.createElement('option');
      opt.value = String(o[0]);
      opt.textContent = o[1];
      pick.appendChild(opt);
    });
    pick.value = String(size);
    pick.addEventListener('change', function () { size = +pick.value === 2048 ? 2048 : 1024; if (X.hooks && X.hooks.markDirty) X.hooks.markDirty(); });
    label.appendChild(pick);
    box.appendChild(label);
    var row = X.ui.h('div', 'sgx-grid2');
    makeBtn = X.print.textButton('Make a texture', 'Unwraps a light copy of the model and paints your colors onto it', make);
    saveBtn = X.print.textButton('Save as GLB', 'Saves the light model with its texture to your Assets', saveGLB);
    row.appendChild(makeBtn);
    row.appendChild(saveBtn);
    box.appendChild(row);
    img = X.ui.h('img', 'sgx-texture');
    img.alt = 'The texture';
    img.hidden = true;
    box.appendChild(img);
    sync();
  }

  // Not saved with the project (spec 342 Gate 9-7): it is made again from the colors in seconds.
  // Only the size choice is kept.
  X.addTail('texture', {
    save: function () { return size !== 1024 ? { size: size } : null; },
    load: function (v) {
      size = v && +v.size === 2048 ? 2048 : 1024;
      if (pick) pick.value = String(size);
    }
  });
  X.on('loaded', function () {
    if (tex && tex.url) URL.revokeObjectURL(tex.url);
    tex = null;
    sync();
  });
  X.on('tick', sync);
  X.ui.whenReady(build);
  X.texture = { make: make, current: current, saveGLB: saveGLB, math: T };
})();
