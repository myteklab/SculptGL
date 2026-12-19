// Brush presets, stamps and paint swatches (spec 337 C5 to C7). A preset is saved settings on an
// existing tool, not a new tool class. Stamps are alpha pictures handed to the bundle's own
// onLoadAlphaImage, which adds them to every tool's Alpha list.
(function () {
  'use strict';

  var X = window.sculptExt, ui = X.ui, T = ui.T;
  // Bump when a stamp picture is redrawn (tools/make-stamps.cjs); the files are cached by name.
  var STAMP_V = 3;
  var STAMPS = ['Scales', 'Bricks', 'Weave', 'Stitches', 'Rivets', 'Wood grain', 'Stone', 'Dots', 'Hex grid', 'Bark'];

  // yagui widgets keep the row they sit in; the row's text is the label.
  function ctrl(g, re) {
    var list = (g && g._ctrls) || [];
    for (var i = 0; i < list.length; i++) {
      var w = list[i], t = w && w.domContainer && w.domContainer.textContent;
      if (t && re.test(t)) return w;
    }
    return null;
  }

  function useTool(i) {
    var sc = ui.sculpting();
    if (sc) sc._ctrlSculpt.setValue(i);
    return { tool: ui.manager().getTool(i), gui: ui.toolGui(i) };
  }

  function setRadius(t, v) { if (t.gui._ctrlRadius) t.gui._ctrlRadius.setValue(v); }
  function setStrength(t, v) { if (t.gui._ctrlIntensity) t.gui._ctrlIntensity.setValue(v); }
  // A preset starts from building up: Dig in left on from earlier turned Polish into a dig.
  function digOff(t) { if (t.tool._negative && t.gui.toggleNegative) t.gui.toggleNegative(); }

  function pickAlpha(g, re) {
    var c = g && g._ctrlAlpha;
    if (!c || !c.domSelect) return;
    var opts = c.domSelect.options;
    for (var i = 0; i < opts.length; i++) if (re.test(opts[i].textContent)) { c.setValue(opts[i].value); return; }
  }

  var PRESETS = [
    ['Clay strips', 'Builds up in flat bands, for blocking in big forms', function () {
      if (X.tools) { var c = useTool(X.tools.CLAY); digOff(c); setStrength(c, 50); return; }
      var t = useTool(T.BRUSH);
      pickAlpha(t.gui, /square/i);
      var acc = ctrl(t.gui, /^Accumulate/);
      if (acc) acc.setValue(true); else t.tool._accumulate = true;
      digOff(t);
      setStrength(t, 50);
    }],
    ['Snake hook', 'Pulls out horns, tails and tentacles, adding detail as it pulls', function () {
      useTool(X.tools ? X.tools.SNAKE : T.DRAG);
      var app = X.app(), g = X.gui(), topo = g && g._ctrlTopology, mesh = app && app.getMesh();
      if (mesh && !mesh.isDynamic && topo && topo._ctrlDynamic) {
        topo._ctrlDynamic.setValue(true);
        // on a shape with layers this asks first, and may not happen
        if (app.getMesh() && app.getMesh().isDynamic) {
          X.notify('Snake hook turned on Dynamic topology, so the shape grows detail where you pull.', 'info', null, false, 'brush');
        }
      }
    }],
    ['Detail', 'A small Crease, for lines and wrinkles', function () {
      var t = useTool(T.CREASE);
      setRadius(t, 15);
      setStrength(t, 50);
      digOff(t);
    }],
    ['Polish', 'A gentle Flatten, for smooth hard surfaces', function () {
      var t = useTool(T.FLATTEN);
      setStrength(t, 15);
      digOff(t);
    }]
  ];

  function buildPresets() {
    var box = ui.h('div', 'sgx-chips');
    PRESETS.forEach(function (p) {
      var b = ui.h('button', 'sgx-chip');
      b.type = 'button';
      b.textContent = p[0];
      b.title = p[1];
      b.addEventListener('mousedown', function (e) { e.preventDefault(); });
      b.addEventListener('click', function () { p[2](); ui.sync(); });
      box.appendChild(b);
    });
    ui.slots.presets.appendChild(box);
  }

  // ---- stamps ----

  var stampRow, stampSelect, optionCount = -1;

  function loadStamps() {
    var app = X.app();
    STAMPS.forEach(function (name) {
      var file = 'resources/alpha/stamp-' + name.toLowerCase().replace(/ /g, '-') + '.png?v=' + STAMP_V;
      X.loadImage(file).then(function (img) { app.onLoadAlphaImage(img, name, null); }, function (err) {
        console.warn('[sculptgl ext] stamp ' + name, err);
      });
    });
  }

  // The asset picker in the platform; the old file input outside it.
  function importStamp() {
    var app = X.app(), sm = ui.manager();
    if (!X.hooks.pickImage) {
      var input = document.getElementById('alphaopen');
      if (input) { input.__sgxPass = true; input.click(); }
      return;
    }
    var g = sm && ui.toolGui(sm.getToolIndex());
    X.pickImage().then(function (pick) {
      if (!pick) return;
      return X.loadImage(pick.url).then(function (img) {
        app.onLoadAlphaImage(img, (pick.name || 'Stamp').replace(/\.[a-z0-9]+$/i, ''), g);
      });
    }).catch(function (err) {
      console.warn('[sculptgl ext] import stamp', err);
      X.notify('That picture could not be used as a stamp.', 'error', null, false, 'brush');
    });
  }

  // The Sculpting panel's own "Import alpha" clicks the hidden file input; in the platform that
  // click opens the asset picker instead.
  function routeAlphaInput() {
    var input = document.getElementById('alphaopen');
    if (!input || input.__sgxRouted) return;
    input.__sgxRouted = true;
    input.addEventListener('click', function (e) {
      if (input.__sgxPass) { input.__sgxPass = false; return; }
      if (!X.hooks.pickImage) return;
      e.preventDefault();
      importStamp();
    });
  }

  function buildStamps() {
    stampRow = ui.h('label', 'sgx-range sgx-stamp');
    var text = ui.h('span');
    text.textContent = 'Stamp';
    stampSelect = document.createElement('select');
    stampSelect.addEventListener('change', function () {
      var sm = ui.manager(), g = sm && ui.toolGui(sm.getToolIndex());
      if (g && g._ctrlAlpha) g._ctrlAlpha.setValue(stampSelect.value);
      stampSelect.blur();
    });
    var imp = ui.button('sgx-wide', 'M12 4v11M7 10l5 5 5-5M5 20h14', 'Your own');
    imp.title = 'Use one of your pictures as a stamp';
    imp.addEventListener('click', importStamp);
    stampRow.appendChild(text);
    stampRow.appendChild(stampSelect);
    stampRow.appendChild(imp);
    stampRow.title = 'A picture pressed into the surface with each dab';
    ui.slots.tool.appendChild(stampRow);
  }

  function syncStamp(g) {
    var c = g && g._ctrlAlpha;
    ui.show(stampRow, !!c);
    if (!c || !c.domSelect) return;
    var src = c.domSelect.options;
    if (src.length !== optionCount) {
      stampSelect.innerHTML = '';
      for (var i = 0; i < src.length; i++) {
        var o = document.createElement('option');
        o.value = src[i].value;
        o.textContent = src[i].textContent;
        stampSelect.appendChild(o);
      }
      optionCount = src.length;
    }
    if (document.activeElement !== stampSelect) stampSelect.value = c.domSelect.value;
  }

  // ---- paint swatches ----

  var SWATCHES = ['#ffffff', '#b8b8b8', '#5c5c5c', '#1a1a1a', '#f2c9a0', '#8d5a3b', '#d93b3b', '#f08a24', '#f5d33a',
    '#4caf50', '#3b7dd8', '#8e4fc2'];
  var recent = [], paintBox, recentBox;

  function hex(rgb) {
    return '#' + rgb.slice(0, 3).map(function (v) {
      var s = Math.round(Math.max(0, Math.min(1, v)) * 255).toString(16);
      return s.length < 2 ? '0' + s : s;
    }).join('');
  }
  function rgb(h) { return [1, 3, 5].map(function (i) { return parseInt(h.substr(i, 2), 16) / 255; }); }

  function colorWidget() {
    var g = ui.toolGui(T.PAINT), list = (g && g._ctrls) || [];
    for (var i = 0; i < list.length; i++) if (list[i] && list[i].domColor) return list[i];
    return null;
  }

  function setColor(h) {
    var w = colorWidget();
    if (w) w.setValue(rgb(h));
  }

  function swatch(h) {
    var b = ui.h('button', 'sgx-swatch');
    b.type = 'button';
    b.style.background = h;
    b.title = h;
    b.setAttribute('aria-label', 'Paint color ' + h);
    b.addEventListener('mousedown', function (e) { e.preventDefault(); });
    b.addEventListener('click', function () { setColor(h); });
    return b;
  }

  function drawRecent() {
    recentBox.innerHTML = '';
    recent.forEach(function (h) { recentBox.appendChild(swatch(h)); });
    recentBox.previousSibling.hidden = !recent.length;
  }

  function remember() {
    var tool = ui.manager().getTool(T.PAINT);
    var h = hex(Array.prototype.slice.call(tool._color));
    if (recent[0] === h) return;
    recent = [h].concat(recent.filter(function (r) { return r !== h; })).slice(0, 8);
    drawRecent();
  }

  function buildPaint() {
    paintBox = ui.h('div', 'sgx-ctx');
    var grid = ui.h('div', 'sgx-swatches');
    SWATCHES.forEach(function (h) { grid.appendChild(swatch(h)); });
    paintBox.appendChild(grid);
    var label = ui.h('div', 'sgx-section-title');
    label.textContent = 'Used here';
    label.hidden = true;
    paintBox.appendChild(label);
    recentBox = ui.h('div', 'sgx-swatches');
    paintBox.appendChild(recentBox);
    ui.slots.tool.appendChild(paintBox);

    // A paint stroke ends on the pointer's release over the canvas.
    window.addEventListener('pointerup', function (e) {
      var sm = ui.manager();
      if (sm && sm.getToolIndex() === T.PAINT && e.target && e.target.id === 'canvas') setTimeout(remember, 0);
    }, true);
  }

  X.addTail('paint', {
    save: function () { return recent.length ? { recent: recent } : null; },
    load: function (v) {
      recent = v && Array.isArray(v.recent) ? v.recent.filter(function (h) { return /^#[0-9a-f]{6}$/.test(h); }).slice(0, 8) : [];
      if (recentBox) drawRecent();
    }
  });

  var stampsLoaded = false;
  X.on('tick', function () {
    var sm = ui.manager();
    if (!sm) return;
    if (!stampsLoaded && X.gui()) { stampsLoaded = true; loadStamps(); }
    routeAlphaInput();
    var i = sm.getToolIndex();
    syncStamp(ui.toolGui(i));
    ui.show(paintBox, i === T.PAINT);
  });

  ui.whenReady(function () {
    buildPresets();
    buildStamps();
    buildPaint();
  });
  X.brushes = { presets: PRESETS, setColor: setColor, remember: remember, hex: hex, recent: function () { return recent; } };
})();
