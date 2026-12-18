// Mesh budget meter (spec 337 A2). Thresholds are first guesses, to be tuned on a school
// Chromebook (spec section 10).
(function () {
  'use strict';

  var X = window.sculptExt;
  var B = X.budget = { yellow: 300000, red: 600000, target: 200000 };
  var TRI = 4294967295;

  var wrap = null, fill = null, label = null;
  var inRed = false, redNote = null;
  // The Subdivision value the student had before red turned it off; null when we did not.
  var savedSubd = null;

  function triangles(mesh) {
    return mesh.getNbTriangles ? mesh.getNbTriangles() : mesh.getNbFaces();
  }

  B.total = function () {
    var app = X.app();
    var meshes = app && app.getMeshes();
    var n = 0;
    if (meshes) for (var i = 0; i < meshes.length; i++) n += triangles(meshes[i]);
    return n;
  };

  function topology() {
    var gui = X.gui();
    return gui && gui._ctrlTopology;
  }

  function mount() {
    var gui = X.gui();
    var bar = gui && gui._topbar && gui._topbar.domTopbar;
    if (!bar) return;
    wrap = document.createElement('span');
    wrap.className = 'sgx-budget';
    wrap.title = 'How heavy the model is. Past red, new detail pauses so the computer keeps up.';
    var track = document.createElement('span');
    track.className = 'sgx-budget-track';
    fill = document.createElement('span');
    fill.className = 'sgx-budget-fill';
    track.appendChild(fill);
    label = document.createElement('span');
    label.className = 'sgx-budget-label';
    wrap.appendChild(track);
    wrap.appendChild(label);
    bar.appendChild(wrap);
    update();
  }

  function short(n) {
    return n >= 1e6 ? (n / 1e6).toFixed(1) + 'M' : Math.round(n / 1000) + 'k';
  }

  function update() {
    if (!wrap || !X.app()) return;
    var n = B.total();
    var zone = n > B.red ? 'red' : n > B.yellow ? 'yellow' : 'green';
    fill.style.width = Math.min(100, n / B.red * 100) + '%';
    wrap.setAttribute('data-zone', zone);
    label.textContent = short(n) + ' triangles';

    // A little below red before letting go, so one stroke at the line does not flap it.
    if (n > B.red) enterRed(n);
    else if (inRed && n < B.red * 0.95) leaveRed();
    if (inRed && redNote && !redNote.hidden && redNote.getAttribute('data-heavy')) redNote.firstChild.textContent = heavyText(n);
  }

  function enterRed(n) {
    var topo = topology();
    var ctrl = topo && topo._ctrlDynSubd;
    if (ctrl && ctrl.getValue() > 0) {
      if (savedSubd === null) savedSubd = ctrl.getValue();
      ctrl.setValue(0);
    }
    if (inRed) return;
    inRed = true;
    redNote = X.notify(heavyText(n), 'warn', [{ label: 'Make it lighter', fn: B.makeLighter }], true, 'budget');
    redNote.setAttribute('data-heavy', '1');
  }

  function heavyText(n) {
    return 'This model is very heavy (' + short(n) + ' triangles). New detail is paused so the computer keeps up.';
  }

  function leaveRed() {
    inRed = false;
    var ctrl = topology() && topology()._ctrlDynSubd;
    if (ctrl && savedSubd !== null && ctrl.getValue() === 0) ctrl.setValue(savedSubd);
    savedSubd = null;
    X.hideNote('budget');
  }

  // Voxel remesh cell size is the largest side divided by RESOLUTION, so the resolution
  // follows from the surface area.
  function resolutionFor(mesh, targetTris) {
    var v = mesh.getVertices(), f = mesh.getFaces(), nf = mesh.getNbFaces(), m = mesh.getMatrix();
    var nv = mesh.getNbVertices();
    var w = new Float32Array(3 * nv);
    var lo = [Infinity, Infinity, Infinity], hi = [-Infinity, -Infinity, -Infinity];
    for (var i = 0; i < nv; i++) {
      var x = v[3 * i], y = v[3 * i + 1], z = v[3 * i + 2];
      for (var k = 0; k < 3; k++) {
        var c = m[k] * x + m[4 + k] * y + m[8 + k] * z + m[12 + k];
        w[3 * i + k] = c;
        if (c < lo[k]) lo[k] = c;
        if (c > hi[k]) hi[k] = c;
      }
    }
    var area = 0;
    for (var j = 0; j < nf; j++) {
      var a = f[4 * j], b = f[4 * j + 1], cc = f[4 * j + 2], d = f[4 * j + 3];
      area += tri(w, a, b, cc);
      if (d !== TRI) area += tri(w, a, cc, d);
    }
    var maxDim = Math.max(hi[0] - lo[0], hi[1] - lo[1], hi[2] - lo[2]);
    if (!(area > 0) || !(maxDim > 0)) return null;
    // Surface nets lay about 1.5 quads per cell of surface: Mac pass 1 got 1.1M at resolution 340
    // where one quad per cell predicted 700k, and 296k where it predicted 200k.
    var res = Math.round(maxDim / Math.sqrt(area * 1.5 / (targetTris / 2)));
    // The voxel grid costs 31 bytes a cell: 200 keeps it near 250 MB on a cube-shaped model.
    return Math.max(24, Math.min(200, res));
  }

  function tri(w, a, b, c) {
    var ux = w[3 * b] - w[3 * a], uy = w[3 * b + 1] - w[3 * a + 1], uz = w[3 * b + 2] - w[3 * a + 2];
    var vx = w[3 * c] - w[3 * a], vy = w[3 * c + 1] - w[3 * a + 1], vz = w[3 * c + 2] - w[3 * a + 2];
    var cx = uy * vz - uz * vy, cy = uz * vx - ux * vz, cz = ux * vy - uy * vx;
    return 0.5 * Math.sqrt(cx * cx + cy * cy + cz * cz);
  }

  // Works on the heaviest mesh only: remeshing a multi-selection would weld the meshes into one.
  // A multiresolution mesh drops its top level instead, which keeps the sculpt underneath.
  B.makeLighter = function () {
    var app = X.app(), topo = topology();
    var meshes = app && app.getMeshes();
    if (!topo || !meshes || !meshes.length) return;
    var heavy = meshes[0];
    for (var i = 1; i < meshes.length; i++) if (triangles(meshes[i]) > triangles(heavy)) heavy = meshes[i];
    var others = B.total() - triangles(heavy);

    if (redNote) redNote.removeAttribute('data-heavy');
    X.notify('Making it lighter...', 'info', null, true, 'budget');
    setTimeout(function () {
      try {
        app.setMesh(heavy);
        if (heavy._meshes && heavy._sel > 0) {
          // Each level is four times the one below, so one level down can still be red.
          var level = heavy._sel - 1;
          while (level > 0 && others + triangles(heavy._meshes[level]) > B.red) level--;
          topo.onResolutionChanged(level + 1);
          topo.deleteHigher();
          // Two states (level change, delete). squash makes one Ctrl+Z undo both, and redo
          // replays both, the way the bundle's own squashed states work.
          var top = app.getStateManager().getCurrentState();
          if (top) top.squash = true;
        } else {
          var res = resolutionFor(heavy, Math.max(20000, B.target - others));
          if (!res) throw new Error('could not measure the model');
          var before = topo._ctrlRes1.getValue();
          topo.remeshResolution(res);
          topo.remesh();
          topo.remeshResolution(before);
        }
        app.render();
        inRed = false;
        savedSubd = restoreSubd();
        update();
        if (!inRed) X.notify('Lighter now: ' + short(B.total()) + ' triangles. Ctrl+Z brings the old one back.', 'info', null, false, 'budget');
      } catch (err) {
        console.error('[sculptgl ext] make lighter', err);
        X.notify('That did not work on this model. Try Topology, then Remesh with a lower Resolution.', 'error', null, false, 'budget');
      }
    }, 30);
  };

  function restoreSubd() {
    var ctrl = topology() && topology()._ctrlDynSubd;
    if (ctrl && savedSubd !== null && ctrl.getValue() === 0) ctrl.setValue(savedSubd);
    return null;
  }

  // initGui rebuilds the topbar on a language change, and on the first run the app may not
  // be reachable yet, so the tick re-mounts whenever the meter is not in the page.
  X.on('gui', function () {
    if (wrap && wrap.parentNode) wrap.parentNode.removeChild(wrap);
    wrap = null;
  });
  setInterval(function () {
    if (document.hidden) return;
    if (!wrap || !wrap.isConnected) mount();
    update();
  }, 700);
})();
