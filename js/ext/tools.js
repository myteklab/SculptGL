// Snake Hook and Clay Strips (spec 342 F) as real tools in the bundle's tool list (PATCHES.md
// row 8), so each gets the Sculpting menu entry, Symmetry, the ring, pressure, undo and Dynamic
// topology from the bundle's own code. Snake Hook is the bundle's Drag, which already picks again
// at the tip every step, with a taper that pulls the sides in toward the line of the pull, so a
// horn comes to a point. Clay Strips is its Flatten with the plane lifted off the surface and a
// square, flat-topped footprint laid along the stroke: it fills dents and builds in flat bands.
(function () {
  'use strict';

  var SNAKE = 13, CLAY = 14;

  // The bundle's falloff: 1 at the middle, 0 at the rim, flat at both ends.
  function fall(d) {
    if (d >= 1) return 0;
    var s = d * d;
    return 3 * s * s - 4 * s * d + 1;
  }

  // Drag's move plus the taper. v and mat are the mesh's arrays (mat[3i+2] is the mask, 1 free);
  // c the pick point after the move, r the radius, dir the move this step, taper 0 to 1.
  function snakeMove(v, mat, ids, c, r, dir, taper, alpha) {
    var dl = Math.hypot(dir[0], dir[1], dir[2]), ux = 0, uy = 0, uz = 0;
    if (dl > 0) { ux = dir[0] / dl; uy = dir[1] / dl; uz = dir[2] / dl; }
    // the taper is per step and scaled by how far the step went, so a slow pull and a fast one
    // make the same horn
    // capped short of 1: a full pull onto the line squeezed the base's triangles flat (dark flecks)
    var k = Math.min(taper, 0.85) * Math.min(1, dl / (0.25 * r));
    for (var p = 0; p < ids.length; p++) {
      var o = 3 * ids[p], x = v[o], y = v[o + 1], z = v[o + 2];
      var f = fall(Math.hypot(x - c[0], y - c[1], z - c[2]) / r) * mat[o + 2];
      if (alpha) f *= alpha(x, y, z);
      if (!f) continue;
      var wx = c[0] - x, wy = c[1] - y, wz = c[2] - z, along = wx * ux + wy * uy + wz * uz;
      var px = wx - along * ux, py = wy - along * uy, pz = wz - along * uz;
      v[o] = x + dir[0] * f + px * f * k;
      v[o + 1] = y + dir[1] * f + py * f * k;
      v[o + 2] = z + dir[2] * f + pz * f * k;
    }
  }

  // Square footprint: 1 across the middle third, falling to 0 at the square's edge. A wider flat
  // middle (half) left a ribbed, sawtooth edge on the Mac pass.
  function squareFall(s) {
    if (s >= 1) return 0;
    if (s <= 0.35) return 1;
    return fall((s - 0.35) / 0.65);
  }

  // n: the area's normal (out), c: its center, t: the stroke's direction in the plane (unit,
  // square to n), r: radius, lift: how far above the area the plane sits, rate: how much of the
  // way to the plane one step goes, dig: cut in instead of building up.
  function clayMove(v, mat, ids, c, n, t, r, lift, rate, dig, alpha) {
    var sg = dig ? -1 : 1;
    var px = c[0] + n[0] * lift * sg, py = c[1] + n[1] * lift * sg, pz = c[2] + n[2] * lift * sg;
    var bx = n[1] * t[2] - n[2] * t[1], by = n[2] * t[0] - n[0] * t[2], bz = n[0] * t[1] - n[1] * t[0];
    for (var p = 0; p < ids.length; p++) {
      var o = 3 * ids[p], x = v[o], y = v[o + 1], z = v[o + 2];
      var h = (x - px) * n[0] + (y - py) * n[1] + (z - pz) * n[2];
      if (h * sg >= 0) continue;
      var dx = x - c[0], dy = y - c[1], dz = z - c[2];
      var s = Math.max(Math.abs(dx * t[0] + dy * t[1] + dz * t[2]), Math.abs(dx * bx + dy * by + dz * bz)) / r;
      var f = squareFall(s) * rate * mat[o + 2];
      if (alpha) f *= alpha(x, y, z);
      if (!f) continue;
      v[o] = x - n[0] * h * f;
      v[o + 1] = y - n[1] * h * f;
      v[o + 2] = z - n[2] * h * f;
    }
  }

  // Any unit vector square to n, for a strip with no stroke direction yet.
  function across(n) {
    var a = Math.abs(n[0]) < 0.9 ? [1, 0, 0] : [0, 1, 0];
    var d = a[0] * n[0] + a[1] * n[1] + a[2] * n[2];
    var t = [a[0] - d * n[0], a[1] - d * n[1], a[2] - d * n[2]], l = Math.hypot(t[0], t[1], t[2]);
    return [t[0] / l, t[1] / l, t[2] / l];
  }

  var F = { fall: fall, snakeMove: snakeMove, clayMove: clayMove, squareFall: squareFall, across: across, SNAKE: SNAKE, CLAY: CLAY };
  if (typeof module !== 'undefined' && module.exports) { module.exports = F; return; }

  var X = window.sculptExt, St = window.__sgTools, TG = window.__sgToolGui;
  if (!X || !St || !TG || !St[7] || !St[4]) {
    console.error('[sculptgl ext] tools: the bundle tool list is not exposed; Snake Hook and Clay Strips are off');
    return;
  }
  var Drag = St[7], Flatten = St[4];

  // The bundle's tools are compiled ES5 classes: calling the parent on an object whose
  // prototype chain holds it passes its class check, and what it returns is the instance.
  // A tool that throws while the app builds its tools would stop the whole app starting, so a
  // failure falls back to the plain parent tool under the new name.
  function SnakeHook(main) {
    var self;
    try {
      self = Drag.call(this, main) || this;
      // 25: at 50 the first horn was already close to a needle
      self._intensity = 0.25;
      self._radius = 80;
    } catch (err) {
      console.error('[sculptgl ext] Snake Hook', err);
      return new Drag(main);
    }
    return self;
  }
  SnakeHook.prototype = Object.create(Drag.prototype);
  SnakeHook.prototype.constructor = SnakeHook;
  // the bundle's Drag: drag(ids, center, radius2, symmetric, picking)
  var snakeNoted = false;
  SnakeHook.prototype.drag = function (ids, c, r2, sym, picking) {
    var mesh = this.getMesh(), dir = sym ? this._dragDirSym : this._dragDir;
    if (!snakeNoted && !mesh.isDynamic) {
      snakeNoted = true;
      X.notify('Turn on Dynamic topology to keep long pulls smooth.', 'info', null, false, 'brush');
    }
    snakeMove(mesh.getVertices(), mesh.getMaterials(), ids, c, Math.sqrt(r2), dir, this._intensity,
      picking && picking.getAlpha ? function (x, y, z) { return picking.getAlpha(x, y, z); } : null);
  };
  // The bundle re-picks the surface under the mouse before each move whenever the tool may run
  // continuously, which would throw away the point Drag carries along the pull. Drag is kept out
  // by the manager's canBeContinuous; Snake Hook says so itself.
  SnakeHook.prototype.preUpdate = function () {
    return Drag.prototype.preUpdate.call(this, false);
  };
  SnakeHook.uiName = 'sculptSnakeHook';

  function ClayStrips(main) {
    var self;
    try {
      self = Flatten.call(this, main) || this;
      self._negative = false;
      self._intensity = 0.5;
      self._radius = 40;
    } catch (err) {
      console.error('[sculptgl ext] Clay Strips', err);
      return new Flatten(main);
    }
    return self;
  }
  ClayStrips.prototype = Object.create(Flatten.prototype);
  ClayStrips.prototype.constructor = ClayStrips;
  // the bundle's Flatten: flatten(ids, areaNormal, areaCenter, pickPoint, radius2, intensity, picking)
  ClayStrips.prototype.flatten = function (ids, n, c, at, r2, intensity, picking) {
    var mesh = this.getMesh(), r = Math.sqrt(r2);
    // The strip lies along the way the brush is going; a new stroke (a jump) starts fresh. With
    // Symmetry the bundle strokes the mirrored side between steps, so each side keeps its own.
    var side = picking || this;
    if (!side._sgxClay) side._sgxClay = { last: null, dir: null };
    var st = side._sgxClay, t = null;
    if (st.last) {
      var d = [at[0] - st.last[0], at[1] - st.last[1], at[2] - st.last[2]];
      var jump = Math.hypot(d[0], d[1], d[2]);
      if (jump < 2 * r && jump > 1e-6 * r) {
        var dn = d[0] * n[0] + d[1] * n[1] + d[2] * n[2];
        d = [d[0] - dn * n[0], d[1] - dn * n[1], d[2] - dn * n[2]];
        var l = Math.hypot(d[0], d[1], d[2]);
        if (l > 1e-9) {
          t = [d[0] / l, d[1] / l, d[2] / l];
          // eased toward the last direction, so a wobbly hand does not saw the strip's edges
          if (st.dir) {
            var sg = st.dir[0] * t[0] + st.dir[1] * t[1] + st.dir[2] * t[2] < 0 ? -1 : 1;
            t = [0.3 * t[0] + 0.7 * sg * st.dir[0], 0.3 * t[1] + 0.7 * sg * st.dir[1], 0.3 * t[2] + 0.7 * sg * st.dir[2]];
            var tn = t[0] * n[0] + t[1] * n[1] + t[2] * n[2];
            t = [t[0] - tn * n[0], t[1] - tn * n[1], t[2] - tn * n[2]];
            var tl = Math.hypot(t[0], t[1], t[2]);
            t = tl > 1e-9 ? [t[0] / tl, t[1] / tl, t[2] / tl] : null;
          }
        }
      } else if (jump >= 2 * r) st.dir = null;
    }
    if (!t && st.dir) {
      var dd = st.dir[0] * n[0] + st.dir[1] * n[1] + st.dir[2] * n[2];
      var q = [st.dir[0] - dd * n[0], st.dir[1] - dd * n[1], st.dir[2] - dd * n[2]], ql = Math.hypot(q[0], q[1], q[2]);
      if (ql > 1e-6) t = [q[0] / ql, q[1] / ql, q[2] / ql];
    }
    if (!t) t = across(n);
    st.dir = t;
    st.last = [at[0], at[1], at[2]];
    // About Brush's build-up per pass at the same Strength; the first build rose four times as fast
    // and overshot a dent in one pass.
    clayMove(mesh.getVertices(), mesh.getMaterials(), ids, c, n, t, r, 0.1 * r * Math.max(0.05, intensity), 0.3,
      this._negative, picking && picking.getAlpha ? function (x, y, z) { return picking.getAlpha(x, y, z); } : null);
  };
  ClayStrips.uiName = 'sculptClayStrips';

  // Panel entries: Drag's and Flatten's own builders, run on a fresh object. Snake Hook keeps
  // Radius and Intensity (its taper) and drops Flatten's Dig and culling, which mean nothing to it.
  function guiLike(from, drop) {
    return {
      _ctrls: [],
      init: function (tool, fold, main) {
        // the GUI builds every tool's panel at start, so a throw here would stop the app too
        try {
          TG.tools[from].init.call(this, tool, fold, main);
        } catch (err) {
          console.error('[sculptgl ext] tools panel', err);
          return;
        }
        var self = this;
        (drop || []).sort(function (a, b) { return b - a; }).forEach(function (k) {
          var c = self._ctrls.splice(k, 1)[0];
          if (c && c.setVisibility) c.setVisibility(false);
        });
        // the bar shows Dig in for any tool whose panel can toggle it
        if (drop && drop.indexOf(2) >= 0) delete this.toggleNegative;
      }
    };
  }

  var tr = window.__sgTR && window.__sgTR.english;
  if (tr) {
    tr.sculptSnakeHook = 'Snake Hook';
    tr.sculptClayStrips = 'Clay Strips';
  }
  St[SNAKE] = SnakeHook;
  St[CLAY] = ClayStrips;
  TG.tools[SNAKE] = guiLike(4, [2, 3]);
  TG.tools[CLAY] = guiLike(4);

  // Like Drag, Snake Hook must not repeat its stroke while the pointer rests (Continuous):
  // it would keep pulling the same spot out. On 'gui', not the bar's ready: the bar is built on
  // DOMContentLoaded, before the app exists.
  X.on('gui', function () {
    var sm = X.app() && X.app().getSculptManager && X.app().getSculptManager();
    if (!sm || !sm.canBeContinuous || sm._sgxSnake) return;
    sm._sgxSnake = true;
    var was = sm.canBeContinuous;
    sm.canBeContinuous = function () { return this._toolIndex === SNAKE ? false : was.call(this); };
  });

  X.tools = { SNAKE: SNAKE, CLAY: CLAY, SnakeHook: SnakeHook, ClayStrips: ClayStrips };
})();
