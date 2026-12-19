// Starter shapes, booleans and mirror (spec 337 C1 to C3). The geometry functions at the top are
// plain arrays in, arrays out, so they run in Node against the real Manifold build too. Meshes
// are made the way the bundle makes them: Mesh (PATCHES.md row 7) for a result, wrapped in a
// Multimesh (row 6) for a new starter shape, the same as addCube.
(function () {
  'use strict';

  var TRI = 4294967295;

  // ---- starter shapes ----

  // A capsule with no poles: a box lattice pushed out onto the shape, so every face is a quad of
  // about the same size and nothing pinches at the ends. Radius 1, straight part 2c long.
  function capsule(n, c) {
    var half = n / 2, k = Math.max(0, Math.round(n * c / 2)), my = n + k;
    var nx = n + 1, ny = my + 1;
    var map = new Int32Array(nx * ny * nx).fill(-1);
    var pos = [], quads = [];
    var warp = function (a) { return Math.tan(a * Math.PI / 4); };

    function vert(i, j, l) {
      var key = i + nx * (j + ny * l);
      if (map[key] >= 0) return map[key];
      var ax = warp(2 * i / n - 1), az = warp(2 * l / n - 1), ay = 0, core;
      if (j <= half) { ay = warp((j - half) / half); core = -c; }
      else if (j >= half + k) { ay = warp((j - half - k) / half); core = c; }
      else core = k ? -c + 2 * c * (j - half) / k : 0;
      var d = Math.sqrt(ax * ax + ay * ay + az * az) || 1;
      map[key] = pos.length / 3;
      pos.push(ax / d, core + ay / d, az / d);
      return map[key];
    }

    var size = [n, my, n];
    for (var axis = 0; axis < 3; axis++) {
      var ua = (axis + 1) % 3, va = (axis + 2) % 3;
      for (var side = 0; side < 2; side++) {
        var fixed = side ? size[axis] : 0;
        for (var u = 0; u < size[ua]; u++) {
          for (var v = 0; v < size[va]; v++) {
            var corners = [[u, v], [u + 1, v], [u + 1, v + 1], [u, v + 1]].map(function (uv) {
              var p = [0, 0, 0];
              p[axis] = fixed; p[ua] = uv[0]; p[va] = uv[1];
              return vert(p[0], p[1], p[2]);
            });
            // (ua, va) turn the right way round the axis for the far side, so the near side flips.
            if (side) quads.push(corners[0], corners[1], corners[2], corners[3]);
            else quads.push(corners[0], corners[3], corners[2], corners[1]);
          }
        }
      }
    }
    return { vertices: new Float32Array(pos), faces: new Uint32Array(quads) };
  }

  // A shape turned around Y from a profile of [radius, y] pairs, top to bottom. A radius of 0
  // is a single point (the cone's tip, the middle of its base), joined by triangles.
  function revolve(profile, segs) {
    var pos = [], faces = [], rows = [];
    profile.forEach(function (p) {
      if (p[0] === 0) { rows.push([pos.length / 3]); pos.push(0, p[1], 0); return; }
      var row = [];
      for (var s = 0; s < segs; s++) {
        var a = 2 * Math.PI * s / segs;
        row.push(pos.length / 3);
        pos.push(p[0] * Math.cos(a), p[1], -p[0] * Math.sin(a));
      }
      rows.push(row);
    });
    for (var r = 0; r + 1 < rows.length; r++) {
      var top = rows[r], bot = rows[r + 1];
      for (var s2 = 0; s2 < segs; s2++) {
        var n2 = (s2 + 1) % segs;
        if (top.length === 1) faces.push(top[0], bot[s2], bot[n2], TRI);
        else if (bot.length === 1) faces.push(top[s2], bot[0], top[n2], TRI);
        else faces.push(top[s2], bot[s2], bot[n2], top[n2]);
      }
    }
    return { vertices: new Float32Array(pos), faces: new Uint32Array(faces) };
  }

  // Rings spaced about one segment apart, so faces stay close to square down the slant.
  function cone(segs) {
    var step = 2 * Math.PI / segs, slant = Math.sqrt(5);
    var n1 = Math.max(4, Math.round(slant / step)), n2 = Math.max(3, Math.round(1 / step));
    var prof = [[0, 1]];
    for (var t = 1; t <= n1; t++) prof.push([t / n1, 1 - 2 * t / n1]);
    for (var b = 1; b < n2; b++) prof.push([1 - b / n2, -1]);
    prof.push([0, -1]);
    return revolve(prof, segs);
  }

  // Stands upright, facing the front view: lying flat it was edge-on and could not be seen.
  function plane(n) {
    var pos = [], faces = [];
    for (var j = 0; j <= n; j++) for (var i = 0; i <= n; i++) pos.push(2 * i / n - 1, 1 - 2 * j / n, 0);
    for (var j2 = 0; j2 < n; j2++) {
      for (var i2 = 0; i2 < n; i2++) {
        var a = j2 * (n + 1) + i2;
        faces.push(a, a + n + 1, a + n + 2, a + 1);
      }
    }
    return { vertices: new Float32Array(pos), faces: new Uint32Array(faces) };
  }

  // ---- mesh data in world space ----

  function det3(m) {
    return m[0] * (m[5] * m[10] - m[6] * m[9]) - m[4] * (m[1] * m[10] - m[2] * m[9]) + m[8] * (m[1] * m[6] - m[2] * m[5]);
  }

  // src: { vertices, faces, colors, materials, nbVertices, nbFaces, matrix }. Positions come
  // out in world space; a mirrored matrix flips each face so it still faces out.
  function toWorld(src) {
    var n = src.nbVertices, v = src.vertices, m = src.matrix, out = new Float32Array(3 * n);
    for (var i = 0; i < n; i++) {
      var x = v[3 * i], y = v[3 * i + 1], z = v[3 * i + 2];
      out[3 * i] = m[0] * x + m[4] * y + m[8] * z + m[12];
      out[3 * i + 1] = m[1] * x + m[5] * y + m[9] * z + m[13];
      out[3 * i + 2] = m[2] * x + m[6] * y + m[10] * z + m[14];
    }
    var faces = src.faces.slice(0, 4 * src.nbFaces);
    if (det3(m) < 0) flipFaces(faces);
    return {
      vertices: out, faces: faces,
      colors: src.colors ? src.colors.slice(0, 3 * n) : null,
      materials: src.materials ? src.materials.slice(0, 3 * n) : null
    };
  }

  function flipFaces(f) {
    for (var i = 0; i < f.length; i += 4) {
      if (f[i + 3] === TRI) { var t = f[i + 1]; f[i + 1] = f[i + 2]; f[i + 2] = t; }
      else { var t2 = f[i + 1]; f[i + 1] = f[i + 3]; f[i + 3] = t2; }
    }
    return f;
  }

  // Mirror copy: across the world X = 0 plane, faces turned back out.
  function mirrorX(w) {
    var v = w.vertices.slice();
    for (var i = 0; i < v.length; i += 3) v[i] = -v[i];
    return { vertices: v, faces: flipFaces(w.faces.slice()), colors: w.colors, materials: w.materials };
  }

  // Nine properties per vertex: position, color, material (roughness, metalness, mask).
  // Manifold carries them through its cuts, so paint and mask survive a Join.
  function toManifoldMesh(wasm, w) {
    var n = w.vertices.length / 3, props = new Float32Array(9 * n);
    for (var i = 0; i < n; i++) {
      props.set(w.vertices.subarray(3 * i, 3 * i + 3), 9 * i);
      if (w.colors) props.set(w.colors.subarray(3 * i, 3 * i + 3), 9 * i + 3);
      else props.fill(1, 9 * i + 3, 9 * i + 6);
      if (w.materials) props.set(w.materials.subarray(3 * i, 3 * i + 3), 9 * i + 6);
      else { props[9 * i + 6] = 0.18; props[9 * i + 7] = 0.08; props[9 * i + 8] = 1; }
    }
    // A quad goes in as two triangles that share the quad's index as their faceID, so the
    // halves a cut leaves alone can be joined back into it (fromManifoldMesh).
    var f = w.faces, nf = f.length / 4, nt = 0, j;
    for (j = 0; j < f.length; j += 4) nt += f[j + 3] === TRI ? 1 : 2;
    var tris = new Uint32Array(3 * nt), ids = new Uint32Array(nt), t = 0;
    for (j = 0; j < nf; j++) {
      var o = 4 * j;
      tris[3 * t] = f[o]; tris[3 * t + 1] = f[o + 1]; tris[3 * t + 2] = f[o + 2]; ids[t++] = j;
      if (f[o + 3] !== TRI) { tris[3 * t] = f[o]; tris[3 * t + 1] = f[o + 2]; tris[3 * t + 2] = f[o + 3]; ids[t++] = j; }
    }
    var mesh = new wasm.Mesh({ numProp: 9, vertProperties: props, triVerts: tris, faceID: ids });
    mesh.merge();
    return new wasm.Manifold(mesh);
  }

  // Manifold splits a vertex where its properties differ on two sides (a paint edge). Those
  // copies are joined back here, or the sculpt would tear along every paint edge.
  function fromManifoldMesh(mesh) {
    var np = mesh.numProp, vp = mesh.vertProperties, tv = mesh.triVerts;
    var total = vp.length / np, rep = new Uint32Array(total);
    for (var i = 0; i < total; i++) rep[i] = i;
    var from = mesh.mergeFromVert || [], to = mesh.mergeToVert || [];
    for (var m = 0; m < from.length; m++) rep[from[m]] = to[m];
    var index = new Int32Array(total).fill(-1), count = 0;
    var faces = new Uint32Array(tv.length / 3 * 4);
    for (var t = 0, f = 0; t < tv.length; t += 3, f += 4) {
      for (var c = 0; c < 3; c++) {
        var r = rep[tv[t + c]];
        if (index[r] < 0) index[r] = count++;
        faces[f + c] = index[r];
      }
      faces[f + 3] = TRI;
    }
    faces = rejoin(faces, mesh.faceID, mesh.runIndex);
    var v = new Float32Array(3 * count), col = new Float32Array(3 * count), mat = new Float32Array(3 * count);
    for (var k = 0; k < total; k++) {
      var at = index[k];
      if (at < 0) continue;
      var o = k * np;
      v[3 * at] = vp[o]; v[3 * at + 1] = vp[o + 1]; v[3 * at + 2] = vp[o + 2];
      if (np >= 9) {
        col[3 * at] = vp[o + 3]; col[3 * at + 1] = vp[o + 4]; col[3 * at + 2] = vp[o + 5];
        mat[3 * at] = vp[o + 6]; mat[3 * at + 1] = vp[o + 7]; mat[3 * at + 2] = vp[o + 8];
      }
    }
    return { vertices: v, faces: faces, colors: np >= 9 ? col : null, materials: np >= 9 ? mat : null };
  }

  // Two triangles of one run with the same faceID that share an edge were one quad going in
  // (toManifoldMesh). Joined back, a cut no longer doubles the face count of the whole shape,
  // which made every stroke and every later cut slower (Mac pass 13a: 1.57M quads came back as
  // 2.8M triangles). The quad keeps the diagonal it was split on. A faceID with three or more
  // triangles was cut through and stays triangles.
  function rejoin(faces, fid, runs) {
    if (!fid || !runs || runs.length < 2) return faces;
    var nt = faces.length / 4, gone = new Uint8Array(nt), quad = new Int32Array(nt).fill(-1), quads = [], joined = 0;
    for (var r = 0; r + 1 < runs.length; r++) {
      var t0 = runs[r] / 3, t1e = runs[r + 1] / 3, top = 0, t;
      for (t = t0; t < t1e; t++) if (fid[t] > top) top = fid[t];
      // typed arrays, not Maps: a 1.5M-quad shape is 3M triangles here
      var first = new Int32Array(top + 1).fill(-1), second = new Int32Array(top + 1).fill(-1), many = new Uint8Array(top + 1);
      for (t = t0; t < t1e; t++) {
        var k = fid[t];
        if (many[k]) continue;
        if (first[k] < 0) first[k] = t;
        else if (second[k] < 0) second[k] = t;
        else many[k] = 1;
      }
      for (var key = 0; key <= top; key++) {
        var t2 = second[key];
        if (t2 < 0 || many[key]) continue;
        var t1 = first[key], o1 = 4 * t1, o2 = 4 * t2;
        pair: for (var i = 0; i < 3; i++) {
          var x = faces[o1 + i], y = faces[o1 + (i + 1) % 3], p = faces[o1 + (i + 2) % 3];
          for (var m = 0; m < 3; m++) {
            if (faces[o2 + m] !== y || faces[o2 + (m + 1) % 3] !== x) continue;
            var d = faces[o2 + (m + 2) % 3];
            if (d === p || d === x || d === y) break pair;
            quad[t1] = quads.length;
            quads.push(y, p, x, d);
            gone[t2] = 1;
            joined++;
            break pair;
          }
        }
      }
    }
    if (!joined) return faces;
    var out = new Uint32Array(4 * (nt - joined)), o = 0;
    for (var q = 0; q < nt; q++) {
      if (gone[q]) continue;
      if (quad[q] >= 0) { for (var c = 0; c < 4; c++) out[o + c] = quads[quad[q] + c]; }
      else { out[o] = faces[4 * q]; out[o + 1] = faces[4 * q + 1]; out[o + 2] = faces[4 * q + 2]; out[o + 3] = TRI; }
      o += 4;
    }
    return out;
  }

  // half: one side of a shape, cut at x = 0 and capped. The cap goes and the rest is mirrored
  // onto the other side, sharing the points on the middle line. Joining two solids instead left
  // a double row of points there, which cracked open under the next stroke.
  function symmetrize(half, eps) {
    var v = half.vertices, f = half.faces, n = v.length / 3, i, j, c;
    var onLine = new Uint8Array(n);
    for (i = 0; i < n; i++) if (Math.abs(v[3 * i]) <= eps) onLine[i] = 1;
    var keep = [];
    for (j = 0; j < f.length; j += 4) {
      var cap = onLine[f[j]] && onLine[f[j + 1]] && onLine[f[j + 2]] && (f[j + 3] === TRI || onLine[f[j + 3]]);
      if (!cap) keep.push(j);
    }
    var index = new Int32Array(n).fill(-1), count = 0;
    keep.forEach(function (at) {
      for (c = 0; c < 4; c++) {
        var k = f[at + c];
        if (k !== TRI && index[k] < 0) index[k] = count++;
      }
    });
    var twin = new Int32Array(n).fill(-1), total = count;
    for (i = 0; i < n; i++) if (index[i] >= 0) twin[i] = onLine[i] ? index[i] : total++;
    var out = new Float32Array(3 * total);
    var col = half.colors ? new Float32Array(3 * total) : null, mat = half.materials ? new Float32Array(3 * total) : null;
    for (i = 0; i < n; i++) {
      if (index[i] < 0) continue;
      var x = onLine[i] ? 0 : v[3 * i];
      [index[i], twin[i]].forEach(function (at, side) {
        out[3 * at] = side ? -x : x; out[3 * at + 1] = v[3 * i + 1]; out[3 * at + 2] = v[3 * i + 2];
        if (col) col.set(half.colors.subarray(3 * i, 3 * i + 3), 3 * at);
        if (mat) mat.set(half.materials.subarray(3 * i, 3 * i + 3), 3 * at);
      });
    }
    var faces = new Uint32Array(8 * keep.length);
    keep.forEach(function (at, q) {
      var a = 4 * q, b = 4 * (q + keep.length);
      for (c = 0; c < 4; c++) {
        var k = f[at + c];
        faces[a + c] = k === TRI ? TRI : index[k];
        faces[b + c] = k === TRI ? TRI : twin[k];
      }
    });
    flipFaces(faces.subarray(4 * keep.length));
    return { vertices: out, faces: faces, colors: col, materials: mat };
  }

  var G = {
    TRI: TRI, capsule: capsule, cone: cone, plane: plane, revolve: revolve, toWorld: toWorld, symmetrize: symmetrize,
    flipFaces: flipFaces, mirrorX: mirrorX, rejoin: rejoin, toManifoldMesh: toManifoldMesh, fromManifoldMesh: fromManifoldMesh
  };
  if (typeof module !== 'undefined' && module.exports) { module.exports = G; return; }

  // ---- in the app ----

  var X = window.sculptExt;
  X.geo = G;

  function app() { return X.app(); }

  function source(mesh) {
    return {
      vertices: mesh.getVertices(), faces: mesh.getFaces(), colors: mesh.getColors(), materials: mesh.getMaterials(),
      nbVertices: mesh.getNbVertices(), nbFaces: mesh.getNbFaces(), matrix: mesh.getMatrix()
    };
  }

  function makeMesh(data, like) {
    var m = new window.__sgMesh(app()._gl);
    m.setVertices(data.vertices);
    m.setFaces(data.faces);
    if (data.colors) m.setColors(data.colors);
    if (data.materials) m.setMaterials(data.materials);
    m.init();
    m.initRender();
    if (like) m.copyRenderConfig(like);
    return m;
  }

  function bound(meshes) {
    var b = [Infinity, Infinity, Infinity, -Infinity, -Infinity, -Infinity];
    meshes.forEach(function (m) {
      var w = m.computeWorldBound();
      for (var i = 0; i < 3; i++) { b[i] = Math.min(b[i], w[i]); b[i + 3] = Math.max(b[i + 3], w[i + 3]); }
    });
    return b;
  }

  // A new shape goes beside the others, not inside them, where a small one would be hidden.
  function placeBeside(mesh, others) {
    if (!others.length) return;
    var b = bound(others), own = mesh.computeWorldBound().slice();
    var gap = 0.1 * (own[3] - own[0]);
    mesh.getMatrix()[12] += b[3] - own[0] + gap;
    var a = app(), p = a.getCamera().project(mesh.computeWorldBound().slice(3));
    var c = a.getCanvas ? a.getCanvas() : document.getElementById('canvas');
    if (!c || p[0] < 0 || p[0] > c.width || p[1] < 0 || p[1] > c.height) a.resetCameraMeshes(a.getMeshes());
  }

  var SHAPES = {
    sphere: function (a) { return a.addSphere(); },
    cube: function (a) { return a.addCube(); },
    cylinder: function (a) { return a.addCylinder(); },
    torus: function (a) { a.addTorus(); return a.getMeshes()[a.getMeshes().length - 1]; },
    cone: function (a) { return addOwn(a, cone(256), 0.7); },
    capsule: function (a) { return addOwn(a, capsule(64, 1), 0.7); },
    plane: function (a) { return addOwn(a, plane(160), 1); }
  };

  function addOwn(a, data, scale) {
    var mesh = new window.__sgMulti(makeMesh(data));
    mesh.normalizeSize();
    var m = mesh.getMatrix();
    for (var i = 0; i < 12; i++) if (i % 4 !== 3) m[i] *= scale;
    return a.addNewMesh(mesh);
  }

  function addShape(name, title) {
    var a = app();
    if (!a) return;
    var before = a.getMeshes().slice();
    var mesh = SHAPES[name](a);
    if (mesh) {
      // Only for the open-edge note; not saved, so a reloaded shape is named by number.
      if (title) mesh.sgxName = 'The ' + title.toLowerCase();
      placeBeside(mesh, before);
    }
    a.render();
  }

  // ---- Blend into one: the bundle's own voxel remesh on several meshes ----

  function picked() {
    var a = app();
    return a ? a.getSelectedMeshes().slice() : [];
  }

  function blend() {
    var a = app(), g = X.gui(), topo = g && g._ctrlTopology;
    if (!a || !topo) return;
    var list = picked();
    if (list.length < 2) list = a.getMeshes().slice();
    if (list.length < 2) {
      X.notify('There is only one shape. Add another one first, then blend them.', 'info', null, false, 'shapes');
      return;
    }
    if (X.layers && !X.layers.guard(list, blend)) return;
    var keep = a.getMesh() && list.indexOf(a.getMesh()) >= 0 ? a.getMesh() : list[list.length - 1];
    a._selectMeshes.length = 0;
    list.forEach(function (m) { a._selectMeshes.push(m); });
    a._mesh = keep;
    working('Blending...', function () { topo.remesh(); });
  }

  // ---- booleans and Make symmetric, through Manifold ----

  var wasmPromise = null;
  function manifold() {
    if (!wasmPromise) {
      var url = new URL('vendor/manifold/manifold.js', document.baseURI).href;
      wasmPromise = import(url).then(function (mod) { return mod.default(); }).then(function (w) {
        w.setup();
        return w;
      });
      wasmPromise.catch(function () { wasmPromise = null; });
    }
    return wasmPromise;
  }

  // Gives the note a frame to show before a long, blocking job.
  function working(text, job) {
    X.notify(text, 'info', null, true, 'shapes');
    setTimeout(function () {
      try { job(); X.hideNote('shapes'); }
      catch (err) {
        console.error('[sculptgl ext] shapes', err);
        X.notify('That did not work on these shapes.', 'error', null, false, 'shapes');
      }
    }, 30);
  }

  function openNote(names) {
    X.notify(names + ' has a hole or an open edge, so it cannot be joined, cut or mirrored this way. Blend into one works on any shape.',
      'error', [{ label: 'Blend into one', fn: blend }], false, 'shapes');
  }

  // Swaps the sources for the result in one undo step, the way the bundle's remesh does.
  function replace(sources, data, like) {
    var a = app(), list = a.getMeshes();
    var result = makeMesh(data, like);
    sources.forEach(function (m) { list.splice(a.getIndexMesh(m), 1); });
    a.getStateManager().pushStateAddRemove(result, sources.slice());
    list.push(result);
    a.setMesh(result);
    return result;
  }

  function label(m, i) { return m.sgxName || 'Shape ' + (app().getMeshes().indexOf(m) + 1 || i + 1); }

  // Set when a shape was refused for being open, which already has its own note.
  var refused = false;
  function toSolid(w, mesh, i) {
    try { return G.toManifoldMesh(w, G.toWorld(source(mesh))); }
    catch (err) { refused = true; openNote(label(mesh, i)); err.sgxOpen = true; throw err; }
  }

  function boolean(op) {
    var a = app();
    if (!a) return;
    var list = picked(), knife = a.getMesh();
    if (list.length < 2) {
      X.notify('Pick two shapes: click one, then hold Shift and click the other.', 'info', null, false, 'shapes');
      return;
    }
    if (X.layers && !X.layers.guard(list, function () { boolean(op); })) return;
    X.notify('Working...', 'info', null, true, 'shapes');
    manifold().then(function (w) {
      setTimeout(function () { runBoolean(w, op, list, knife); }, 30);
    }, function (err) {
      console.error('[sculptgl ext] manifold', err);
      X.notify('The cutting tool did not load. Check the connection and try again.', 'error', null, false, 'shapes');
    });
  }

  function runBoolean(w, op, list, knife) {
    var made = [];
    refused = false;
    try {
      var solids = [];
      for (var i = 0; i < list.length; i++) {
        var s = toSolid(w, list[i], i);
        made.push(s);
        solids.push(s);
      }
      var result;
      if (op === 'join') result = w.Manifold.union(solids);
      else if (op === 'overlap') result = w.Manifold.intersection(solids);
      else {
        var k = list.indexOf(knife);
        var cutter = solids.splice(k, 1)[0];
        var rest = solids.length > 1 ? w.Manifold.union(solids) : solids[0];
        if (rest !== solids[0]) made.push(rest);
        result = w.Manifold.difference([rest, cutter]);
      }
      made.push(result);
      if (result.isEmpty()) {
        X.notify(op === 'overlap' ? 'These shapes do not overlap, so nothing is left.' : 'Nothing is left.',
          'info', null, false, 'shapes');
        return;
      }
      replace(list, G.fromManifoldMesh(result.getMesh()), knife);
      X.hideNote('shapes');
    } catch (err) {
      if (!refused) {
        console.error('[sculptgl ext] boolean', err);
        X.notify('That did not work on these shapes.', 'error', null, false, 'shapes');
      }
    } finally {
      made.forEach(function (m) { try { m.delete(); } catch (e) { /* already freed */ } });
    }
  }

  function mirrorCopy() {
    var a = app();
    if (!a || !a.getMesh()) return;
    var made = picked().map(function (m) {
      var copy = makeMesh(G.mirrorX(G.toWorld(source(m))), m);
      a.getMeshes().push(copy);
      return copy;
    });
    a.getStateManager().pushStateAdd(made);
    a.setMesh(made[made.length - 1]);
  }

  // Keeps the half of the shape on the right of the screen and mirrors it onto the other side.
  function makeSymmetric() {
    var a = app(), mesh = a && a.getMesh();
    if (!mesh) return;
    if (X.layers && !X.layers.guard([mesh], makeSymmetric)) return;
    var cam = a.getCamera();
    var plus = cam.project([1, 0, 0])[0] >= cam.project([-1, 0, 0])[0];
    X.notify('Working...', 'info', null, true, 'shapes');
    manifold().then(function (w) {
      setTimeout(function () {
        var made = [];
        refused = false;
        try {
          var solid = toSolid(w, mesh, 0);
          made.push(solid);
          var half = solid.trimByPlane({ x: plus ? 1 : -1, y: 0, z: 0 }, 0);
          made.push(half);
          if (half.isEmpty()) {
            X.notify('The shape is all on one side of the middle line. Move it so the middle line runs through it.',
              'info', null, false, 'shapes');
            return;
          }
          var data = G.fromManifoldMesh(half.getMesh()), b = bound([mesh]);
          var size = Math.max(b[3] - b[0], b[4] - b[1], b[5] - b[2]);
          replace([mesh], G.symmetrize(data, 1e-5 * size), mesh);
          X.hideNote('shapes');
        } catch (err) {
          if (!refused) {
            console.error('[sculptgl ext] symmetric', err);
            X.notify('That did not work on this shape.', 'error', null, false, 'shapes');
          }
        } finally {
          made.forEach(function (m) { try { m.delete(); } catch (e) { /* already freed */ } });
        }
      }, 30);
    }, function () {
      X.notify('The mirror tool did not load. Check the connection and try again.', 'error', null, false, 'shapes');
    });
  }

  // ---- the Shapes panel ----

  var panel, openBtn, panelReady = [];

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
    var grid = X.ui.h('div', 'sgx-grid2');
    s.appendChild(grid);
    panel.appendChild(s);
    return grid;
  }

  function buildPanel() {
    openBtn = X.ui.button('sgx-toggle sgx-wide', 'M4 4h7v7H4zM13 13h7v7h-7zM16.5 4a3.5 3.5 0 1 0 .01 0M4 20l3.5-7 3.5 7z',
      'Shapes');
    openBtn.title = 'Add shapes, join them, cut with them, mirror them';
    openBtn.addEventListener('click', function () { toggle(); });
    X.ui.slots.shapes.appendChild(openBtn);

    panel = X.ui.h('div', 'sgx-panel');
    panel.hidden = true;
    var add = section('Add a shape');
    [['Sphere', 'sphere'], ['Cube', 'cube'], ['Cylinder', 'cylinder'], ['Cone', 'cone'], ['Capsule', 'capsule'],
      ['Ring', 'torus'], ['Flat sheet', 'plane']].forEach(function (s) {
      add.appendChild(textButton(s[0], null, function () { addShape(s[1], s[0]); }));
    });
    var combine = section('Put shapes together', 'Click a shape, then hold Shift and click more. Transform moves the one you picked.');
    combine.appendChild(textButton('Blend into one', 'Melts the picked shapes (or all of them) into one smooth shape', blend));
    combine.appendChild(textButton('Join', 'Joins the picked shapes into one, keeping their surfaces', function () { boolean('join'); }));
    combine.appendChild(textButton('Cut', 'The shape you clicked last cuts its way out of the others', function () { boolean('cut'); }));
    combine.appendChild(textButton('Keep overlap', 'Keeps only where the picked shapes overlap', function () { boolean('overlap'); }));
    var mirror = section('Mirror');
    mirror.appendChild(textButton('Mirror copy', 'A mirrored copy on the other side of the middle line', mirrorCopy));
    mirror.appendChild(textButton('Make symmetric', 'Keeps the half on the right of the screen and mirrors it onto the left', makeSymmetric));

    panel.addEventListener('keydown', function (e) { e.stopPropagation(); });
    document.body.appendChild(panel);
    panelReady.forEach(function (f) { f(); });
    panelReady = null;
    document.addEventListener('pointerdown', function (e) {
      if (!panel.hidden && !panel.contains(e.target) && !openBtn.contains(e.target)) toggle(false);
    }, true);
  }

  function toggle(on) {
    panel.hidden = on === undefined ? !panel.hidden : !on;
    X.ui.setPressed(openBtn, !panel.hidden);
    if (!panel.hidden) {
      X.hideNote('hint');
      // the Layers panel opens in the same place
      if (X.layers) X.layers.toggle(false);
      placePanel();
    }
  }

  function placePanel() {
    var bar = X.ui.bar(), r = bar.getBoundingClientRect(), b = openBtn.getBoundingClientRect();
    panel.style.left = (r.right + 8) + 'px';
    panel.style.top = Math.max(8, Math.min(b.top, window.innerHeight - panel.offsetHeight - 8)) + 'px';
  }

  X.on('tick', function () { if (panel && !panel.hidden) placePanel(); });
  X.ui.whenReady(buildPanel);
  X.shapes = {
    add: addShape, blend: blend, boolean: boolean, mirrorCopy: mirrorCopy, makeSymmetric: makeSymmetric,
    // for print.js
    manifold: manifold, source: source, makeMesh: makeMesh, label: label,
    // for cut.js
    bound: bound, toSolid: toSolid, section: section, textButton: textButton, toggle: function (on) { toggle(on); },
    whenPanel: function (f) { if (panelReady) panelReady.push(f); else f(); }
  };
})();
