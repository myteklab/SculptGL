// Spec 342 H2: Paint on the texture. The sculpt itself gets texture corners (unwrap() from
// texture.js on its own faces) through the bundle's OBJ path, initTexCoordsDataFromOBJData, which
// adds a copy of each vertex on a seam. The bundle's UV shader then draws the shape with an image of
// ours (sculptgl.js patch 10), and the Paint tool's dabs go into that image instead of the points:
// every texel of the faces under the brush, worked out on its own triangle, so a stroke crosses a
// seam without a line. The points keep their texture corners while they are sculpted; anything
// that makes new points turns the texture off first and puts its paint on the points.
(function () {
  'use strict';

  var TRI = 4294967295, TILE = 64;

  // The faces as triangles. A quad's two halves are tied, for unwrap() to keep in one chart.
  function triangles(faces, nf) {
    var n = 0, i;
    for (i = 0; i < nf; i++) n += faces[4 * i + 3] === TRI ? 1 : 2;
    var tv = new Uint32Array(3 * n), tie = new Int32Array(n).fill(-1), first = new Uint32Array(nf), t = 0;
    for (i = 0; i < nf; i++) {
      var a = faces[4 * i], b = faces[4 * i + 1], c = faces[4 * i + 2], d = faces[4 * i + 3];
      first[i] = t;
      tv[3 * t] = a; tv[3 * t + 1] = b; tv[3 * t + 2] = c; t++;
      if (d !== TRI) {
        tv[3 * t] = a; tv[3 * t + 1] = c; tv[3 * t + 2] = d;
        tie[t - 1] = t; tie[t] = t - 1; t++;
      }
    }
    return { tv: tv, tie: tie, first: first };
  }

  // Texture corners laid out like the faces, four to a face, as initTexCoordsDataFromOBJData reads them.
  function uvFaces(faces, nf, T, u) {
    var out = new Uint32Array(4 * nf);
    for (var i = 0; i < nf; i++) {
      var t = T.first[i];
      out[4 * i] = u.tv[3 * t]; out[4 * i + 1] = u.tv[3 * t + 1]; out[4 * i + 2] = u.tv[3 * t + 2];
      out[4 * i + 3] = faces[4 * i + 3] === TRI ? TRI : u.tv[3 * (t + 1) + 2];
    }
    return out;
  }

  // fn(texel, wa, wb, wc, A, B, C) for one triangle's texels: those inside it, or (edge) those up
  // to a texel outside, with the weights pulled back onto it. Filtering reads a texel past a
  // chart's edge, so those take the paint of the nearest point on the triangle.
  function cover(U, S, ta, tb, tc, edge, fn, A, B, C) {
    var ax = U[2 * ta] * S, ay = U[2 * ta + 1] * S, bx = U[2 * tb] * S, by = U[2 * tb + 1] * S, cx = U[2 * tc] * S, cy = U[2 * tc + 1] * S;
    var area = (bx - ax) * (cy - ay) - (cx - ax) * (by - ay);
    if (Math.abs(area) < 1e-12) return;
    var m = edge ? 1 : 0;
    var x0 = Math.max(0, Math.floor(Math.min(ax, bx, cx) - m)), x1 = Math.min(S - 1, Math.ceil(Math.max(ax, bx, cx) + m));
    var y0 = Math.max(0, Math.floor(Math.min(ay, by, cy) - m)), y1 = Math.min(S - 1, Math.ceil(Math.max(ay, by, cy) + m));
    // a weight times the triangle's height over that edge is the distance from the edge in texels
    var A2 = Math.abs(area);
    var ha = A2 / (Math.hypot(cx - bx, cy - by) || 1), hb = A2 / (Math.hypot(ax - cx, ay - cy) || 1), hc = A2 / (Math.hypot(bx - ax, by - ay) || 1);
    for (var y = y0; y <= y1; y++) {
      for (var x = x0; x <= x1; x++) {
        var qx = x + 0.5, qy = y + 0.5;
        var wa = ((bx - qx) * (cy - qy) - (cx - qx) * (by - qy)) / area;
        var wb = ((cx - qx) * (ay - qy) - (ax - qx) * (cy - qy)) / area;
        var wc = 1 - wa - wb;
        var inside = wa >= -1e-6 && wb >= -1e-6 && wc >= -1e-6;
        if (!edge) {
          if (inside) fn(y * S + x, wa, wb, wc, A, B, C);
          continue;
        }
        if (inside || wa * ha < -1 || wb * hb < -1 || wc * hc < -1) continue;
        wa = Math.max(wa, 0); wb = Math.max(wb, 0); wc = Math.max(wc, 0);
        var s = wa + wb + wc;
        fn(y * S + x, wa / s, wb / s, wc / s, A, B, C);
      }
    }
  }

  function forFaces(F, Q, U, S, list, count, edge, fn) {
    for (var i = 0; i < count; i++) {
      var j = 4 * (list ? list[i] : i);
      cover(U, S, Q[j], Q[j + 1], Q[j + 2], edge, fn, F[j], F[j + 1], F[j + 2]);
      if (F[j + 3] !== TRI) cover(U, S, Q[j], Q[j + 2], Q[j + 3], edge, fn, F[j], F[j + 2], F[j + 3]);
    }
  }

  // The shape's point colors laid into a new image, as the texture starts out.
  function fromColors(F, Q, U, nf, S, colors, dilate) {
    var rgba = new Uint8ClampedArray(4 * S * S), filled = new Uint8Array(S * S);
    var put = function (o, wa, wb, wc, A, B, C) {
      if (filled[o]) return;
      filled[o] = 1;
      var q = 4 * o;
      for (var k = 0; k < 3; k++) rgba[q + k] = 255 * (wa * colors[3 * A + k] + wb * colors[3 * B + k] + wc * colors[3 * C + k]) + 0.5;
      rgba[q + 3] = 255;
    };
    forFaces(F, Q, U, S, null, nf, false, put);
    forFaces(F, Q, U, S, null, nf, true, put);
    if (dilate) dilate(rgba, filled, S, 3);
    // the space between charts takes the average, for the GPU's smaller copies of the image
    var sum = [0, 0, 0], n = 0, i;
    for (i = 0; i < S * S; i++) if (filled[i]) { sum[0] += rgba[4 * i]; sum[1] += rgba[4 * i + 1]; sum[2] += rgba[4 * i + 2]; n++; }
    for (i = 0; i < S * S; i++) {
      if (filled[i]) continue;
      rgba[4 * i] = n ? sum[0] / n : 200; rgba[4 * i + 1] = n ? sum[1] / n : 200; rgba[4 * i + 2] = n ? sum[2] / n : 200; rgba[4 * i + 3] = 255;
    }
    return rgba;
  }

  // One dab of the brush, the bundle's own paint falloff (PaintTool.paint) per texel instead of per
  // point. A texel is painted at most once a dab (seen[] holds the dab's id): the edge pass would
  // paint some twice and leave a darker line along every triangle. b: { c, r2, color (0..1),
  // amount, power } or { all: true, color }, plus alpha(x, y, z) and touch(texel), both optional.
  // Returns the first and last row changed, or null.
  function dab(m, list, count, S, rgba, seen, id, b) {
    var P = m.P, M = m.mats, r = Math.sqrt(b.r2 || 0), y0 = S, y1 = -1;
    var cr = 255 * b.color[0], cg = 255 * b.color[1], cb = 255 * b.color[2];
    var put = function (o, wa, wb, wc, A, B, C) {
      if (seen[o] === id) return;
      seen[o] = id;
      var a3 = 3 * A, b3 = 3 * B, c3 = 3 * C, k = 1;
      var px = wa * P[a3] + wb * P[b3] + wc * P[c3], py = wa * P[a3 + 1] + wb * P[b3 + 1] + wc * P[c3 + 1], pz = wa * P[a3 + 2] + wb * P[b3 + 2] + wc * P[c3 + 2];
      if (!b.all) {
        var dx = px - b.c[0], dy = py - b.c[1], dz = pz - b.c[2], d = Math.sqrt(dx * dx + dy * dy + dz * dz) / r;
        if (d >= 1) return;
        k = Math.pow(1 - d, b.power) * b.amount;
      }
      if (M) k *= wa * M[a3 + 2] + wb * M[b3 + 2] + wc * M[c3 + 2];
      if (b.alpha) k *= b.alpha(px, py, pz);
      if (!(k > 0)) return;
      if (k > 1) k = 1;
      if (b.touch) b.touch(o);
      var q = 4 * o, l = 1 - k;
      rgba[q] = rgba[q] * l + cr * k; rgba[q + 1] = rgba[q + 1] * l + cg * k; rgba[q + 2] = rgba[q + 2] * l + cb * k;
      var y = (o / S) | 0;
      if (y < y0) y0 = y;
      if (y > y1) y1 = y;
    };
    forFaces(m.faces, m.uvf, m.U, S, list, count, false, put);
    forFaces(m.faces, m.uvf, m.U, S, list, count, true, put);
    return y1 < 0 ? null : [y0, y1];
  }

  function texel(rgba, S, u, v, out) {
    var x = Math.min(S - 1, Math.max(0, Math.floor(u * S))), y = Math.min(S - 1, Math.max(0, Math.floor(v * S))), q = 4 * (y * S + x);
    out[0] = rgba[q] / 255; out[1] = rgba[q + 1] / 255; out[2] = rgba[q + 2] / 255;
    return out;
  }

  function smooth(rgba, S, u, v, out) {
    var fx = u * S - 0.5, fy = v * S - 0.5, x = Math.floor(fx), y = Math.floor(fy), ax = fx - x, ay = fy - y;
    out[0] = out[1] = out[2] = 0;
    for (var j = 0; j < 2; j++) for (var i = 0; i < 2; i++) {
      var w = (i ? ax : 1 - ax) * (j ? ay : 1 - ay), q = 4 * (Math.min(S - 1, Math.max(0, y + j)) * S + Math.min(S - 1, Math.max(0, x + i)));
      out[0] += w * rgba[q]; out[1] += w * rgba[q + 1]; out[2] += w * rgba[q + 2];
    }
    out[0] /= 255; out[1] /= 255; out[2] /= 255;
    return out;
  }

  // The image's paint back on the points, each the average of its corners' texels.
  function toColors(F, Q, U, nf, nv, S, rgba) {
    var out = new Float32Array(3 * nv), cnt = new Uint16Array(nv), c = [0, 0, 0];
    for (var i = 0; i < 4 * nf; i++) {
      var v = F[i];
      if (v === TRI) continue;
      smooth(rgba, S, U[2 * Q[i]], U[2 * Q[i] + 1], c);
      out[3 * v] += c[0]; out[3 * v + 1] += c[1]; out[3 * v + 2] += c[2];
      if (cnt[v] < 65535) cnt[v]++;
    }
    for (v = 0; v < nv; v++) if (cnt[v]) { out[3 * v] /= cnt[v]; out[3 * v + 1] /= cnt[v]; out[3 * v + 2] /= cnt[v]; }
    return out;
  }

  // Where point p falls on face f, as texture coordinates (for the color picker).
  function uvAt(P, F, Q, U, f, p) {
    var j = 4 * f, tris = [[0, 1, 2]];
    if (F[j + 3] !== TRI) tris.push([0, 2, 3]);
    var best = null, bestMin = -Infinity;
    tris.forEach(function (t) {
      var a = 3 * F[j + t[0]], b = 3 * F[j + t[1]], c = 3 * F[j + t[2]];
      var e0 = [P[b] - P[a], P[b + 1] - P[a + 1], P[b + 2] - P[a + 2]], e1 = [P[c] - P[a], P[c + 1] - P[a + 1], P[c + 2] - P[a + 2]];
      var e2 = [p[0] - P[a], p[1] - P[a + 1], p[2] - P[a + 2]];
      var d00 = dot(e0, e0), d01 = dot(e0, e1), d11 = dot(e1, e1), d20 = dot(e2, e0), d21 = dot(e2, e1), den = d00 * d11 - d01 * d01;
      if (!den) return;
      var wb = (d11 * d20 - d01 * d21) / den, wc = (d00 * d21 - d01 * d20) / den, wa = 1 - wb - wc;
      var lo = Math.min(wa, wb, wc);
      if (lo <= bestMin) return;
      bestMin = lo;
      var ta = Q[j + t[0]], tb = Q[j + t[1]], tc = Q[j + t[2]];
      best = [wa * U[2 * ta] + wb * U[2 * tb] + wc * U[2 * tc], wa * U[2 * ta + 1] + wb * U[2 * tb + 1] + wc * U[2 * tc + 1]];
    });
    return best;
  }
  function dot(a, b) { return a[0] * b[0] + a[1] * b[1] + a[2] * b[2]; }

  // The bundle's allocateArrays sizes the point arrays for the seam copies, but it also empties the
  // ring and edge arrays that initTopology fills, and initTopology reorders the points, which would
  // scramble every undo step already on the stack. So only the four arrays grow, here.
  function giveUV(m, uv, uvf) {
    var n = m.getNbVertices(), md = m.getMeshData();
    m.initTexCoordsDataFromOBJData(uv, uvf);
    var t = m.getNbTexCoords();
    ['_verticesXYZ', '_normalsXYZ', '_colorsRGB', '_materialsPBR'].forEach(function (k) {
      var a = new Float32Array(3 * t);
      a.set(md[k].subarray(0, 3 * n));
      md[k] = a;
    });
    m.initRenderTriangles();
  }

  var M = { triangles: triangles, uvFaces: uvFaces, giveUV: giveUV, fromColors: fromColors, dab: dab, toColors: toColors, uvAt: uvAt, texel: texel };
  if (typeof window === 'undefined') { module.exports = M; return; }

  // ---- in the app ----

  var X = window.sculptExt, UV = 4, MATCAP = 5, PBR = 0;
  function app() { return X.app(); }

  function painting(m) { return !!(m && m._sgxPaint && m._sgxTex && m.getShaderType() === UV && m.hasUV()); }

  function newPaint(m, S, rgba) {
    var p = { S: S, rgba: rgba, seen: new Int32Array(S * S), id: 0, gl: m.getGL(), tex: null, prev: null, off: null, version: 1, png: null, pngVersion: 0 };
    m._sgxPaint = p;
    own(m);
    upload(p);
    m._sgxTex = p.tex;
    return p;
  }

  // Rows y0..y1 of the image to the GPU, all of it without them. The bundle turns UNPACK_FLIP_Y on
  // for its pictures, and our rows are already in texture order.
  function upload(p, y0, y1) {
    var gl = p.gl, S = p.S, whole = y0 === undefined;
    if (!gl) return;
    if (!p.tex) {
      p.tex = gl.createTexture();
      whole = true;
    }
    gl.bindTexture(gl.TEXTURE_2D, p.tex);
    var flip = gl.getParameter(gl.UNPACK_FLIP_Y_WEBGL);
    gl.pixelStorei(gl.UNPACK_FLIP_Y_WEBGL, false);
    if (whole) {
      gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, S, S, 0, gl.RGBA, gl.UNSIGNED_BYTE, new Uint8Array(p.rgba.buffer));
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR_MIPMAP_LINEAR);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
    } else {
      gl.texSubImage2D(gl.TEXTURE_2D, 0, 0, y0, S, y1 - y0 + 1, gl.RGBA, gl.UNSIGNED_BYTE,
        new Uint8Array(p.rgba.buffer, 4 * S * y0, 4 * S * (y1 - y0 + 1)));
    }
    gl.pixelStorei(gl.UNPACK_FLIP_Y_WEBGL, flip);
    gl.generateMipmap(gl.TEXTURE_2D);
    gl.bindTexture(gl.TEXTURE_2D, null);
  }

  function meshData(m) {
    return { P: m.getVertices(), faces: m.getFaces(), uvf: m.getFacesTexCoord(), U: m.getTexCoords(), mats: m.getMaterials() };
  }

  function make(m) {
    var nf = m.getNbFaces(), faces = m.getFaces(), S = nf > 150000 ? 2048 : 1024;
    var T = triangles(faces, nf);
    var u = X.texture.math.unwrap({ pos: m.getVertices(), tv: T.tv, nv: m.getNbVertices(), tie: T.tie }, S, 3);
    giveUV(m, u.uv, uvFaces(faces, nf, T, u));
    var rgba = fromColors(m.getFaces(), m.getFacesTexCoord(), m.getTexCoords(), nf, S, m.getColors(), X.texture.math.dilate);
    if (m._sgxPaint && m._sgxPaint.tex) m._sgxPaint.gl.deleteTexture(m._sgxPaint.tex);
    return newPaint(m, S, rgba);
  }

  // ---- undo: the tiles a stroke changed, swapped back and forth ----

  var rec = null;
  function sm() { return app().getStateManager(); }

  function begin(m) {
    var p = m._sgxPaint, r = { p: p, flags: new Uint8Array((p.S / TILE) * (p.S / TILE)), tiles: [] };
    sm().pushStateCustom(function () { swap(r); }, function () { swap(r); });
    // the Paint tool hands its picked points to the state it just pushed, which here is ours
    var st = sm()._undos[sm()._curUndoIndex];
    if (st) st.pushVertices = st.pushFaces = function () {};
    rec = r;
    return r;
  }

  function tile(p, t, data) {
    var per = p.S / TILE, x0 = (t % per) * TILE, y0 = Math.floor(t / per) * TILE, out = data ? null : new Uint8ClampedArray(TILE * TILE * 4);
    for (var y = 0; y < TILE; y++) {
      var row = 4 * ((y0 + y) * p.S + x0);
      if (data) p.rgba.set(data.subarray(4 * TILE * y, 4 * TILE * (y + 1)), row);
      else out.set(p.rgba.subarray(row, row + 4 * TILE), 4 * TILE * y);
    }
    return out;
  }

  function touchAll(r) {
    for (var t = 0; t < r.flags.length; t++) if (!r.flags[t]) { r.flags[t] = 1; r.tiles.push(t, tile(r.p, t)); }
  }

  function swap(r) {
    var p = r.p;
    for (var i = 0; i < r.tiles.length; i += 2) {
      var now = tile(p, r.tiles[i]);
      tile(p, r.tiles[i], r.tiles[i + 1]);
      r.tiles[i + 1] = now;
    }
    p.version++;
    upload(p);
    var a = app();
    if (a) a.render();
  }

  function stamp(m, list, count, b) {
    var p = m._sgxPaint;
    if (!rec || rec.p !== p) begin(m);
    var r = rec, per = p.S / TILE;
    b.touch = function (o) {
      var t = Math.floor(o / p.S / TILE) * per + Math.floor((o % p.S) / TILE);
      if (!r.flags[t]) { r.flags[t] = 1; r.tiles.push(t, tile(p, t)); }
    };
    var rows = dab(meshData(m), list, count, p.S, p.rgba, p.seen, ++p.id, b);
    if (rows) { upload(p, rows[0], rows[1]); p.version++; }
  }

  function hookPaint() {
    var tool = X.ui && X.ui.manager() && X.ui.manager().getTool(X.ui.T.PAINT);
    if (!tool || tool._sgxTexture) return;
    tool._sgxTexture = true;
    var push = tool.pushState, paint = tool.paint, all = tool.paintAll, pick = tool.pickColor, end = tool.end;
    // Painting the image moves no points, so the octree needs no rebalancing: on a 6M face shape
    // that is most of a second at the end of every stroke.
    // The picker takes one color and turns itself off (the bundle's PaintTool.end), as eyedroppers
    // do; pass 18a read the box unticking as a fault, so a note says what happened.
    tool.end = function () {
      var picked = this._pickColor, out;
      if (!painting(this.getMesh())) out = end.apply(this, arguments);
      else this._pickColor = false;
      if (picked) {
        X.notify('Color picked. Your next stroke paints with it. To pick another, tick Material / Color picker again.',
          'info', null, false, 'pick');
      }
      return out;
    };
    tool.pushState = function (force) {
      var m = this.getMesh();
      if (!painting(m)) return push.apply(this, arguments);
      if (this._pickColor && !force) return;
      begin(m);
    };
    tool.paint = function (iv, c, r2, k, hard, pk) {
      var m = this.getMesh();
      if (!painting(m)) return paint.apply(this, arguments);
      if (!this._writeAlbedo) return;
      // the faces near the brush, not only those with a point under it, so a brush smaller than
      // the faces still paints
      var faces = m.intersectSphere(c, r2, false);
      stamp(m, faces, faces.length, {
        c: c, r2: r2, color: this._color, amount: k, power: 2 * (1 - hard),
        alpha: pk && pk.getAlpha ? function (x, y, z) { return pk.getAlpha(x, y, z); } : null
      });
    };
    tool.paintAll = function () {
      var m = this.getMesh();
      if (!painting(m)) return all.apply(this, arguments);
      begin(m);
      stamp(m, null, m.getNbFaces(), { all: true, color: this._color });
      app().render();
    };
    tool.pickColor = function (pk) {
      var m = this.getMesh();
      if (!painting(m)) return pick.apply(this, arguments);
      var r = this._color;
      pk.polyLerp(m.getMaterials(), r);
      var rough = r[0], metal = r[1], p = m._sgxPaint;
      var uv = uvAt(m.getVertices(), m.getFaces(), m.getFacesTexCoord(), m.getTexCoords(), pk.getPickedFace(), pk.getIntersectionPoint());
      if (uv) texel(p.rgba, p.S, uv[0], uv[1], r);
      this._pickCallback(r, rough, metal);
    };
  }

  // ---- on and off ----

  function render() { var a = app(); if (a) a.render(); }

  // The texture draws with the UV shader, and the shader the student picks in Rendering (p.prev) is
  // the look under it: patch 12 does Matcap and PBR there. So a Matcap or PBR pick, or a matcap
  // change, while the texture is on only changes that look; anything else (Normal) leaves it.
  var inner = false;
  function setShader(m, t) {
    inner = true;
    try { m.setShaderType(t); } finally { inner = false; }
  }
  function lookOf(p) { return p.prev === null ? MATCAP : p.prev; }
  function own(m) {
    if (m._sgxOwn) return;
    m._sgxOwn = true;
    var set = m.setShaderType;
    m.setShaderType = function (t) {
      if (inner || (t !== MATCAP && t !== PBR) || !painting(m)) return set.apply(this, arguments);
      m._sgxPaint.prev = m._sgxLook = t;
      // after the caller is done: a matcap pick calls this first and setMatcap after it
      setTimeout(refreshRendering, 0);
      render();
    };
  }
  function showLook(rd) {
    var m = app() && app().getMesh();
    if (!rd || !painting(m)) return;
    var t = m._sgxLook;
    rd._ctrlShaders.setValue(t, true);
    [rd._ctrlMatcapTitle, rd._ctrlMatcap, rd._ctrlImportMatcap].forEach(function (c) { if (c) c.setVisibility(t === MATCAP); });
    [rd._ctrlExposure, rd._ctrlEnvTitle, rd._ctrlEnv].forEach(function (c) { if (c) c.setVisibility(t === PBR); });
    if (rd._ctrlUV) rd._ctrlUV.setVisibility(false);
  }
  function refreshRendering() {
    var g = X.gui(), rd = g && g._ctrlRendering;
    if (rd && rd.updateMesh) rd.updateMesh();
  }

  function show(m) {
    var p = m._sgxPaint;
    if (m.getShaderType() !== UV) p.prev = m.getShaderType();
    m._sgxLook = lookOf(p);
    setShader(m, UV);
    sm().pushStateCustom(function () { setShader(m, lookOf(p)); refreshRendering(); }, function () { if (m.hasUV()) setShader(m, UV); refreshRendering(); });
    rec = null;
    refreshRendering();
    render();
  }

  // Off puts the image's paint on the points first, so the shape keeps its look (with the points'
  // detail), in an undo step of its own.
  function turnOff(m) {
    var p = m._sgxPaint, n = m.getNbVertices();
    var cols = toColors(m.getFaces(), m.getFacesTexCoord(), m.getTexCoords(), m.getNbFaces(), n, p.S, p.rgba);
    var all = new Uint32Array(n);
    for (var i = 0; i < n; i++) all[i] = i;
    sm().pushStateColorAndMaterial(m);
    sm().pushVertices(all);
    m.getColors().set(cols);
    p.off = cols;
    sm().pushStateCustom(function () { if (m.hasUV()) setShader(m, UV); refreshRendering(); }, function () { setShader(m, lookOf(p)); refreshRendering(); });
    setShader(m, lookOf(p));
    refreshRendering();
    m.updateDuplicateColorsAndMaterials();
    m.updateColorBuffer();
    rec = null;
    render();
  }

  function changedSince(m, p) {
    if (!p.off) return false;
    var c = m.getColors(), n = 3 * m.getNbVertices();
    for (var i = 0; i < n; i++) if (Math.abs(c[i] - p.off[i]) > 1e-3) return true;
    return false;
  }

  function rebake(m) {
    var p = m._sgxPaint, r = begin(m);
    touchAll(r);
    p.rgba.set(fromColors(m.getFaces(), m.getFacesTexCoord(), m.getTexCoords(), m.getNbFaces(), p.S, m.getColors(), X.texture.math.dilate));
    p.version++;
    upload(p);
  }

  var making = false;
  function turnOn() {
    var a = app(), m = a && a.getMesh();
    if (!m) { X.notify('Click a shape first, then turn on the texture.', 'info', null, false, 'texpaint'); return; }
    if (m.isDynamic) {
      X.notify('A shape with Dynamic topology on keeps changing its points, so it cannot hold a texture. Turn Dynamic topology off in the Topology menu first.',
        'info', null, false, 'texpaint');
      return;
    }
    var p = m._sgxPaint;
    if (p && m.hasUV()) {
      if (!changedSince(m, p)) { show(m); return; }
      X.notify('This shape was painted while the texture was off. Which paint should the texture show?', 'info', [
        { label: 'The texture as it was', fn: function () { show(m); } },
        { label: 'The new paint', fn: function () { show(m); rebake(m); render(); } }
      ], true, 'texpaint');
      return;
    }
    if (making) return;
    making = true;
    X.notify('Making the texture...', 'info', null, true, 'texpaint');
    setTimeout(function () {
      making = false;
      try {
        make(m);
        show(m);
        X.hideNote('texpaint');
        sync();
      } catch (err) {
        console.error('[sculptgl ext] texpaint', err);
        X.notify('The texture could not be made on this shape.', 'error', null, false, 'texpaint');
      }
    }, 30);
  }

  function toggle() {
    var m = app() && app().getMesh();
    if (painting(m)) turnOff(m);
    else turnOn();
    sync();
  }

  // ---- what changes the points turns the texture off first ----

  var passing = false;
  function guard(meshes, go) {
    if (passing) return true;
    var hit = (meshes || []).filter(painting);
    if (!hit.length) return true;
    X.notify('This makes new points, so the paint texture turns off first and its paint goes onto the points. Go on?', 'info', [
      { label: 'Go on', fn: function () {
        hit.forEach(turnOff);
        sync();
        passing = true;
        try { go(); } finally { passing = false; }
      } },
      { label: 'Cancel', fn: function () {} }
    ], true, 'texpaint');
    return false;
  }

  function selected() {
    var A = app(), list = A.getSelectedMeshes ? A.getSelectedMeshes().slice() : [];
    if (A.getMesh() && list.indexOf(A.getMesh()) < 0) list.push(A.getMesh());
    return list;
  }

  function wrapGuards() {
    var lg = X.layers && X.layers.guard;
    if (lg && !lg._sgxTexture) {
      X.layers.guard = function (meshes, go) {
        return guard(meshes, function () { if (lg(meshes, go)) go(); }) && lg(meshes, go);
      };
      X.layers.guard._sgxTexture = true;
    }
    document.addEventListener('click', function (e) {
      if (passing) return;
      var b = e.target && e.target.closest && e.target.closest('button');
      if (!b || b.closest('.sgx-panel, .sgx-bar, .sgx-notes, .sgx-layers')) return;
      var word = (b.textContent || '').trim();
      // the bundle's Paint all button holds the tool's paintAll from before hookPaint wrapped it
      if (word === 'Paint all' && app()) {
        var tool = X.ui.manager() && X.ui.manager().getTool(X.ui.T.PAINT);
        if (!tool || !painting(tool.getMesh())) return;
        e.preventDefault();
        e.stopImmediatePropagation();
        tool.paintAll();
        return;
      }
      if (!/^(Remesh|Merge)$/.test(word) || !app()) return;
      if (guard(selected(), function () { b.click(); })) return;
      e.preventDefault();
      e.stopImmediatePropagation();
    }, true);
    var g = X.gui(), topo = g && g._ctrlTopology, rd = g && g._ctrlRendering;
    if (rd && !rd._sgxTexture) {
      rd._sgxTexture = true;
      ['updateMesh', 'updateVisibility'].forEach(function (k) {
        var f = rd[k];
        if (f) rd[k] = function () { var out = f.apply(this, arguments); showLook(this); return out; };
      });
    }
    if (!topo) return;
    var dyn = topo._ctrlDynamic;
    if (dyn && dyn.callback) {
      var cb = dyn.callback;
      dyn.callback = function (on) {
        var m = app().getMesh();
        if (on && !guard([m], function () { dyn.setValue(true); })) { dyn.setValue(false, true); return; }
        return cb.apply(this, arguments);
      };
    }
    // a level made before the texture has no texture corners, and the UV shader would read them
    var res = topo._ctrlResolution;
    if (res && res.callback) {
      var rcb = res.callback;
      res.callback = function (v) {
        var m = app().getMesh(), now = m && m._meshes ? m._sel + 1 : 1, to = m && m._meshes && m._meshes[v - 1];
        if (to && !to.hasUV() && v !== now && !guard([m], function () { res.setValue(v); })) {
          res.setValue(now, true);
          return;
        }
        return rcb.apply(this, arguments);
      };
    }
  }

  // ---- the exports read the texture's paint from the points ----

  function colors(m) {
    var p = m && m._sgxPaint;
    if (!painting(m)) return null;
    if (p.cols && p.colsVersion === p.version && p.cols.length === 3 * m.getNbVertices()) return p.cols;
    p.cols = toColors(m.getFaces(), m.getFacesTexCoord(), m.getTexCoords(), m.getNbFaces(), m.getNbVertices(), p.S, p.rgba);
    p.colsVersion = p.version;
    return p.cols;
  }

  // ---- save: the image as a PNG beside the sculpt (the corners are in the sculpt file already) ----

  function pngOf(p) {
    if (p.png && p.pngVersion === p.version) return p.png;
    var c = document.createElement('canvas');
    c.width = c.height = p.S;
    c.getContext('2d').putImageData(new ImageData(p.rgba, p.S, p.S), 0, 0);
    p.png = c.toDataURL('image/png');
    p.pngVersion = p.version;
    return p.png;
  }

  function grey(m) {
    var gl = m.getGL(), t = gl.createTexture();
    gl.bindTexture(gl.TEXTURE_2D, t);
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, 1, 1, 0, gl.RGBA, gl.UNSIGNED_BYTE, new Uint8Array([200, 200, 200, 255]));
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.NEAREST);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.NEAREST);
    gl.bindTexture(gl.TEXTURE_2D, null);
    return t;
  }

  function loadOne(m, e) {
    var g = grey(m);
    m._sgxTex = g;
    m._sgxLook = typeof e.prev === 'number' ? e.prev : MATCAP;
    var img = new Image();
    img.onload = function () {
      var S = img.width;
      if (!S || S !== img.height || S & (S - 1)) return;
      var c = document.createElement('canvas');
      c.width = c.height = S;
      var ctx = c.getContext('2d');
      ctx.drawImage(img, 0, 0);
      var p = newPaint(m, S, ctx.getImageData(0, 0, S, S).data);
      p.prev = typeof e.prev === 'number' ? e.prev : null;
      p.png = e.png;
      p.pngVersion = p.version;
      m.getGL().deleteTexture(g);
      // Rendering drew the menu while the image loaded, when the shape was not painting yet
      refreshRendering();
      render();
    };
    img.src = e.png;
  }

  X.addTail('texpaint', {
    save: function () {
      var a = app(), out = [];
      if (!a) return null;
      a.getMeshes().forEach(function (m, i) {
        var p = m._sgxPaint;
        if (p && m.hasUV() && p.tex) out.push({ i: i, png: pngOf(p), prev: p.prev });
      });
      return out.length ? out : null;
    },
    load: function (v) {
      rec = null;
      if (!Array.isArray(v)) return;
      var meshes = app() ? app().getMeshes() : [];
      v.forEach(function (e) {
        var m = e && meshes[e.i];
        if (m && m.hasUV() && typeof e.png === 'string' && e.png.indexOf('data:image/png') === 0) loadOne(m, e);
      });
    }
  });

  X.texpaint = { painting: painting, colors: colors, guard: guard, toggle: toggle, math: M };

  // The preview page loads only core.js and this file, to draw a saved texture.
  if (!X.ui) return;

  var btn;
  function sync() {
    if (!btn) return;
    var m = app() && app().getMesh(), on = painting(m);
    X.ui.setPressed(btn, on);
  }

  function build() {
    var ui = X.ui, row = ui.h('div', 'sgx-ctx sgx-texpaint');
    btn = ui.button('sgx-toggle sgx-wide', 'M4 4h16v16H4zM4 12h16M12 4v16', 'Paint texture');
    btn.title = 'Paint into a texture, finer than the shape\'s points. Click again to paint the points.';
    btn.addEventListener('click', toggle);
    row.appendChild(btn);
    ui.slots.tool.appendChild(row);
    X.on('tick', function () {
      var s = ui.manager();
      ui.show(row, !!s && s.getToolIndex() === ui.T.PAINT);
      sync();
    });
  }

  X.on('gui', function () { hookPaint(); wrapGuards(); });
  X.ui.whenReady(build);
})();
