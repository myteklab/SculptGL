// Chromebook controls (spec 337 Phase B). A trackpad has no middle button and ChromeOS turns
// Alt+click into a right click, so panning and "negative" need buttons. Everything here calls
// the same setters yagui calls, through window.__sgToolGui (PATCHES.md row 4), and drives the
// camera by handing the bundle's own onDeviceDown/onDeviceMove a stand-in event.
(function () {
  'use strict';

  var X = window.sculptExt;
  // The bundle's Action and Tools enums.
  var A = { NOTHING: 0, SCULPT_EDIT: 2 };
  var T = { BRUSH: 0, INFLATE: 1, TWIST: 2, SMOOTH: 3, FLATTEN: 4, PINCH: 5, CREASE: 6, DRAG: 7, PAINT: 8,
    MOVE: 9, MASKING: 10, LOCALSCALE: 11, TRANSFORM: 12, SNAKE: 13, CLAY: 14 };
  var NAMES = ['Brush', 'Inflate', 'Twist', 'Smooth', 'Flatten', 'Pinch', 'Crease', 'Drag', 'Paint', 'Move',
    'Mask', 'Local scale', 'Transform', 'Snake Hook', 'Clay Strips'];
  // tooltips for the two tools tools.js adds; the bundle's own are named only
  var TIPS = { 13: 'Snake Hook: pull out horns, tails and spikes', 14: 'Clay Strips: build up in flat layers' };

  var ICON = {
    0: 'M4 17c3-6 6-8 9-6s3 6 7 2',
    1: 'M12 8a4 4 0 1 0 .01 0M12 2v3M12 19v3M2 12h3M19 12h3',
    3: 'M3 9c3-3 6 3 9 0s6-3 9 0M3 16h18',
    4: 'M3 18h18M8 4v8M5 9l3 3 3-3M16 4v8M13 9l3 3 3-3',
    5: 'M3 12h6M6 9l3 3-3 3M21 12h-6M18 9l-3 3 3 3',
    6: 'M3 7l9 10 9-10',
    7: 'M5 19C11 19 16 14 16 6M12 9l4-4 4 4',
    8: 'M12 3c3 5 6 8 6 11a6 6 0 0 1-12 0c0-3 3-6 6-11z',
    9: 'M12 3v18M3 12h18M9 6l3-3 3 3M9 18l3 3 3-3M6 9l-3 3 3 3M18 9l3 3-3 3',
    10: 'M4 4h16v16H4zM4 20L20 4M4 14l10-10M10 20l10-10',
    12: 'M6 6h12v12H6zM3 3h5v5H3zM16 16h5v5h-5zM16 3h5v5h-5zM3 16h5v5H3z',
    13: 'M4 20c1-5 4-7 8-8s7-4 8-9M17 3l3 0 0 3',
    14: 'M3 8h18v3H3zM3 14h18v3H3z',
    undo: 'M9 5L4 10l5 5M4 10h9a5 5 0 0 1 0 10h-3',
    redo: 'M15 5l5 5-5 5M20 10h-9a5 5 0 0 0 0 10h3',
    hand: 'M8 13V6a1.5 1.5 0 0 1 3 0v5M11 11V4.5a1.5 1.5 0 0 1 3 0V11M14 11V6a1.5 1.5 0 0 1 3 0v8a6 6 0 0 1-6 6h-1a5 5 0 0 1-4-2l-3-4a1.5 1.5 0 0 1 2.3-1.9L8 14',
    zoomIn: 'M10 3a7 7 0 1 0 .01 0M15 15l6 6M7 10h6M10 7v6',
    zoomOut: 'M10 3a7 7 0 1 0 .01 0M15 15l6 6M7 10h6',
    reset: 'M4 9V4h5M20 9V4h-5M4 15v5h5M20 15v5h-5'
  };
  var BAR_TOOLS = [T.BRUSH, T.CLAY, T.INFLATE, T.SMOOTH, T.FLATTEN, T.PINCH, T.CREASE, T.DRAG, T.SNAKE, T.MOVE, T.PAINT,
    T.MASKING, T.TRANSFORM];

  function svg(path, size) {
    return '<svg viewBox="0 0 24 24" width="' + (size || 24) + '" height="' + (size || 24) + '" aria-hidden="true">' +
      '<path d="' + path + '"/></svg>';
  }

  function h(tag, cls, html) {
    var el = document.createElement(tag);
    if (cls) el.className = cls;
    if (html) el.innerHTML = html;
    return el;
  }

  function button(cls, icon, label) {
    var b = h('button', cls, svg(icon) + (cls.indexOf('sgx-wide') >= 0 ? '<span>' + label + '</span>' : ''));
    b.type = 'button';
    b.title = label;
    b.setAttribute('aria-label', label);
    // Focus stays on the canvas, so Space and the shortcuts keep working after a click.
    b.addEventListener('mousedown', function (e) { e.preventDefault(); });
    return b;
  }

  function sculpting() { var g = X.gui(); return g && g._ctrlSculpting; }
  function toolGui(i) { return window.__sgToolGui && window.__sgToolGui.tools[i]; }
  function manager() { var a = X.app(); return a && a.getSculptManager && a.getSculptManager(); }

  // Stand-in for a mouse event. The bundle reads which, pageX/Y and the three modifier keys.
  function fake(which, x, y) {
    return { which: which, pageX: x, pageY: y, shiftKey: false, ctrlKey: false, altKey: false };
  }

  var steady = 8;
  try {
    var saved = localStorage.getItem('sculptgl.steady');
    if (saved !== null && !isNaN(+saved)) steady = Math.max(0, Math.min(30, +saved));
  } catch (err) { /* storage off */ }

  // Phase C modules (shapes, mask, brushes, reference) build into these slots.
  var slots = {}, ready = [];
  X.ui = {
    h: h, svg: svg, button: button, fake: fake, toolGui: toolGui, manager: manager, sculpting: sculpting,
    setPressed: function (b, on) { setPressed(b, on); }, show: function (el, on) { show(el, on); },
    slots: slots, T: T,
    whenReady: function (fn) { if (bar) fn(); else ready.push(fn); },
    bar: function () { return bar; },
    sync: function () { syncBar(); }
  };

  // ---- tool bar ----
  var bar, toolButtons = {}, nameEl, size, strength, steadyIn, negBtn, symBtn, rows = {};

  function slider(label, min, max, onInput) {
    var row = h('label', 'sgx-range');
    var text = h('span', null);
    text.textContent = label;
    var input = document.createElement('input');
    input.type = 'range';
    input.min = min;
    input.max = max;
    input.addEventListener('input', function () { onInput(+input.value); });
    input.addEventListener('pointerdown', function () { input.__dragging = true; });
    input.addEventListener('pointerup', function () { input.__dragging = false; input.blur(); });
    input.addEventListener('change', function () { input.blur(); });
    row.appendChild(text);
    row.appendChild(input);
    return { row: row, input: input };
  }

  function buildBar() {
    bar = h('div', 'sgx-bar');
    var tools = h('div', 'sgx-tools');
    // the two added tools only when tools.js registered them with the bundle
    BAR_TOOLS = BAR_TOOLS.filter(function (i) { return i < T.SNAKE || (window.__sgTools && window.__sgTools[i]); });
    BAR_TOOLS.forEach(function (i) {
      var b = button('sgx-tool', ICON[i], NAMES[i]);
      if (TIPS[i]) b.title = TIPS[i];
      b.addEventListener('click', function () {
        var sc = sculpting();
        if (sc) sc._ctrlSculpt.setValue(i);
        syncBar();
      });
      toolButtons[i] = b;
      tools.appendChild(b);
    });
    bar.appendChild(tools);
    bar.appendChild(slots.shapes = h('div', 'sgx-slot'));

    nameEl = h('div', 'sgx-toolname');
    bar.appendChild(nameEl);
    bar.appendChild(slots.presets = h('div', 'sgx-slot'));

    size = slider('Size', 5, 500, function (v) {
      var g = toolGui(manager().getToolIndex());
      if (g && g._ctrlRadius) g._ctrlRadius.setValue(v);
    });
    strength = slider('Strength', 0, 100, function (v) {
      var g = toolGui(manager().getToolIndex());
      if (g && g._ctrlIntensity) g._ctrlIntensity.setValue(v);
    });
    steadyIn = slider('Steady', 0, 30, function (v) {
      steady = v;
      try { localStorage.setItem('sculptgl.steady', String(v)); } catch (err) { /* storage off */ }
    });
    steadyIn.input.value = steady;
    steadyIn.row.title = 'The brush trails your finger on a string, so shaky lines come out smooth. 0 is off.';
    [size, strength, steadyIn].forEach(function (s) { bar.appendChild(s.row); });

    negBtn = button('sgx-toggle sgx-wide', 'M5 12h14', 'Dig in');
    negBtn.title = 'Reverse the tool: dig in instead of building up (was Alt or N)';
    negBtn.addEventListener('click', function () {
      var g = toolGui(manager().getToolIndex());
      if (g && g.toggleNegative) g.toggleNegative();
    });
    symBtn = button('sgx-toggle sgx-wide', 'M12 3v18M9 7L4 12l5 5M15 7l5 5-5 5', 'Symmetry');
    symBtn.title = 'Mirror every stroke across the middle';
    symBtn.addEventListener('click', function () {
      var sc = sculpting(), sm = manager();
      if (sc && sm) sc._ctrlSymmetry.setValue(!sm._symmetry);
    });
    bar.appendChild(negBtn);
    bar.appendChild(symBtn);
    bar.appendChild(slots.tool = h('div', 'sgx-slot'));

    var history = h('div', 'sgx-row');
    var undo = button('sgx-tool', ICON.undo, 'Undo (Ctrl+Z)');
    var redo = button('sgx-tool', ICON.redo, 'Redo (Ctrl+Shift+Z)');
    undo.addEventListener('click', function () { var g = X.gui(); if (g) g._ctrlStates.onUndo(); });
    redo.addEventListener('click', function () { var g = X.gui(); if (g) g._ctrlStates.onRedo(); });
    history.appendChild(undo);
    history.appendChild(redo);
    bar.appendChild(history);

    // Keys typed into the bar are not shortcuts for the canvas.
    bar.addEventListener('keydown', function (e) { e.stopPropagation(); });
    document.body.appendChild(bar);
  }

  function setPressed(b, on) { b.setAttribute('aria-pressed', on ? 'true' : 'false'); }
  function show(el, on) { el.style.display = on ? '' : 'none'; }

  // Shortcuts and the yagui panel change the tool too, so the bar reads the state each tick.
  function syncBar() {
    var sm = manager();
    if (!bar || !sm) return;
    var i = sm.getToolIndex(), tool = sm.getTool(i), g = toolGui(i);
    BAR_TOOLS.forEach(function (k) { setPressed(toolButtons[k], k === i); });
    nameEl.textContent = NAMES[i] || '';
    // Twist and Local scale stay in the Sculpting panel (spec B1); keys 3 and the panel reach them.
    nameEl.title = BAR_TOOLS.indexOf(i) < 0 ? NAMES[i] + ' is in the Sculpting panel on the right' : '';
    nameEl.classList.toggle('sgx-offbar', BAR_TOOLS.indexOf(i) < 0);
    var hasSize = !!(g && g._ctrlRadius), hasStrength = !!(g && g._ctrlIntensity);
    show(size.row, hasSize);
    show(strength.row, hasStrength);
    if (hasSize && !size.input.__dragging) size.input.value = Math.round(tool._radius);
    if (hasStrength && !strength.input.__dragging) strength.input.value = Math.round(tool._intensity * 100);
    show(negBtn, !!(g && g.toggleNegative));
    setPressed(negBtn, !!tool._negative);
    show(symBtn, i !== T.TRANSFORM);
    setPressed(symBtn, !!sm._symmetry);
  }

  // ---- stroke stabilizer (B4) ----
  // The brush point follows the pointer on a string of `steady` px: it moves only once the
  // pointer is further than that, so trackpad jitter is absorbed. Called from onDeviceMove
  // after setMousePosition (PATCHES.md row 5).
  var bx = 0, by = 0, lastAction = A.NOTHING;
  window.__sgSteady = function (main) {
    var action = main._action;
    var r = steady * (main._pixelRatio || 1);
    if (action === A.SCULPT_EDIT && lastAction !== A.SCULPT_EDIT) {
      // A stroke starts where the press was, not where the last hover left the point.
      bx = main._lastMouseX;
      by = main._lastMouseY;
    }
    lastAction = action;
    if (action !== A.SCULPT_EDIT || r <= 0) return;
    var dx = main._mouseX - bx, dy = main._mouseY - by, d = Math.sqrt(dx * dx + dy * dy);
    if (d > r) {
      bx += dx * (d - r) / d;
      by += dy * (d - r) / d;
    }
    main._mouseX = bx;
    main._mouseY = by;
  };

  // ---- panning: the hand toggle and Space (B2, Gate 12-3) ----
  var hand = false, spaceDown = false, spaceDragged = false;

  function canvas() { return document.getElementById('canvas'); }
  function refreshGrab() {
    var c = canvas();
    if (c) c.classList.toggle('sgx-grab', hand || spaceDown);
  }

  window.addEventListener('mousedown', function (e) {
    if (e.button !== 0 || !(hand || spaceDown) || e.target !== canvas()) return;
    var app = X.app();
    if (!app) return;
    e.preventDefault();
    e.stopImmediatePropagation();
    window.focus();
    spaceDragged = true;
    app._focusGui = false;
    app.onDeviceDown(fake(2, e.pageX, e.pageY));
  }, true);

  function typing(e) {
    var tag = e.target && e.target.tagName;
    return tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT';
  }

  // A Space tap still resets the view; held, it pans. The bundle resets on the key itself, so
  // both key events stop here and the reset happens on release when there was no drag.
  window.addEventListener('keydown', function (e) {
    if (e.keyCode !== 32 || typing(e)) return;
    e.preventDefault();
    e.stopImmediatePropagation();
    if (e.repeat || spaceDown) return;
    spaceDown = true;
    spaceDragged = false;
    refreshGrab();
  }, true);
  window.addEventListener('keyup', function (e) {
    if (e.keyCode !== 32 || typing(e)) return;
    e.preventDefault();
    e.stopImmediatePropagation();
    if (!spaceDown) return;
    spaceDown = false;
    refreshGrab();
    var g = X.gui();
    if (!spaceDragged && g && g._ctrlCamera) g._ctrlCamera.resetCamera();
  }, true);
  window.addEventListener('blur', function () { spaceDown = false; refreshGrab(); });

  // ---- trackpad zoom (B3) ----
  // A pinch arrives as wheel with ctrlKey, and a two-finger scroll as many small pixel deltas.
  // The bundle zooms a fixed step per event, which races on a trackpad, so those scale by
  // deltaY here. A mouse wheel (line mode, or whole notches of 50 px and up) keeps the step.
  var swallowLegacy = false;
  window.addEventListener('wheel', function (e) {
    if (e.target !== canvas()) return;
    var notch = e.deltaMode !== 0 || (e.deltaX === 0 && Number.isInteger(e.deltaY) && Math.abs(e.deltaY) >= 50);
    if (notch && !e.ctrlKey) return;
    e.preventDefault();
    e.stopImmediatePropagation();
    swallowLegacy = true;
    setTimeout(function () { swallowLegacy = false; }, 0);
    var app = X.app();
    if (!app) return;
    app.setMousePosition(e);
    var amount = -e.deltaY / (e.ctrlKey ? 12 : 40);
    app.onDeviceWheel(Math.max(-4, Math.min(4, amount)));
  }, { capture: true, passive: false });
  ['mousewheel', 'DOMMouseScroll'].forEach(function (type) {
    window.addEventListener(type, function (e) {
      if (!swallowLegacy) return;
      e.preventDefault();
      e.stopImmediatePropagation();
    }, { capture: true, passive: false });
  });

  // ---- view pad (B2) ----
  var pad, handBtn;

  function center() {
    var r = document.getElementById('viewport').getBoundingClientRect();
    return { x: r.left + r.width / 2 + window.scrollX, y: r.top + r.height / 2 + window.scrollY };
  }

  function buildPad() {
    pad = h('div', 'sgx-pad');
    var cube = h('div', 'sgx-cube',
      '<svg viewBox="0 0 64 64" width="72" height="72" role="img" aria-label="Turn the view: drag, or pick a side">' +
      '<polygon data-view="top" points="32,5 59,19 32,33 5,19"/>' +
      '<polygon data-view="front" points="5,19 32,33 32,61 5,47"/>' +
      '<polygon data-view="side" points="32,33 59,19 59,47 32,61"/>' +
      '<text x="32" y="22">Top</text><text x="18" y="44">Front</text><text x="46" y="44">Side</text></svg>');
    cube.title = 'Drag to turn the view. Click a side to look straight at it.';
    wireCube(cube);
    pad.appendChild(cube);

    var row = h('div', 'sgx-row');
    handBtn = button('sgx-tool', ICON.hand, 'Pan: drag to slide the view (or hold Space)');
    handBtn.addEventListener('click', function () {
      hand = !hand;
      setPressed(handBtn, hand);
      refreshGrab();
    });
    setPressed(handBtn, false);
    var zin = button('sgx-tool', ICON.zoomIn, 'Zoom in');
    var zout = button('sgx-tool', ICON.zoomOut, 'Zoom out');
    var reset = button('sgx-tool', ICON.reset, 'Reset the view (tap Space)');
    // Pass 1 measured 0.12 a click as 80 to 35.6 in two clicks.
    zin.addEventListener('click', function () { zoom(0.05); });
    zout.addEventListener('click', function () { zoom(-0.05); });
    reset.addEventListener('click', function () { var g = X.gui(); if (g) g._ctrlCamera.resetCamera(); });
    [handBtn, zin, zout, reset].forEach(function (b) { row.appendChild(b); });
    pad.appendChild(row);
    pad.appendChild(slots.pad = h('div', 'sgx-row'));
    document.body.appendChild(pad);
  }

  function zoom(step) {
    var app = X.app();
    if (!app) return;
    app.getCamera().zoom(step);
    app.render();
  }

  function wireCube(cube) {
    var start = null, moved = false;
    cube.addEventListener('pointerdown', function (e) {
      e.preventDefault();
      cube.setPointerCapture(e.pointerId);
      start = { x: e.clientX, y: e.clientY, c: center(), view: e.target.getAttribute('data-view') };
      moved = false;
    });
    cube.addEventListener('pointermove', function (e) {
      if (!start) return;
      var dx = e.clientX - start.x, dy = e.clientY - start.y;
      var app = X.app();
      if (!app) return;
      if (!moved) {
        if (Math.abs(dx) + Math.abs(dy) < 4) return;
        moved = true;
        // A right-button press at the middle of the view: the bundle's own orbit. With "Picking
        // pivot" on, that press would make the surface under the center the new orbit point and
        // move the camera in, so picking is off for this drag.
        var cam = app.getCamera();
        start.pivot = cam.getUsePivot();
        cam.setUsePivot(false);
        app._focusGui = false;
        app.onDeviceDown(fake(3, start.c.x, start.c.y));
      }
      app._focusGui = false;
      app.onDeviceMove(fake(0, start.c.x + dx * 2, start.c.y + dy * 2));
    });
    function end() {
      if (!start) return;
      var app = X.app();
      if (moved && app) {
        app.onDeviceUp();
        app.getCamera().setUsePivot(start.pivot);
      }
      else if (app && start.view) {
        // The camera menu's buttons toggle: Front again turns to the back, and the first view is
        // already the front (Mac pass 18a). The cube always looks at the side it names.
        var cam = app.getCamera();
        if (start.view === 'top') cam.resetViewTop();
        else if (start.view === 'front') cam.resetViewFront();
        else if (start.view === 'side') cam.resetViewLeft();
        app.render();
      }
      if (app) app._focusGui = true;
      start = null;
    }
    cube.addEventListener('pointerup', end);
    cube.addEventListener('pointercancel', end);
  }

  // The bar and pad sit over the canvas, which yagui resizes around its sidebar and topbar.
  function place() {
    var vp = document.getElementById('viewport');
    if (!vp || !bar) return;
    var r = vp.getBoundingClientRect();
    var g = X.gui();
    var topbar = g && g._topbar && g._topbar.domTopbar;
    var top = Math.max(r.top, topbar ? topbar.getBoundingClientRect().bottom : 0) + 8;
    bar.style.left = (r.left + 8) + 'px';
    bar.style.top = top + 'px';
    bar.style.maxHeight = Math.max(120, r.bottom - top - 8) + 'px';
    pad.style.left = (r.right - pad.offsetWidth - 12) + 'px';
    pad.style.top = (r.bottom - pad.offsetHeight - 12) + 'px';

    // Notes go in the gap between the bar and the pad. Centered on the window, at 1280 x 720 the
    // first-view hint covered the Pan button and took its clicks.
    var notes = document.querySelector && document.querySelector('.sgx-notes');
    if (notes) {
      var lo = r.left + 8 + bar.offsetWidth + 12, hi = r.right - pad.offsetWidth - 24;
      notes.style.left = ((lo + hi) / 2) + 'px';
      notes.style.maxWidth = Math.max(220, hi - lo) + 'px';
    }
  }

  // ---- first view (B6) ----
  // yagui's sidebar folders start closed; they are one click away.
  X.on('gui', function () {
    var g = X.gui();
    if (!g) return;
    [g._ctrlRendering, g._ctrlTopology, g._ctrlSculpting].forEach(function (c) {
      if (c && c._menu && c._menu.close) c._menu.close();
    });
  });

  var hintOn = false;
  X.on('loaded', function (info) {
    if (info && info.data) return;
    hintOn = true;
    X.notify('Drag on the ball to sculpt. Drag beside it to turn the view.', 'info', null, true, 'hint');
  });

  function start() {
    if (bar || !document.body) return;
    buildBar();
    buildPad();
    ready.splice(0).forEach(function (fn) {
      try { fn(); } catch (err) { console.error('[sculptgl ext] ui', err); }
    });
    window.addEventListener('resize', place);
    setInterval(function () {
      if (document.hidden) return;
      syncBar();
      X.emit('tick');
      place();
      var app = X.app();
      if (hintOn && app && app._action === A.SCULPT_EDIT) {
        hintOn = false;
        X.hideNote('hint');
      }
    }, 250);
  }
  // ---- what a reload keeps (Mac pass 18a) ----
  // Symmetry, each tool's size and strength, and the view. The bundle saves none of them, so a
  // reload opened on the back of the sculpt with Symmetry on and every brush at its first size.
  X.addTail('settings', {
    save: function () {
      var sm = manager(), app = X.app(), cam = app && app.getCamera();
      if (!sm || !cam) return null;
      var tools = [];
      for (var i = 0; sm.getTool(i); i++) {
        var t = sm.getTool(i);
        tools.push(t._radius === undefined ? null : [t._radius, t._intensity]);
      }
      var out = { sym: !!sm._symmetry, tools: tools };
      if (cam._quatRot && cam._trans && cam._center && cam._offset) {
        out.view = { q: Array.from(cam._quatRot), t: Array.from(cam._trans), c: Array.from(cam._center), o: Array.from(cam._offset) };
      }
      return out;
    },
    load: function (v) {
      var sm = manager(), sc = sculpting(), app = X.app();
      if (!v || !sm || !app) return;
      if (typeof v.sym === 'boolean' && sm._symmetry !== v.sym) {
        if (sc && sc._ctrlSymmetry) sc._ctrlSymmetry.setValue(v.sym);
        else sm._symmetry = v.sym;
      }
      (v.tools || []).forEach(function (r, i) {
        var t = sm.getTool(i), g = toolGui(i);
        if (!t || !r || !(r[0] > 0)) return;
        t._radius = r[0];
        if (r[1] >= 0) t._intensity = r[1];
        if (g && g._ctrlRadius) g._ctrlRadius.setValue(r[0], true);
        if (g && g._ctrlIntensity && r[1] >= 0) g._ctrlIntensity.setValue(Math.round(r[1] * 100), true);
      });
      var w = v.view, ok4 = function (a, n) { return Array.isArray(a) && a.length === n && a.every(isFinite); };
      if (w && ok4(w.q, 4) && ok4(w.t, 3) && ok4(w.c, 3) && ok4(w.o, 3)) {
        // the load turns the camera to the front over 200 ms (Camera.setMode), so after that
        setTimeout(function () {
          var cam = app.getCamera();
          for (var k in cam._timers) { clearInterval(cam._timers[k]); delete cam._timers[k]; }
          cam._quatRot = w.q.slice(); cam._trans = w.t.slice(); cam._center = w.c.slice(); cam._offset = w.o.slice();
          cam.updateView();
          app.render();
        }, 350);
      }
    }
  });

  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', start);
  else start();
})();
