// Print Check and Send to (spec 337 D1, D2). The checks are 3D Maker's (apps/3dmaker/js/
// print-check.js) cut down to what a sculpt can get wrong: holes, loose parts, thin walls, too
// big, and a round bottom with nothing flat to stand on. A sculpt has no units, so the student
// says how tall the print is and everything is scaled from that.
(function () {
  'use strict';

  var TRI = 4294967295;
  var BED = 200, MIN_WALL = 0.8, TOUCH = 0.2;
  // Flat means flat: within 0.02 mm. At 0.2 mm the bottom cap of a 60 mm ball came to 38 mm²
  // and passed as a base.
  var FLAT = 0.02;

  // ---- geometry, plain arrays ----

  function triangulate(faces) {
    var out = [];
    for (var i = 0; i < faces.length; i += 4) {
      out.push(faces[i], faces[i + 1], faces[i + 2]);
      if (faces[i + 3] !== TRI) out.push(faces[i], faces[i + 2], faces[i + 3]);
    }
    return new Uint32Array(out);
  }

  // parts: [{ vertices (world, Y up), faces (four slots each) or tv, colors }]. Scaled so the
  // whole scene is `height` mm tall, its lowest point on the bed (y = 0), centered over it.
  function prepare(parts, height) {
    var min = [Infinity, Infinity, Infinity], max = [-Infinity, -Infinity, -Infinity];
    parts.forEach(function (p) {
      var v = p.vertices;
      for (var i = 0; i < v.length; i += 3) {
        for (var k = 0; k < 3; k++) {
          if (v[i + k] < min[k]) min[k] = v[i + k];
          if (v[i + k] > max[k]) max[k] = v[i + k];
        }
      }
    });
    var tall = max[1] - min[1];
    var s = tall > 0 ? height / tall : 1;
    var cx = (min[0] + max[0]) / 2, cz = (min[2] + max[2]) / 2;
    var out = parts.map(function (p) {
      var v = p.vertices, pos = new Float64Array(v.length);
      for (var i = 0; i < v.length; i += 3) {
        pos[i] = (v[i] - cx) * s;
        pos[i + 1] = (v[i + 1] - min[1]) * s;
        pos[i + 2] = (v[i + 2] - cz) * s;
      }
      return { pos: pos, tv: p.tv || triangulate(p.faces), nv: v.length / 3, colors: p.colors || null };
    });
    return { parts: out, size: [(max[0] - min[0]) * s, height, (max[2] - min[2]) * s], scale: s };
  }

  // Edges used by one triangle only. Returns the count and a flag per vertex on one.
  function openEdges(p) {
    var tv = p.tv, nv = p.nv, edges = new Map();
    for (var t = 0; t < tv.length; t += 3) {
      var a = tv[t], b = tv[t + 1], c = tv[t + 2];
      if (a === b || b === c || a === c) continue;
      for (var e = 0; e < 3; e++) {
        var p0 = tv[t + e], p1 = tv[t + (e + 1) % 3];
        var k = p0 < p1 ? p0 * nv + p1 : p1 * nv + p0;
        edges.set(k, (edges.get(k) || 0) + 1);
      }
    }
    var flags = new Uint8Array(nv), count = 0;
    edges.forEach(function (n, k) {
      if (n & 1) {
        count++;
        flags[Math.floor(k / nv)] = 1;
        flags[k % nv] = 1;
      }
    });
    return { count: count, flags: flags };
  }

  // Connected pieces of one part, each with its box and its vertices.
  function pieces(p) {
    var nv = p.nv, tv = p.tv, pos = p.pos, parent = new Int32Array(nv), i;
    for (i = 0; i < nv; i++) parent[i] = i;
    var find = function (x) { while (parent[x] !== x) { parent[x] = parent[parent[x]]; x = parent[x]; } return x; };
    for (var t = 0; t < tv.length; t += 3) {
      var r0 = find(tv[t]), r1 = find(tv[t + 1]), r2 = find(tv[t + 2]);
      if (r0 !== r1) parent[r0] = r1;
      var r = find(r1);
      if (r !== r2) parent[r] = r2;
    }
    var used = new Uint8Array(nv);
    for (t = 0; t < tv.length; t++) used[tv[t]] = 1;
    var byRoot = new Map(), list = [];
    for (i = 0; i < nv; i++) {
      if (!used[i]) continue;
      var root = find(i), pc = byRoot.get(root);
      if (!pc) {
        pc = { min: [Infinity, Infinity, Infinity], max: [-Infinity, -Infinity, -Infinity], root: root };
        byRoot.set(root, pc);
        list.push(pc);
      }
      for (var k = 0; k < 3; k++) {
        var q = pos[3 * i + k];
        if (q < pc.min[k]) pc.min[k] = q;
        if (q > pc.max[k]) pc.max[k] = q;
      }
    }
    list.forEach(function (pc) { pc.of = function (v) { return find(v) === pc.root; }; });
    return list;
  }

  // ---- rays: a box tree over the triangles, split at the median ----

  function buildTree(p) {
    var tv = p.tv, pos = p.pos, n = tv.length / 3;
    var order = new Int32Array(n), cen = new Float64Array(3 * n);
    for (var t = 0; t < n; t++) {
      order[t] = t;
      for (var k = 0; k < 3; k++) cen[3 * t + k] = (pos[3 * tv[3 * t] + k] + pos[3 * tv[3 * t + 1] + k] + pos[3 * tv[3 * t + 2] + k]) / 3;
    }
    var box = [], right = [], start = [], cnt = [];
    // Quickselect on one axis; sorting each level made a 600k-triangle sculpt take seconds.
    function select(lo, hi, nth, ax) {
      while (hi - lo > 1) {
        var pivot = cen[3 * order[(lo + hi) >> 1] + ax], i = lo, j = hi - 1;
        while (i <= j) {
          while (cen[3 * order[i] + ax] < pivot) i++;
          while (cen[3 * order[j] + ax] > pivot) j--;
          if (i <= j) { var s = order[i]; order[i] = order[j]; order[j] = s; i++; j--; }
        }
        if (nth <= j) hi = j + 1;
        else if (nth >= i) lo = i;
        else return;
      }
    }
    function build(lo, hi) {
      var id = start.length, b = [Infinity, Infinity, Infinity, -Infinity, -Infinity, -Infinity];
      for (var i = lo; i < hi; i++) {
        var o = order[i] * 3;
        for (var c = 0; c < 3; c++) {
          var vi = 3 * tv[o + c];
          for (var k2 = 0; k2 < 3; k2++) {
            var v = pos[vi + k2];
            if (v < b[k2]) b[k2] = v;
            if (v > b[k2 + 3]) b[k2 + 3] = v;
          }
        }
      }
      box.push(b[0], b[1], b[2], b[3], b[4], b[5]); start.push(lo); cnt.push(hi - lo); right.push(-1);
      if (hi - lo <= 8) return id;
      var dx = b[3] - b[0], dy = b[4] - b[1], dz = b[5] - b[2];
      var ax = dx >= dy && dx >= dz ? 0 : (dy >= dz ? 1 : 2);
      var mid = (lo + hi) >> 1;
      select(lo, hi, mid, ax);
      build(lo, mid);
      right[id] = build(mid, hi);
      cnt[id] = 0;
      return id;
    }
    build(0, n);
    return { order: order, box: Float64Array.from(box), right: Int32Array.from(right), start: Int32Array.from(start), cnt: Int32Array.from(cnt) };
  }

  function hitBox(b, i, ox, oy, oz, ix, iy, iz, far) {
    var t0 = 0, t1 = far, a, c, s;
    a = (b[i * 6] - ox) * ix; c = (b[i * 6 + 3] - ox) * ix;
    if (a > c) { s = a; a = c; c = s; }
    if (a > t0) t0 = a; if (c < t1) t1 = c;
    a = (b[i * 6 + 1] - oy) * iy; c = (b[i * 6 + 4] - oy) * iy;
    if (a > c) { s = a; a = c; c = s; }
    if (a > t0) t0 = a; if (c < t1) t1 = c;
    a = (b[i * 6 + 2] - oz) * iz; c = (b[i * 6 + 5] - oz) * iz;
    if (a > c) { s = a; a = c; c = s; }
    if (a > t0) t0 = a; if (c < t1) t1 = c;
    return t0 <= t1 + 1e-9;
  }

  function hitTri(p, t, ox, oy, oz, dx, dy, dz) {
    var P = p.pos, a = 3 * p.tv[3 * t], b = 3 * p.tv[3 * t + 1], c = 3 * p.tv[3 * t + 2];
    var e1x = P[b] - P[a], e1y = P[b + 1] - P[a + 1], e1z = P[b + 2] - P[a + 2];
    var e2x = P[c] - P[a], e2y = P[c + 1] - P[a + 1], e2z = P[c + 2] - P[a + 2];
    var px = dy * e2z - dz * e2y, py = dz * e2x - dx * e2z, pz = dx * e2y - dy * e2x;
    var det = e1x * px + e1y * py + e1z * pz;
    if (det > -1e-12 && det < 1e-12) return -1;
    var inv = 1 / det, sx = ox - P[a], sy = oy - P[a + 1], sz = oz - P[a + 2];
    var u = (sx * px + sy * py + sz * pz) * inv;
    if (u < 0 || u > 1) return -1;
    var qx = sy * e1z - sz * e1y, qy = sz * e1x - sx * e1z, qz = sx * e1y - sy * e1x;
    var v = (dx * qx + dy * qy + dz * qz) * inv;
    if (v < 0 || u + v > 1) return -1;
    var d = (e2x * qx + e2y * qy + e2z * qz) * inv;
    return d > 0 ? d : -1;
  }

  var hitAt = -1;
  function cast(p, ox, oy, oz, dx, dy, dz, skip) {
    var h = p.tree, ix = 1 / dx, iy = 1 / dy, iz = 1 / dz, best = Infinity, stack = [0];
    hitAt = -1;
    while (stack.length) {
      var nd = stack.pop();
      if (!hitBox(h.box, nd, ox, oy, oz, ix, iy, iz, best)) continue;
      if (h.right[nd] < 0) {
        for (var i = h.start[nd], e = i + h.cnt[nd]; i < e; i++) {
          var t = h.order[i];
          if (t === skip) continue;
          var d = hitTri(p, t, ox, oy, oz, dx, dy, dz);
          if (d > 0 && d < best) { best = d; hitAt = t; }
        }
      } else {
        stack.push(nd + 1, h.right[nd]);
      }
    }
    return best;
  }

  function normalOf(p, t) {
    var P = p.pos, a = 3 * p.tv[3 * t], b = 3 * p.tv[3 * t + 1], c = 3 * p.tv[3 * t + 2];
    var e1x = P[b] - P[a], e1y = P[b + 1] - P[a + 1], e1z = P[b + 2] - P[a + 2];
    var e2x = P[c] - P[a], e2y = P[c + 1] - P[a + 1], e2z = P[c + 2] - P[a + 2];
    var nx = e1y * e2z - e1z * e2y, ny = e1z * e2x - e1x * e2z, nz = e1x * e2y - e1y * e2x;
    var len = Math.sqrt(nx * nx + ny * ny + nz * nz);
    return len < 1e-12 ? null : [nx / len, ny / len, nz / len, len / 2];
  }

  // Wall thickness from rays fired straight in from sampled triangles, about 2000 in all. Only a
  // hit on the far wall counts: at an edge the ray grazes the face beside it, which read a
  // 0.6 mm slab as 0.01 mm thick.
  function walls(prep, minWall) {
    var total = prep.parts.reduce(function (n, p) { return n + p.tv.length / 3; }, 0);
    var stride = Math.max(1, Math.floor(total / 2000));
    var thinnest = Infinity, thinArea = 0, sampled = 0, seen = 0, surface = 0, count = 0, thin = [];
    var spots = prep.parts.map(function () { return []; });
    prep.parts.forEach(function (p, pi) {
      if (!p.tree) p.tree = buildTree(p);
      var P = p.pos, tv = p.tv;
      for (var t = 0; t < tv.length / 3; t++) {
        if ((seen++) % stride) continue;
        var n = normalOf(p, t);
        if (!n) continue;
        var a = 3 * tv[3 * t], b = 3 * tv[3 * t + 1], c = 3 * tv[3 * t + 2];
        var ox = (P[a] + P[b] + P[c]) / 3 - n[0] * 1e-4;
        var oy = (P[a + 1] + P[b + 1] + P[c + 1]) / 3 - n[1] * 1e-4;
        var oz = (P[a + 2] + P[b + 2] + P[c + 2]) / 3 - n[2] * 1e-4;
        var d = cast(p, ox, oy, oz, -n[0], -n[1], -n[2], t);
        if (!isFinite(d)) continue;
        var far = normalOf(p, hitAt);
        if (!far || -(far[0] * n[0] + far[1] * n[1] + far[2] * n[2]) < 0.5) continue;
        d += 1e-4;
        sampled += n[3];
        count++;
        if (d < thinnest) thinnest = d;
        if (d < minWall) {
          thinArea += n[3];
          thin.push([d, n[3]]);
          spots[pi].push(ox, oy, oz);
        }
      }
      for (var t2 = 0; t2 < tv.length / 3; t2++) { var n2 = normalOf(p, t2); if (n2) surface += n2[3]; }
    });
    // Each sample stands for the patch around it, so Show me colors patches, not dots.
    var reach = count ? 1.2 * Math.sqrt(surface / count) : 0;
    var flags = prep.parts.map(function (p, pi) { return near(p, spots[pi], reach); });
    // The headline is the middle of the thin area, by area. The single smallest ray lands where
    // a rounded rim tapers to nothing, and read a 0.6 mm slab as 0.01 mm.
    thin.sort(function (a, b) { return a[0] - b[0]; });
    var typical = null, acc = 0;
    for (var q = 0; q < thin.length; q++) {
      acc += thin[q][1];
      if (acc >= thinArea / 2) { typical = thin[q][0]; break; }
    }
    return { thinnest: isFinite(thinnest) ? thinnest : null, typical: typical, share: sampled ? thinArea / sampled : 0, flags: flags };
  }

  // Flags the points within `reach` of any spot, through a grid of cells `reach` wide.
  function near(p, spots, reach) {
    var flags = new Uint8Array(p.nv);
    if (!spots.length || !(reach > 0)) return flags;
    var grid = new Map(), key = function (x, y, z) { return (x * 4096 + y) * 4096 + z; };
    var cell = function (v) { return Math.floor(v / reach) + 2048; };
    for (var i = 0; i < spots.length; i += 3) {
      var k = key(cell(spots[i]), cell(spots[i + 1]), cell(spots[i + 2])), list = grid.get(k);
      if (!list) grid.set(k, list = []);
      list.push(i);
    }
    var P = p.pos, r2 = reach * reach;
    for (var v = 0; v < p.nv; v++) {
      var x = P[3 * v], y = P[3 * v + 1], z = P[3 * v + 2], cx = cell(x), cy = cell(y), cz = cell(z);
      search: for (var a = -1; a <= 1; a++) for (var b = -1; b <= 1; b++) for (var c = -1; c <= 1; c++) {
        var l = grid.get(key(cx + a, cy + b, cz + c));
        if (!l) continue;
        for (var j = 0; j < l.length; j++) {
          var s0 = l[j], dx = spots[s0] - x, dy = spots[s0 + 1] - y, dz = spots[s0 + 2] - z;
          if (dx * dx + dy * dy + dz * dz <= r2) { flags[v] = 1; break search; }
        }
      }
    }
    return flags;
  }

  // Area of downward faces lying on the bed: what the print stands on.
  function contactArea(prep) {
    var area = 0;
    prep.parts.forEach(function (p) {
      var P = p.pos, tv = p.tv;
      for (var t = 0; t < tv.length / 3; t++) {
        if (P[3 * tv[3 * t] + 1] > FLAT || P[3 * tv[3 * t + 1] + 1] > FLAT || P[3 * tv[3 * t + 2] + 1] > FLAT) continue;
        var n = normalOf(p, t);
        if (n && n[1] < -0.98) area += n[3];
      }
    });
    return area;
  }

  function fmt(n) { return n.toFixed(Math.abs(n) < 10 ? 1 : 0); }
  function plural(n, one, many) { return n + ' ' + (n === 1 ? one : many); }

  // { items: [{ level, title, detail, show?, fix? }], size }. show: { flags: [Uint8Array per
  // part], color }. names[i] names part i in the messages.
  function analyze(parts, height, names) {
    if (!parts.length) return { items: [{ level: 'error', title: 'Nothing to print', detail: 'There is no shape in the scene.' }], size: null };
    var prep = prepare(parts, height), items = [], size = prep.size;
    var dims = fmt(size[0]) + ' × ' + fmt(size[2]) + ' × ' + fmt(size[1]) + ' mm';

    if (size[0] <= BED && size[1] <= BED && size[2] <= BED) items.push({ level: 'ok', title: 'Fits the printer (' + dims + ')', detail: '' });
    else items.push({ level: 'error', title: 'Too big for the printer (' + dims + ')', detail: 'The printer is ' + BED + ' × ' + BED + ' × ' + BED + ' mm. Make the print height smaller.' });

    var area = contactArea(prep);
    if (area < 20) {
      items.push({ level: 'warn', title: area > 0.5 ? 'Only a tiny spot touches the bed' : 'Only a point touches the bed',
        detail: 'A round bottom rocks and lets go of the bed partway through. Cut a flat bottom on it, or turn on a brim in the slicer.', fix: 'flatten' });
    } else {
      items.push({ level: 'ok', title: 'Stands on the bed (' + fmt(area) + ' mm² flat)', detail: '' });
    }

    // Pieces whose boxes touch count as joined, the same trade 3D Maker makes: it can miss a
    // loose part sitting inside another's box, but it never invents one.
    var all = [];
    prep.parts.forEach(function (p, pi) { pieces(p).forEach(function (pc) { pc.part = pi; all.push(pc); }); });
    var parent = all.map(function (_, i) { return i; });
    var find = function (i) { while (parent[i] !== i) { parent[i] = parent[parent[i]]; i = parent[i]; } return i; };
    for (var i = 0; i < all.length; i++) {
      for (var j = i + 1; j < all.length; j++) {
        var a = all[i], b = all[j], touch = true;
        for (var k = 0; k < 3; k++) if (a.min[k] > b.max[k] + TOUCH || b.min[k] > a.max[k] + TOUCH) touch = false;
        if (touch) { var ra = find(i), rb = find(j); if (ra !== rb) parent[ra] = rb; }
      }
    }
    var groups = new Map();
    all.forEach(function (pc, i) {
      var r = find(i), g = groups.get(r);
      if (!g) { g = { low: Infinity, members: [] }; groups.set(r, g); }
      g.low = Math.min(g.low, pc.min[1]);
      g.members.push(pc);
    });
    var floating = [];
    groups.forEach(function (g) { if (g.low > TOUCH) floating.push(g); });
    if (floating.length) {
      var flags = prep.parts.map(function (p) { return new Uint8Array(p.nv); });
      floating.forEach(function (g) {
        g.members.forEach(function (pc) {
          var f = flags[pc.part];
          for (var v = 0; v < f.length; v++) if (pc.of(v)) f[v] = 1;
        });
      });
      var them = floating.length > 1;
      items.push({ level: 'error', title: plural(floating.length, 'part', 'parts') + ' in mid-air',
        detail: 'Nothing is under ' + (them ? 'them' : 'it') + ', so the printer would lay plastic on thin air. Move ' + (them ? 'them' : 'it') + ' down onto the rest, or Join ' + (them ? 'them' : 'it') + ' to it.',
        show: { flags: flags, color: [1, 0.55, 0.1] } });
    } else if (groups.size > 1) {
      items.push({ level: 'ok', title: groups.size + ' separate parts, all on the bed', detail: 'They print as loose pieces.' });
    }

    var openFlags = [], openNames = [];
    prep.parts.forEach(function (p, pi) {
      var o = openEdges(p);
      openFlags.push(o.flags);
      if (o.count) openNames.push(names[pi]);
    });
    if (openNames.length) {
      items.push({ level: 'warn', title: openNames.length === 1 ? openNames[0] + ' has a hole in its surface' : openNames.length + ' shapes have holes in their surface',
        detail: 'A slicer cannot tell inside from outside around a hole, so layers can go missing. Blend into one closes it.',
        show: { flags: openFlags, color: [0.95, 0.25, 0.25] } });
    } else {
      items.push({ level: 'ok', title: 'The surface is sealed', detail: '' });
    }

    var w = walls(prep, MIN_WALL);
    if (w.thinnest !== null && w.thinnest < MIN_WALL) {
      items.push({ level: 'warn', title: 'Thin walls: about ' + w.typical.toFixed(2) + ' mm',
        detail: 'About ' + Math.max(1, Math.round(w.share * 100)) + '% of the surface is thinner than ' + MIN_WALL + ' mm, two passes of a normal nozzle. Those spots may not print, or may snap. Make the print taller, or build them up.',
        show: { flags: w.flags, color: [0.95, 0.25, 0.25] } });
    } else if (w.thinnest !== null) {
      items.push({ level: 'ok', title: 'Walls are at least ' + fmt(Math.min(w.thinnest, 99)) + ' mm thick', detail: '' });
    }
    return { items: items, size: size };
  }

  // ---- thinning for Send to: vertex clustering ----

  // Points in the same grid cell become one. Rough, but it keeps the silhouette, never makes a
  // hole bigger than a cell, and runs in one pass. The cell grows until the count fits.
  function cluster(prep, target) {
    var tris = prep.parts.reduce(function (n, p) { return n + p.tv.length / 3; }, 0);
    if (tris <= target) return merge(prep);
    var area = 0;
    prep.parts.forEach(function (p) { for (var t = 0; t < p.tv.length / 3; t++) { var n = normalOf(p, t); if (n) area += n[3]; } });
    var cell = Math.sqrt(2 * area / target) * 0.7;
    for (var tries = 0; tries < 12; tries++) {
      var out = clusterAt(prep, cell);
      if (out.tv.length / 3 <= target) return out;
      cell *= 1.2;
    }
    return out;
  }

  function merge(prep) {
    var nv = 0, nt = 0;
    prep.parts.forEach(function (p) { nv += p.nv; nt += p.tv.length; });
    var pos = new Float64Array(3 * nv), tv = new Uint32Array(nt), col = new Float32Array(3 * nv).fill(1), at = 0, ft = 0;
    prep.parts.forEach(function (p) {
      pos.set(p.pos, 3 * at);
      if (p.colors) col.set(p.colors.subarray(0, 3 * p.nv), 3 * at);
      for (var i = 0; i < p.tv.length; i++) tv[ft + i] = p.tv[i] + at;
      at += p.nv; ft += p.tv.length;
    });
    return { pos: pos, tv: tv, colors: col, nv: nv };
  }

  function clusterAt(prep, cell) {
    var m = merge(prep), P = m.pos, ids = new Map(), map = new Int32Array(m.nv), sum = [], csum = [], count = [];
    var vn = vertexNormals(P, m.tv, m.nv), nsum = [];
    for (var i = 0; i < m.nv; i++) {
      var x = Math.floor(P[3 * i] / cell) + 65536, y = Math.floor(P[3 * i + 1] / cell) + 65536, z = Math.floor(P[3 * i + 2] / cell) + 65536;
      var key = (x * 131072 + y) * 131072 + z, id = ids.get(key);
      if (id === undefined) { id = count.length; ids.set(key, id); count.push(0); sum.push(0, 0, 0); csum.push(0, 0, 0); nsum.push(0, 0, 0); }
      map[i] = id;
      count[id]++;
      for (var k = 0; k < 3; k++) { sum[3 * id + k] += P[3 * i + k]; csum[3 * id + k] += m.colors[3 * i + k]; nsum[3 * id + k] += vn[3 * i + k]; }
    }
    var tv = [], seen = new Set();
    for (var t = 0; t < m.tv.length; t += 3) {
      var a = map[m.tv[t]], b = map[m.tv[t + 1]], c = map[m.tv[t + 2]];
      if (a === b || b === c || a === c) continue;
      var s = [a, b, c].sort(function (p, q) { return p - q; }).join(',');
      if (seen.has(s)) continue;
      seen.add(s);
      tv.push(a, b, c);
    }
    var n = count.length, pos = new Float64Array(3 * n), col = new Float32Array(3 * n);
    for (var j = 0; j < n; j++) for (var k2 = 0; k2 < 3; k2++) { pos[3 * j + k2] = sum[3 * j + k2] / count[j]; col[3 * j + k2] = csum[3 * j + k2] / count[j]; }
    return { pos: pos, tv: new Uint32Array(tv), colors: col, nv: n, normals: new Float32Array(nsum) };
  }

  // Area-weighted, from the full mesh. Normals worked out again from the thinned triangles went
  // dark where clustering folded a triangle over, the specks seen in Mesh2Motion.
  function vertexNormals(P, tv, nv) {
    var nor = new Float32Array(3 * nv);
    for (var t = 0; t < tv.length; t += 3) {
      var a = 3 * tv[t], b = 3 * tv[t + 1], c = 3 * tv[t + 2];
      var e1x = P[b] - P[a], e1y = P[b + 1] - P[a + 1], e1z = P[b + 2] - P[a + 2];
      var e2x = P[c] - P[a], e2y = P[c + 1] - P[a + 1], e2z = P[c + 2] - P[a + 2];
      var nx = e1y * e2z - e1z * e2y, ny = e1z * e2x - e1x * e2z, nz = e1x * e2y - e1y * e2x;
      nor[a] += nx; nor[a + 1] += ny; nor[a + 2] += nz;
      nor[b] += nx; nor[b + 1] += ny; nor[b + 2] += nz;
      nor[c] += nx; nor[c + 1] += ny; nor[c + 2] += nz;
    }
    return nor;
  }

  // ---- files ----

  // Binary STL in mm, Z up the way slicers read it: (x, y, z) becomes (x, -z, y), a turn
  // about X, so the side facing the front view faces the front of the printer.
  function toSTL(m) {
    var nt = m.tv.length / 3, buf = new ArrayBuffer(84 + 50 * nt), dv = new DataView(buf), P = m.pos;
    var head = 'sculptgl';
    for (var h = 0; h < head.length; h++) dv.setUint8(h, head.charCodeAt(h));
    dv.setUint32(80, nt, true);
    var o = 84;
    for (var t = 0; t < nt; t++) {
      var a = 3 * m.tv[3 * t], b = 3 * m.tv[3 * t + 1], c = 3 * m.tv[3 * t + 2];
      var e1 = [P[b] - P[a], P[b + 1] - P[a + 1], P[b + 2] - P[a + 2]], e2 = [P[c] - P[a], P[c + 1] - P[a + 1], P[c + 2] - P[a + 2]];
      var n = [e1[1] * e2[2] - e1[2] * e2[1], e1[2] * e2[0] - e1[0] * e2[2], e1[0] * e2[1] - e1[1] * e2[0]];
      var len = Math.sqrt(n[0] * n[0] + n[1] * n[1] + n[2] * n[2]) || 1;
      dv.setFloat32(o, n[0] / len, true); dv.setFloat32(o + 4, -n[2] / len, true); dv.setFloat32(o + 8, n[1] / len, true);
      o += 12;
      [a, b, c].forEach(function (v) {
        dv.setFloat32(o, P[v], true); dv.setFloat32(o + 4, -P[v + 2], true); dv.setFloat32(o + 8, P[v + 1], true);
        o += 12;
      });
      dv.setUint16(o, 0, true);
      o += 2;
    }
    return new Uint8Array(buf);
  }

  // GLB with smooth normals and the paint as vertex colors, Y up, `tall` units high, feet at 0.
  // With png (texture.js), m.uv is the texture's layout and the image is the base color; vertex
  // colors are left out, since glTF multiplies the two.
  function toGLB(m, tall, png) {
    // Thinning averages points, so the feet are no longer exactly at 0: measured again here.
    var nv = m.nv, P = m.pos, lo = Infinity, hi = -Infinity;
    for (var i = 0; i < nv; i++) { lo = Math.min(lo, P[3 * i + 1]); hi = Math.max(hi, P[3 * i + 1]); }
    var s = hi > lo ? tall / (hi - lo) : 1;
    var pos = new Float32Array(3 * nv), nor = new Float32Array(3 * nv), min = [Infinity, Infinity, Infinity], max = [-Infinity, -Infinity, -Infinity];
    for (i = 0; i < 3 * nv; i++) {
      pos[i] = (i % 3 === 1 ? P[i] - lo : P[i]) * s;
      if (pos[i] < min[i % 3]) min[i % 3] = pos[i];
      if (pos[i] > max[i % 3]) max[i % 3] = pos[i];
    }
    // One scale on every axis and a shift: the normals from the full mesh still hold.
    nor.set(m.normals || vertexNormals(pos, m.tv, nv));
    for (i = 0; i < nv; i++) {
      var l = Math.sqrt(nor[3 * i] * nor[3 * i] + nor[3 * i + 1] * nor[3 * i + 1] + nor[3 * i + 2] * nor[3 * i + 2]) || 1;
      nor[3 * i] /= l; nor[3 * i + 1] /= l; nor[3 * i + 2] /= l;
    }
    // glTF vertex colors are linear; SculptGL's are the sRGB values on screen. Unconverted, the
    // red stripe came out pale pink in Mesh2Motion.
    var col = new Float32Array(m.colors), idx = new Uint32Array(m.tv);
    // Thinning folds about 1 triangle in 80 over its neighbors, upside down. A viewer drawing both
    // sides lights a reversed face from behind, and they showed as dark specks round the bumps
    // (spec 342 Mac pass 17a). Each is turned to face the way its vertex normals point; where it
    // lies and its UVs stay the same.
    for (i = 0; i < idx.length; i += 3) {
      var A = 3 * idx[i], B = 3 * idx[i + 1], C = 3 * idx[i + 2];
      var ux = pos[B] - pos[A], uy = pos[B + 1] - pos[A + 1], uz = pos[B + 2] - pos[A + 2];
      var vx = pos[C] - pos[A], vy = pos[C + 1] - pos[A + 1], vz = pos[C + 2] - pos[A + 2];
      var d = (uy * vz - uz * vy) * (nor[A] + nor[B] + nor[C]) + (uz * vx - ux * vz) * (nor[A + 1] + nor[B + 1] + nor[C + 1]) +
        (ux * vy - uy * vx) * (nor[A + 2] + nor[B + 2] + nor[C + 2]);
      if (d < 0) { var keep = idx[i + 1]; idx[i + 1] = idx[i + 2]; idx[i + 2] = keep; }
    }
    for (i = 0; i < col.length; i++) col[i] = col[i] <= 0.04045 ? col[i] / 12.92 : Math.pow((col[i] + 0.055) / 1.055, 2.4);
    var views = [pos, nor, png ? new Float32Array(m.uv) : col, idx], offsets = [], bin = 0;
    if (png) views.push(png);
    views.forEach(function (v) { offsets.push(bin); bin += (v.byteLength + 3) & ~3; });
    var pbr = { baseColorFactor: [1, 1, 1, 1], metallicFactor: 0, roughnessFactor: 0.8 };
    var attributes = png ? { POSITION: 0, NORMAL: 1, TEXCOORD_0: 2 } : { POSITION: 0, NORMAL: 1, COLOR_0: 2 };
    var json = {
      asset: { version: '2.0', generator: 'SculptGL' },
      scene: 0, scenes: [{ nodes: [0] }], nodes: [{ mesh: 0, name: 'sculpt' }],
      meshes: [{ name: 'sculpt', primitives: [{ attributes: attributes, indices: 3, material: 0 }] }],
      materials: [{ doubleSided: true, pbrMetallicRoughness: pbr }],
      buffers: [{ byteLength: bin }],
      bufferViews: views.map(function (v, k) {
        var bv = { buffer: 0, byteOffset: offsets[k], byteLength: v.byteLength };
        if (k < 4) bv.target = k === 3 ? 34963 : 34962;
        return bv;
      }),
      accessors: [
        { bufferView: 0, componentType: 5126, count: nv, type: 'VEC3', min: min, max: max },
        { bufferView: 1, componentType: 5126, count: nv, type: 'VEC3' },
        { bufferView: 2, componentType: 5126, count: nv, type: png ? 'VEC2' : 'VEC3' },
        { bufferView: 3, componentType: 5125, count: idx.length, type: 'SCALAR' }
      ]
    };
    if (png) {
      json.images = [{ bufferView: 4, mimeType: 'image/png' }];
      json.samplers = [{ magFilter: 9729, minFilter: 9987, wrapS: 33071, wrapT: 33071 }];
      json.textures = [{ source: 0, sampler: 0 }];
      pbr.baseColorTexture = { index: 0 };
    }
    var text = new TextEncoder().encode(JSON.stringify(json));
    var jlen = (text.length + 3) & ~3, total = 12 + 8 + jlen + 8 + bin;
    var out = new Uint8Array(total), dv = new DataView(out.buffer);
    dv.setUint32(0, 0x46546C67, true); dv.setUint32(4, 2, true); dv.setUint32(8, total, true);
    dv.setUint32(12, jlen, true); dv.setUint32(16, 0x4E4F534A, true);
    out.set(text, 20);
    for (i = 20 + text.length; i < 20 + jlen; i++) out[i] = 0x20;
    var at = 20 + jlen;
    dv.setUint32(at, bin, true); dv.setUint32(at + 4, 0x004E4942, true);
    views.forEach(function (v, k) { out.set(new Uint8Array(v.buffer, v.byteOffset, v.byteLength), at + 8 + offsets[k]); });
    return out;
  }

  var P = {
    triangulate: triangulate, prepare: prepare, openEdges: openEdges, pieces: pieces, walls: walls,
    contactArea: contactArea, analyze: analyze, cluster: cluster, merge: merge, toSTL: toSTL, toGLB: toGLB
  };
  if (typeof window === 'undefined') { module.exports = P; return; }

  // ---- in the app ----

  var X = window.sculptExt;
  var height = 60, panel, openBtn, results, heightInput, last = null;

  function app() { return X.app(); }

  function partsNow() {
    var a = app(), G = X.geo;
    if (!a || !G) return { parts: [], meshes: [], names: [] };
    var meshes = a.getMeshes().slice();
    var parts = meshes.map(function (m) {
      var w = G.toWorld(X.shapes.source(m));
      // a shape painted on a texture (texpaint.js) has that paint on its points only here
      var tc = X.texpaint && X.texpaint.colors(m);
      return { vertices: w.vertices, tv: triangulate(w.faces), colors: tc ? tc.slice(0, w.vertices.length) : w.colors };
    });
    return { parts: parts, meshes: meshes, names: meshes.map(function (m, i) { return X.shapes.label(m, i); }) };
  }

  // ---- Show me: problem spots painted over the student's colors, put back on the next touch ----

  var overlay = [];

  function refresh(mesh) {
    mesh.updateDuplicateColorsAndMaterials();
    mesh.updateDrawArrays();
    if (mesh.isDynamic) mesh.updateBuffers();
    else mesh.updateColorBuffer();
  }

  function clearOverlay() {
    if (!overlay.length) return;
    var a = app(), meshes = a ? a.getMeshes() : [];
    overlay.forEach(function (o) {
      // A mesh that was swapped or remeshed since has its own colors already.
      if (meshes.indexOf(o.mesh) < 0 || o.mesh.getNbVertices() * 3 !== o.saved.length) return;
      o.mesh.getColors().set(o.saved);
      refresh(o.mesh);
    });
    overlay = [];
    X.hideNote('print');
    if (a) a.render();
  }

  function showMe(item) {
    clearOverlay();
    if (!last) return;
    var c = item.show.color;
    last.meshes.forEach(function (mesh, i) {
      var f = item.show.flags[i];
      if (!f || mesh.getNbVertices() !== f.length) return;
      var col = mesh.getColors(), saved = col.slice(0, 3 * f.length), any = false;
      for (var v = 0; v < f.length; v++) {
        if (!f[v]) continue;
        col[3 * v] = c[0]; col[3 * v + 1] = c[1]; col[3 * v + 2] = c[2];
        any = true;
      }
      if (!any) return;
      overlay.push({ mesh: mesh, saved: saved });
      refresh(mesh);
    });
    app().render();
    toggle(false);
    X.notify('The spots are colored for now. Click anywhere to get your own paint back.', 'info', null, true, 'print');
  }

  // Before anything reads or changes the colors: a save, a stroke, an undo.
  var exportSGL = X.exportSGL;
  X.exportSGL = function () { clearOverlay(); return exportSGL.apply(X, arguments); };
  document.addEventListener('pointerdown', function () { clearOverlay(); }, true);
  document.addEventListener('keydown', function () { clearOverlay(); }, true);

  // ---- Flatten the bottom ----

  function flatten() {
    var a = app();
    if (!a) return;
    var meshes = a.getMeshes().slice(), b = [Infinity, -Infinity];
    meshes.forEach(function (m) { var w = m.computeWorldBound(); b[0] = Math.min(b[0], w[1]); b[1] = Math.max(b[1], w[4]); });
    // 4% of the height: a ball 60 mm tall gets a flat about 23 mm across.
    var cut = b[0] + 0.04 * (b[1] - b[0]);
    var hit = meshes.filter(function (m) { return m.computeWorldBound()[1] < cut; });
    if (X.layers && !X.layers.guard(hit, flatten)) return;
    X.notify('Working...', 'info', null, true, 'print');
    X.shapes.manifold().then(function (w) {
      setTimeout(function () {
        var made = [], sources = [], results = [];
        try {
          for (var i = 0; i < hit.length; i++) {
            var solid;
            try { solid = X.geo.toManifoldMesh(w, X.geo.toWorld(X.shapes.source(hit[i]))); }
            catch (err) {
              X.notify(X.shapes.label(hit[i], i) + ' has a hole, so its bottom cannot be cut flat. Blend into one closes it first.', 'error', null, false, 'print');
              return;
            }
            made.push(solid);
            var kept = solid.trimByPlane({ x: 0, y: 1, z: 0 }, cut);
            made.push(kept);
            sources.push(hit[i]);
            if (!kept.isEmpty()) results.push(X.shapes.makeMesh(X.geo.fromManifoldMesh(kept.getMesh()), hit[i]));
          }
          var list = a.getMeshes();
          sources.forEach(function (m) { list.splice(a.getIndexMesh(m), 1); });
          a.getStateManager().pushStateAddRemove(results, sources);
          results.forEach(function (m) { list.push(m); });
          a.setMesh(results[results.length - 1] || null);
          a.render();
          X.notify('The bottom is flat now. Ctrl+Z puts it back.', 'info', null, false, 'print');
          check();
        } catch (err) {
          console.error('[sculptgl ext] flatten', err);
          X.notify('That did not work on these shapes.', 'error', null, false, 'print');
        } finally {
          made.forEach(function (m) { try { m.delete(); } catch (e) { /* already freed */ } });
        }
      }, 30);
    }, function () {
      X.notify('The cutting tool did not load. Check the connection and try again.', 'error', null, false, 'print');
    });
  }

  // ---- the check ----

  function check() {
    clearOverlay();
    var now = partsNow();
    // The old list stays until the new one is ready, so the buttons do not jump under the pointer.
    if (!results.children.length) results.textContent = 'Checking...';
    setTimeout(function () {
      var res;
      try { res = analyze(now.parts, height, now.names); }
      catch (err) {
        console.error('[sculptgl ext] print check', err);
        results.textContent = 'The check did not finish on this model.';
        return;
      }
      last = { meshes: now.meshes };
      drawResults(res);
    }, 30);
  }

  function drawResults(res) {
    results.textContent = '';
    res.items.forEach(function (item) {
      var row = X.ui.h('div', 'sgx-check sgx-check-' + item.level);
      var t = X.ui.h('div', 'sgx-check-title');
      t.textContent = item.title;
      row.appendChild(t);
      if (item.detail) {
        var d = X.ui.h('div', 'sgx-help');
        d.textContent = item.detail;
        row.appendChild(d);
      }
      if (item.show) row.appendChild(textButton('Show me', null, function () { showMe(item); }));
      if (item.fix === 'flatten') row.appendChild(textButton('Cut a flat bottom', 'Slices a thin layer off the bottom so the print stands on it', flatten));
      results.appendChild(row);
    });
    placePanel();
  }

  // ---- Send to ----

  function stamp() {
    var d = new Date(), two = function (n) { return (n < 10 ? '0' : '') + n; };
    return d.getFullYear() + '-' + two(d.getMonth() + 1) + '-' + two(d.getDate()) + '-' + two(d.getHours()) + two(d.getMinutes());
  }

  function ready() {
    var h = X.hooks || {};
    if (h.uploadAsset && h.openInApp && h.saveNow) return true;
    X.notify('Send to works when SculptGL is open in your projects.', 'info', null, false, 'print');
    return false;
  }

  function saveFirst() {
    X.notify('Saving your sculpt first...', 'info', null, true, 'print');
    return X.hooks.saveNow().then(function (ok) {
      if (!ok) throw new Error('Your sculpt did not save, so nothing was sent. Try again in a moment.');
    });
  }

  function failed(err) {
    console.warn('[sculptgl ext] send', err);
    X.notify((err && err.message) || 'That did not work. Try again in a moment.', 'error', null, false, 'print');
  }

  function openPrinterSim() {
    X.hooks.openInApp('3dprintersim', { version: '1.0', settings: {}, models: [] }, 'Print my sculpt').catch(failed);
  }

  // The STL goes to the student's Assets first: that is a file they keep, and the printer sim
  // reloads its models from a link. The link only opens for others once the file is shared by
  // link, which the platform does for the file it just stored, never for any other.
  function sendToPrinter() {
    if (!ready()) return;
    toggle(false);
    var now = partsNow();
    if (!now.parts.length) return;
    var name = 'sculpt-' + stamp() + '.stl';
    saveFirst().then(function () {
      X.notify('Saving ' + name + ' to your Assets...', 'info', null, true, 'print');
      var prep = prepare(now.parts, height);
      // The sim slices in the browser: 80,000 triangles took 13 s in Node. At 60,000 the facets
      // on a 60 mm ball are a few microns off the curve, far under what a 0.4 mm nozzle draws.
      var blob = new Blob([toSTL(cluster(prep, 60000))], { type: 'model/stl' });
      return X.hooks.uploadAsset(blob, name, 'model/stl', true);
    }).then(function (file) {
      if (file.shared) {
        return X.hooks.openInApp('3dprintersim', {
          version: '1.0', settings: {},
          // The file is Z up, as slicers read it. The sim's view is Y up and stands a Z-up
          // file with this turn, the same one its own resting check picks; rotation 0 laid the
          // sculpt on its side.
          models: [{ name: file.name, url: file.url, position: { x: 0, y: 0, z: 0 }, rotation: { x: -90, y: 0, z: 0 }, scale: { x: 1, y: 1, z: 1 } }]
        }, 'Print my sculpt');
      }
      X.notify('Saved to your Assets as ' + file.name + '. In 3D Printer Sim, click Add STL from My Files and pick it.', 'info',
        [{ label: 'Open 3D Printer Sim', fn: openPrinterSim }], true, 'print');
    }).catch(failed);
  }

  function base64(bytes) {
    return new Promise(function (resolve, reject) {
      var fr = new FileReader();
      fr.onload = function () { resolve(String(fr.result).replace(/^data:[^,]*,/, '')); };
      fr.onerror = reject;
      fr.readAsDataURL(new Blob([bytes]));
    });
  }

  // Mesh2Motion keeps an uploaded model inside its own save, up to 5 MB of base64. Rigging
  // wants a light model anyway, so the sculpt is thinned to fit.
  // A texture made for this sculpt goes along (texture.js). One made before the sculpt changed is
  // not sent without asking (spec 342 Gate 9-5): making it again takes a few seconds.
  function sendToMotion(plain) {
    if (!ready()) return;
    var tex = plain === true || !X.texture ? null : X.texture.current();
    if (tex && tex.stale) {
      X.notify('Your sculpt changed since its texture was made. Make the texture again first?', 'info', [
        { label: 'Make it again', fn: function () { X.texture.make().then(function (made) { if (made) sendToMotion(); }); } },
        { label: 'Send without it', fn: function () { sendToMotion(true); } }
      ], true, 'print');
      return;
    }
    toggle(false);
    var now = partsNow();
    if (!now.parts.length) return;
    saveFirst().then(function () {
      X.notify('Getting it ready to animate...', 'info', null, true, 'print');
      var prep = prepare(now.parts, 1);
      var tryAt = function (target) {
        return base64(toGLB(cluster(prep, target), 1.8)).then(function (b64) {
          if (b64.length > 4800000 && target > 5000) return tryAt(Math.floor(target / 2));
          return b64;
        });
      };
      if (!tex) return tryAt(40000);
      return base64(toGLB(tex.mesh, 1.8, tex.png)).then(function (b64) {
        if (b64.length <= 4800000) return b64;
        X.notify('With its texture the model is too big for Mesh2Motion, so it goes with plain colors.', 'info', null, false, 'print-big');
        return tryAt(40000);
      });
    }).then(function (glb) {
      return X.hooks.openInApp('mesh2motion', {
        version: 1, step: 'load-skeleton',
        model: { source: 'upload', path: '', ext: 'glb', glb: glb },
        skeleton: { type: '', hand: '', scale: 1 },
        editFlags: { headWeight: false, headHeight: 1.4, mirror: false },
        boneTransforms: [], animationNames: []
      }, 'Animate my sculpt');
    }).catch(failed);
  }

  // ---- the panel ----

  function textButton(text, title, run) {
    var b = X.ui.h('button', 'sgx-text');
    b.type = 'button';
    b.textContent = text;
    if (title) b.title = title;
    b.addEventListener('mousedown', function (e) { e.preventDefault(); });
    b.addEventListener('click', function () { run(); });
    return b;
  }

  function section(title, help) {
    var s = X.ui.h('div', 'sgx-section');
    var t = X.ui.h('div', 'sgx-section-title');
    t.textContent = title;
    s.appendChild(t);
    if (help) {
      var p = X.ui.h('div', 'sgx-help');
      p.textContent = help;
      s.appendChild(p);
    }
    panel.appendChild(s);
    return s;
  }

  function buildPanel() {
    openBtn = X.ui.button('sgx-toggle sgx-wide', 'M7 9V4h10v5M6 18H4v-7h16v7h-2M7 14h10v6H7z', 'Print');
    openBtn.title = 'Check it for 3D printing, or send it to another app';
    openBtn.addEventListener('click', function () { toggle(); });
    X.ui.slots.shapes.appendChild(openBtn);

    panel = X.ui.h('div', 'sgx-panel sgx-print');
    panel.hidden = true;
    var s = section('Check for 3D printing');
    var label = X.ui.h('label', 'sgx-field');
    var words = X.ui.h('span');
    words.textContent = 'Print height (mm)';
    label.appendChild(words);
    heightInput = X.ui.h('input');
    heightInput.type = 'number';
    heightInput.min = '5';
    heightInput.max = '1000';
    heightInput.step = '1';
    heightInput.value = String(height);
    // Read on every keystroke: Check clicked straight after typing used to run at the old height,
    // because change waits for Enter or a click elsewhere. Shown results follow the new height.
    var again = null;
    var readHeight = function () {
      var v = Math.round(Number(heightInput.value));
      if (!(v >= 5 && v <= 1000) || v === height) return;
      height = v;
      if (X.hooks && X.hooks.markDirty) X.hooks.markDirty();
      if (results.children.length) {
        clearTimeout(again);
        again = setTimeout(check, 500);
      }
    };
    heightInput.addEventListener('input', readHeight);
    heightInput.addEventListener('change', function () {
      readHeight();
      heightInput.value = String(height);
    });
    heightInput.addEventListener('keydown', function (e) {
      if (e.key !== 'Enter') return;
      e.preventDefault();
      readHeight();
      clearTimeout(again);
      check();
    });
    label.appendChild(heightInput);
    s.appendChild(label);
    var row = X.ui.h('div', 'sgx-grid2');
    row.appendChild(textButton('Check', 'Looks for what would go wrong on a 3D printer', check));
    s.appendChild(row);
    results = X.ui.h('div', 'sgx-results');
    s.appendChild(results);

    var send = section('Send to', 'Saves your sculpt first, then opens it in the other app.');
    var grid = X.ui.h('div', 'sgx-grid2');
    grid.appendChild(textButton('3D Printer Sim', 'Watch it print, layer by layer', sendToPrinter));
    grid.appendChild(textButton('Mesh2Motion', 'Give it a skeleton and make it move', sendToMotion));
    send.appendChild(grid);

    panel.addEventListener('keydown', function (e) { e.stopPropagation(); });
    document.body.appendChild(panel);
    document.addEventListener('pointerdown', function (e) {
      if (!panel.hidden && !panel.contains(e.target) && !openBtn.contains(e.target)) toggle(false);
    }, true);
  }

  function toggle(on) {
    panel.hidden = on === undefined ? !panel.hidden : !on;
    X.ui.setPressed(openBtn, !panel.hidden);
    if (!panel.hidden) {
      results.textContent = '';
      X.hideNote('hint');
      placePanel();
    }
  }

  // Never above the tool bar's top: growing upward it covered the Scene and History menus. A
  // long list scrolls inside the panel instead.
  // The heavy-model note sat over Make a texture (Mac pass 18a): like the layers panel, this one
  // ends above any note it overlaps, and scrolls if that leaves too little room.
  function placePanel() {
    var bar = X.ui.bar(), r = bar.getBoundingClientRect(), b = openBtn.getBoundingClientRect();
    panel.style.left = (r.right + 8) + 'px';
    var limit = window.innerHeight - 8, pr = panel.getBoundingClientRect();
    Array.prototype.forEach.call(document.querySelectorAll('.sgx-notes > :not([hidden])'), function (n) {
      var nr = n.getBoundingClientRect();
      if (nr.height && nr.left < pr.right && nr.right > pr.left) limit = Math.min(limit, nr.top - 8);
    });
    panel.style.maxHeight = '';
    var top = Math.max(r.top, Math.min(b.top, limit - panel.offsetHeight));
    panel.style.top = top + 'px';
    panel.style.maxHeight = Math.max(120, limit - top) + 'px';
  }

  X.addTail('print', {
    save: function () { return height !== 60 ? { height: height } : null; },
    load: function (v) {
      var h = v && Number(v.height);
      height = h >= 5 && h <= 1000 ? Math.round(h) : 60;
      if (heightInput) heightInput.value = String(height);
    }
  });

  X.on('tick', function () { if (panel && !panel.hidden) placePanel(); });
  X.ui.whenReady(buildPanel);
  X.print = {
    check: check, flatten: flatten, sendToPrinter: sendToPrinter, sendToMotion: sendToMotion, clearOverlay: clearOverlay, P: P,
    partsNow: partsNow, section: function (t, h) { return section(t, h); }, textButton: textButton,
    button: function () { return openBtn; }, ready: ready, failed: failed, stamp: function () { return stamp(); },
    toggle: function (on) { toggle(on); }
  };
})();
