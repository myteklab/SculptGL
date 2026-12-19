// What SculptGL's menu search covers. The engine (menu-search.js) is shared with other apps and
// is not edited here.
//
// Nothing is listed by hand. yagui builds the top bar menus and the side panel when the app
// starts, and js/ext builds the tool bar, the view pad and the Shapes, Layers and Print panels, so
// the index is read from that DOM each time the box opens: a new setting, button or tool is found
// with no change here.
//
// Picking a result picks a tool or opens a panel. Anything else (Clear scene, Remesh, Make a
// spin GIF) is only shown and flashed, and the student clicks it: a search never runs a step that
// changes the sculpt or makes a file.
(function () {
    function slug(s) {
        return String(s || '').replace(/\s*\([^)]*\)/g, ' ').replace(/[^a-zA-Z0-9 ]+/g, ' ').replace(/\s+/g, ' ').trim().toLowerCase();
    }

    function text(el) {
        var s = '';
        for (var i = 0; i < el.childNodes.length; i++) if (el.childNodes[i].nodeType === 3) s += el.childNodes[i].textContent;
        return s.replace(/\s+/g, ' ').trim();
    }

    function hiddenUpTo(el, stop) {
        for (var n = el; n && n !== stop; n = n.parentElement) {
            if (n.hidden || (n.style && n.style.display === 'none')) return true;
        }
        return false;
    }

    function later(fn) { setTimeout(fn, 60); }

    // The view pad's and tool bar's buttons are icons; their names are in aria-label.
    function nameOf(b) {
        return (b.getAttribute('aria-label') || '').replace(/\s*\([^)]*\)\s*$/, '').replace(/:.*$/, '').trim() || b.textContent.trim();
    }

    // ---- top bar menus ----
    // They open on hover. A result holds its menu open until the next press anywhere else.
    var held = null;
    function holdMenu(li) {
        release();
        held = li;
        li.classList.add('sgx-menu-held');
        li.addEventListener('mouseleave', release, { once: true });
    }
    function release() {
        if (held) held.classList.remove('sgx-menu-held');
        held = null;
    }
    function watchPresses() {
        document.addEventListener('pointerdown', function (e) {
            if (held && !held.contains(e.target)) release();
        }, true);
    }

    function topbar() {
        var out = [];
        document.querySelectorAll('.gui-topbar > ul > li').forEach(function (menu) {
            var title = text(menu);
            if (!title) return;
            out.push({
                kind: 'menu', key: 'menu:' + slug(title), label: title, path: 'Top bar',
                run: function () { holdMenu(menu); later(function () { MenuSearch.flash(menu); }); }
            });
            var group = '';
            Array.prototype.forEach.call(menu.querySelectorAll(':scope > ul > *'), function (line) {
                if (line.classList.contains('group-title')) { group = line.textContent.trim(); return; }
                if (line.tagName !== 'LI' || line.hidden) return;
                var lab = line.querySelector('.gui-label-side');
                var label = lab ? lab.textContent.trim() : text(line);
                if (!label) return;
                out.push({
                    kind: 'setting', key: 'menu:' + slug(label), label: label,
                    path: [title, group].filter(Boolean).join(' > '),
                    run: function () { holdMenu(menu); later(function () { MenuSearch.flash(line); }); }
                });
            });
        });
        return out;
    }

    // ---- the side panel (Topology, Rendering, Sculpting) ----
    // A line hidden on purpose belongs to another tool or a switch that is off, and is not offered.
    function sidebar() {
        var out = [];
        document.querySelectorAll('.gui-sidebar > ul').forEach(function (folder) {
            var head = folder.querySelector(':scope > label');
            var title = head ? head.textContent.trim() : '';
            var group = '';
            Array.prototype.forEach.call(folder.children, function (line) {
                if (line.classList.contains('group-title')) { group = line.hidden ? '' : line.textContent.trim(); return; }
                if (line.tagName !== 'LI' || line.hidden) return;
                var lab = line.querySelector('.gui-label-side'), btn = line.querySelector('button');
                var label = lab ? lab.textContent.trim() : (btn ? btn.textContent.trim() : text(line));
                if (!label) return;
                // The brush's stamp picture is labeled just "Texture" under Alpha, and on an exact
                // match it came before Make a texture (Mac pass 17a).
                if (group === 'Alpha' && label === 'Texture') label = 'Alpha texture';
                out.push({
                    kind: 'setting', key: 'menu:' + slug(label), label: label,
                    path: [title, group].filter(Boolean).join(' > '),
                    run: function () {
                        if (head && folder.getAttribute('opened') === 'false') {
                            head.dispatchEvent(new MouseEvent('mousedown', { bubbles: true }));
                        }
                        later(function () { MenuSearch.flash(line); });
                    }
                });
            });
        });
        return out;
    }

    // ---- tools ----
    // The bar holds most of them; Twist and Local scale are only in the Sculpting menu's list.
    function tools() {
        var out = [], onBar = {};
        document.querySelectorAll('.sgx-tools button').forEach(function (b) {
            var name = nameOf(b);
            onBar[slug(name)] = 1;
            out.push({
                kind: 'tool', key: 'tool:' + slug(name), label: name, path: 'Tools', body: b.title,
                run: function () { b.click(); later(function () { MenuSearch.flash(b); }); }
            });
        });
        var g = window.sculptExt && window.sculptExt.gui();
        var pick = g && g._ctrlSculpting && g._ctrlSculpting._ctrlSculpt;
        if (pick && pick.domSelect) {
            Array.prototype.forEach.call(pick.domSelect.options, function (o) {
                var name = o.textContent.replace(/\s*\([^)]*\)\s*$/, '').trim();
                // the bar says Mask where the list says Masking
                if (!name || onBar[slug(name)] || onBar[slug(name).replace(/ing$/, '')]) return;
                out.push({
                    kind: 'tool', key: 'tool:' + slug(name), label: name, path: 'Tools', note: 'in the Sculpting menu',
                    run: function () {
                        pick.setValue(+o.value);
                        if (window.sculptExt.ui) window.sculptExt.ui.sync();
                        later(function () { MenuSearch.flash(document.querySelector('.sgx-toolname')); });
                    }
                });
            });
        }
        return out;
    }

    // ---- the tool bar and the view pad ----
    function bars() {
        var out = [];
        [['.sgx-bar', 'Tool bar'], ['.sgx-pad', 'View']].forEach(function (src) {
            var root = document.querySelector(src[0]);
            if (!root) return;
            root.querySelectorAll('button, .sgx-range').forEach(function (el) {
                if (el.closest('.sgx-tools') || hiddenUpTo(el, root)) return;
                var range = el.classList.contains('sgx-range');
                var name = range ? el.textContent.trim() : nameOf(el);
                var panel = !range && panelFor(name);
                out.push({
                    kind: panel ? 'panel' : 'button', key: 'ui:' + slug(name), label: name, path: src[1], body: el.title,
                    run: function () {
                        if (panel) openPanel(panel);
                        later(function () { MenuSearch.flash(el); });
                    }
                });
            });
        });
        return out;
    }

    // ---- the Shapes, Layers and Print panels ----
    // The Shapes panel has no class of its own: it is the one that is neither of the other two.
    function panelFor(name) {
        var panels = Array.prototype.slice.call(document.querySelectorAll('.sgx-panel'));
        if (name === 'Layers') return panels.filter(function (p) { return p.classList.contains('sgx-layers'); })[0] || null;
        if (name === 'Print') return panels.filter(function (p) { return p.classList.contains('sgx-print'); })[0] || null;
        if (name === 'Shapes') return panels.filter(function (p) { return !p.classList.contains('sgx-layers') && !p.classList.contains('sgx-print'); })[0] || null;
        return null;
    }
    function openerOf(panel) {
        var found = null;
        ['Shapes', 'Layers', 'Print'].forEach(function (n) {
            if (panelFor(n) === panel) found = document.querySelector('.sgx-bar button[aria-label="' + n + '"]');
        });
        return found;
    }
    function openPanel(panel) {
        var b = openerOf(panel);
        if (panel.hidden && b) b.click();
    }

    function panels() {
        var out = [];
        ['Shapes', 'Layers', 'Print'].forEach(function (n) {
            var panel = panelFor(n);
            if (!panel) return;
            // Layer rows are the student's own names, and check results come and go.
            panel.querySelectorAll('button, label').forEach(function (el) {
                if (el.closest('.sgx-layer-list, .sgx-results')) return;
                // A field's label is its words, not the options of the list inside it.
                var words = el.tagName === 'LABEL' && el.querySelector('span');
                var name = el.tagName === 'LABEL' ? text(el) || (words ? words.textContent.trim() : el.textContent.trim()) : nameOf(el);
                if (!name) return;
                var sec = el.closest('.sgx-section');
                var head = sec && sec.querySelector('.sgx-section-title');
                out.push({
                    kind: 'button', key: 'ui:' + slug(name), label: name, body: el.title,
                    path: [n, head ? head.textContent.trim() : ''].filter(Boolean).join(' > '),
                    run: function () { openPanel(panel); later(function () { MenuSearch.flash(el); }); }
                });
            });
        });
        return out;
    }

    var config = {
        mount: '.gui-topbar',
        mountAt: 'end',
        placeholder: 'Search tools and settings',
        emptyHint: 'Try one word, like "smooth" or "layer".',
        dialogs: [],

        extras: function () { return tools().concat(bars(), panels(), sidebar(), topbar()); },

        // The words students type, pointed at keys made above from the labels: tool:, ui:
        // (our bar, pad and panels) and menu: (yagui's). MenuSearch.problems() reports one that
        // no longer matches anything.
        words: [
            { say: 'draw sculpt build', find: ['tool:brush', 'tool:clay strips'] },
            { say: 'puff puffy fat swell balloon grow bloat', find: ['tool:inflate'] },
            { say: 'soft soften blur bumpy even', find: ['tool:smooth'] },
            { say: 'flat level sand plane', find: ['tool:flatten', 'tool:clay strips'] },
            { say: 'sharp sharpen ridge squeeze edge', find: ['tool:pinch'] },
            { say: 'line lines wrinkle wrinkles groove carve scratch', find: ['tool:crease'] },
            { say: 'pull grab stretch tug', find: ['tool:drag', 'tool:snake hook'] },
            { say: 'horn horns tail spike spikes tentacle arm arms leg legs ear ears', find: ['tool:snake hook'] },
            { say: 'color colour colors paint painting', find: ['tool:paint'] },
            { say: 'masking hide protect freeze lock lasso', find: ['tool:mask'] },
            { say: 'rotate turn scale resize position', find: ['tool:transform'] },
            { say: 'shift slide nudge', find: ['tool:move'] },
            { say: 'twirl swirl', find: ['tool:twist'] },
            { say: 'big small bigger smaller radius brush size', find: ['ui:size'] },
            { say: 'power strong weak intensity amount', find: ['ui:strength'] },
            { say: 'shaky wobbly jitter stabilizer stabilize', find: ['ui:steady'] },
            { say: 'mirror symmetric sides', find: ['ui:symmetry', 'ui:mirror copy', 'ui:make symmetric'] },
            { say: 'dig inward reverse negative', find: ['ui:dig in'] },
            { say: 'oops mistake', find: ['ui:undo'] },
            { say: 'ball box block primitive object new', find: ['ui:shapes', 'ui:sphere', 'ui:cube'] },
            { say: 'merge combine glue attach weld connect', find: ['ui:join', 'ui:blend into one'] },
            { say: 'hole subtract boolean', find: ['ui:cut'] },
            { say: 'chop knife scissors', find: ['ui:cut away', 'ui:slice in two'] },
            { say: 'separate detach', find: ['ui:split in two'] },
            { say: 'printer printing stl 3d', find: ['ui:print', 'ui:check', 'ui:3d printer sim'] },
            { say: 'animate animation rig skeleton bones', find: ['ui:mesh2motion'] },
            { say: 'gif video spin turntable movie', find: ['ui:make a spin gif'] },
            { say: 'picture image photo trace', find: ['ui:reference picture'] },
            { say: 'closer magnify', find: ['ui:zoom in'] },
            { say: 'scroll move view', find: ['ui:pan'] },
            { say: 'detail details polygons resolution smoother', find: ['menu:subdivide', 'menu:remesh'] },
            { say: 'wires', find: ['menu:wireframe'] },
            { say: 'texture textures uv unwrap bake image skin', find: ['ui:make a texture'] },
            { say: 'glb gltf download blockbench', find: ['ui:save as glb'] }
        ],

        enabled: function () { return !!window.sculptglApp; }
    };

    // The page builds the top bar when the app starts, after this file runs, so the box goes in on
    // the app's 'gui' event. scripts/menu-search-check.cjs runs this file with no window and reads
    // the config straight away.
    if (typeof window !== 'undefined' && window.sculptExt) window.sculptExt.on('gui', function () { watchPresses(); MenuSearch.init(config); });
    else MenuSearch.init(config);
})();
