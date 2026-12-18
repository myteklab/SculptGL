// Reference picture (spec 337 C8): a see-through picture pinned to the screen, not the model,
// so a student can sculpt over a drawing of the side of a head. It comes from the asset picker,
// and so does the Background panel's Import. Saved with the sculpt as the picture's address.
(function () {
  'use strict';

  var X = window.sculptExt, ui = X.ui;
  var box, img, opacityIn, state = null, localFile, pending;

  function dirty() { if (X.hooks.markDirty) X.hooks.markDirty(); }

  function clampBox() {
    if (!state) return;
    var w = Math.max(120, Math.min(state.w, window.innerWidth - 20));
    state.w = w;
    state.x = Math.max(0, Math.min(state.x, window.innerWidth - 60));
    state.y = Math.max(0, Math.min(state.y, window.innerHeight - 40));
    box.style.left = state.x + 'px';
    box.style.top = state.y + 'px';
    box.style.width = w + 'px';
    img.style.opacity = state.opacity;
    opacityIn.value = Math.round(state.opacity * 100);
  }

  function show(src, saved) {
    return X.loadImage(src).then(function (loaded) {
      img.src = loaded.src;
      var r = document.getElementById('viewport').getBoundingClientRect();
      state = saved || { x: r.left + r.width * 0.55, y: r.top + 60, w: Math.min(360, r.width * 0.35), opacity: 0.5 };
      state.url = /^(blob|data):/.test(src) ? null : src;
      box.hidden = false;
      clampBox();
    });
  }

  function close() {
    box.hidden = true;
    img.removeAttribute('src');
    if (state && state.url) dirty();
    state = null;
  }

  function choose() {
    if (!X.hooks.pickImage) { localFile.click(); return; }
    X.pickImage().then(function (pick) {
      if (!pick) return;
      return show(pick.url, state && { x: state.x, y: state.y, w: state.w, opacity: state.opacity }).then(dirty);
    }).catch(function (err) {
      console.warn('[sculptgl ext] reference', err);
      X.notify('That picture could not be opened.', 'error', null, false, 'reference');
    });
  }

  function drag(handle, move) {
    handle.addEventListener('pointerdown', function (e) {
      if (e.target.closest('input,button')) return;
      e.preventDefault();
      handle.setPointerCapture(e.pointerId);
      var sx = e.clientX, sy = e.clientY, start = { x: state.x, y: state.y, w: state.w };
      function onMove(ev) { move(start, ev.clientX - sx, ev.clientY - sy); clampBox(); }
      function onUp() {
        handle.removeEventListener('pointermove', onMove);
        handle.removeEventListener('pointerup', onUp);
        dirty();
      }
      handle.addEventListener('pointermove', onMove);
      handle.addEventListener('pointerup', onUp);
    });
  }

  function build() {
    box = ui.h('div', 'sgx-ref');
    box.hidden = true;
    var head = ui.h('div', 'sgx-ref-head');
    var title = ui.h('span');
    title.textContent = 'Reference';
    opacityIn = document.createElement('input');
    opacityIn.type = 'range';
    opacityIn.min = 10;
    opacityIn.max = 100;
    opacityIn.title = 'How see-through the picture is';
    opacityIn.addEventListener('input', function () { state.opacity = opacityIn.value / 100; clampBox(); });
    opacityIn.addEventListener('change', function () { opacityIn.blur(); dirty(); });
    var swap = ui.button('sgx-tool', 'M4 7h13l-3-3M20 17H7l3 3', 'Pick another picture');
    swap.addEventListener('click', choose);
    var shut = ui.button('sgx-tool', 'M6 6l12 12M18 6L6 18', 'Close the picture');
    shut.addEventListener('click', close);
    [title, opacityIn, swap, shut].forEach(function (el) { head.appendChild(el); });
    img = document.createElement('img');
    img.alt = '';
    img.draggable = false;
    var grip = ui.h('div', 'sgx-ref-grip');
    grip.title = 'Drag to resize';
    box.appendChild(head);
    box.appendChild(img);
    box.appendChild(grip);
    document.body.appendChild(box);
    drag(head, function (s, dx, dy) { state.x = s.x + dx; state.y = s.y + dy; });
    drag(grip, function (s, dx) { state.w = s.w + dx; });

    localFile = document.createElement('input');
    localFile.type = 'file';
    localFile.accept = 'image/*';
    localFile.hidden = true;
    localFile.addEventListener('change', function () {
      var f = localFile.files[0];
      localFile.value = '';
      if (f) show(URL.createObjectURL(f), null);
    });
    document.body.appendChild(localFile);

    var btn = ui.button('sgx-tool', 'M4 5h16v14H4zM4 16l5-5 4 4 3-3 4 4M15.5 8.5a1.5 1.5 0 1 0 .01 0', 'Reference picture');
    btn.title = 'Put a picture over the view to sculpt from, like a side view of a head';
    btn.addEventListener('click', function () { if (box.hidden) choose(); else close(); });
    ui.slots.pad.appendChild(btn);
    window.addEventListener('resize', clampBox);
    if (pending) { var v = pending; pending = null; refPart.load(v); }
  }

  var refPart = {
    save: function () {
      if (!state || !state.url || box.hidden) return null;
      return { url: state.url, x: Math.round(state.x), y: Math.round(state.y), w: Math.round(state.w), opacity: state.opacity };
    },
    load: function (v) {
      if (!box) { pending = v; return; }
      if (!v || typeof v.url !== 'string') { box.hidden = true; state = null; return; }
      show(v.url, { x: +v.x || 0, y: +v.y || 0, w: +v.w || 300, opacity: Math.max(0.1, Math.min(1, +v.opacity || 0.5)) })
        .catch(function () { X.notify('The reference picture could not be loaded.', 'info', null, false, 'reference'); });
    }
  };
  X.addTail('reference', refPart);

  // The Background panel's Import clicks a hidden file input; in the platform it gets the picker.
  function routeBackground() {
    var input = document.getElementById('backgroundopen');
    if (!input || input.__sgxRouted) return;
    input.__sgxRouted = true;
    input.addEventListener('click', function (e) {
      if (!X.hooks.pickImage) return;
      e.preventDefault();
      X.pickImage().then(function (pick) {
        if (!pick) return;
        return X.loadImage(pick.url).then(function (pic) {
          var app = X.app(), bg = app.getBackground(), c = app.getCanvas ? app.getCanvas() : document.getElementById('canvas');
          bg.loadBackgroundTexture(pic);
          bg.onResize(c.width, c.height);
          app.render();
        });
      }).catch(function () {
        X.notify('That picture could not be used as the background.', 'error', null, false, 'reference');
      });
    });
  }

  X.on('tick', routeBackground);
  ui.whenReady(build);
})();
