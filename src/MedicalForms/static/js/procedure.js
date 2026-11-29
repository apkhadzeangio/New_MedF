/* Cath-lab procedure editor: device rows, segment picking on the artery map, live preview. */
(function () {
    var form = document.getElementById('pr-form');
    if (!form) { return; }
    var catalog = JSON.parse(document.getElementById('pr-catalog').textContent);
    var devices = JSON.parse(document.getElementById('pr-devices-data').textContent) || [];
    var list = document.getElementById('pr-devices');
    var empty = document.getElementById('pr-empty');
    var mapBox = document.getElementById('pr-map');
    var legend = document.getElementById('pr-legend');
    var hint = document.getElementById('pr-hint');
    var hidden = form.querySelector('input[name=devices]');
    var active = devices.length ? 0 : -1;
    var timer = null;
    var seq = 0;
    var zoomBtns = form.querySelectorAll('.pr-zoom .st-zoom-btn');
    var focusBtn = form.querySelector('.pr-zoom [data-zoom=focus]');
    var current = form.querySelector('.pr-zoom .st-zoom-btn.on');
    var currentZoom = current ? current.getAttribute('data-zoom') : 'all';

    function applyZoom() {
        var svg = mapBox.querySelector('svg.am');
        var btn = form.querySelector('.pr-zoom [data-zoom="' + currentZoom + '"]');
        if (!svg || !btn || !btn.getAttribute('data-viewbox')) { return; }
        svg.setAttribute('viewBox', btn.getAttribute('data-viewbox'));
        svg.classList.toggle('am-zoomed', currentZoom !== 'all');
    }

    zoomBtns.forEach(function (btn) {
        btn.addEventListener('click', function () {
            zoomBtns.forEach(function (b) { b.classList.toggle('on', b === btn); });
            currentZoom = btn.getAttribute('data-zoom');
            applyZoom();
        });
    });

    function el(tag, attrs, text) {
        var node = document.createElement(tag);
        Object.keys(attrs || {}).forEach(function (k) { node.setAttribute(k, attrs[k]); });
        if (text !== undefined) { node.textContent = text; }
        return node;
    }

    function option(select, value, label, current) {
        var o = el('option', {value: value}, label);
        if (String(current || '') === String(value)) { o.selected = true; }
        select.appendChild(o);
    }

    function numberField(label, key, device, attrs) {
        var wrap = el('label', {'class': 'fld pr-num'});
        wrap.appendChild(el('span', {}, label));
        var input = el('input', Object.assign({type: 'text', inputmode: 'decimal', 'class': 'form-control form-control-sm', 'data-key': key}, attrs || {}));
        input.value = device[key] === null || device[key] === undefined ? '' : String(device[key]).replace('.', ',');
        wrap.appendChild(input);
        return wrap;
    }

    function newDevice(kind) {
        return kind === 'stent'
            ? {kind: 'stent', subtype: 'des', deploy: 'self', diameter: null, length: null, segments: [], model: ''}
            : {kind: 'balloon', subtype: 'poba', pressure: null, diameter: null, length: null, segments: [], model: ''};
    }

    function render() {
        list.textContent = '';
        empty.hidden = devices.length > 0;
        devices.forEach(function (d, i) {
            var row = el('div', {'class': 'pr-dev ' + d.kind + (i === active ? ' active' : ''), 'data-i': i});
            var head = el('div', {'class': 'pr-dev-top'});
            var pick = el('button', {type: 'button', 'class': 'pr-pick', 'data-act': 'pick', 'aria-pressed': String(i === active),
                                     title: 'ამ მოწყობილობის სეგმენტების მონიშვნა რუკაზე'});
            pick.appendChild(el('span', {'class': 'pr-no'}, String(i + 1)));
            pick.appendChild(el('span', {}, d.kind === 'stent' ? 'სტენტი' : 'ბალონი'));
            head.appendChild(pick);

            var sub = el('select', {'class': 'form-select form-select-sm', 'data-key': 'subtype', 'aria-label': 'ტიპი'});
            (catalog[d.kind] || []).forEach(function (pair) { option(sub, pair[0], pair[1], d.subtype); });
            head.appendChild(sub);

            var tools = el('div', {'class': 'pr-tools'});
            tools.appendChild(el('button', {type: 'button', 'class': 'pr-tool', 'data-act': 'up', 'aria-label': 'ზემოთ'}, '↑'));
            tools.appendChild(el('button', {type: 'button', 'class': 'pr-tool', 'data-act': 'down', 'aria-label': 'ქვემოთ'}, '↓'));
            tools.appendChild(el('button', {type: 'button', 'class': 'pr-tool del', 'data-act': 'del', 'aria-label': 'წაშლა'}, '✕'));
            head.appendChild(tools);
            row.appendChild(head);

            var nums = el('div', {'class': 'pr-nums'});
            nums.appendChild(numberField('Ø მმ', 'diameter', d, {placeholder: '5'}));
            nums.appendChild(numberField('სიგრძე მმ', 'length', d, {placeholder: '80', inputmode: 'numeric'}));
            if (d.kind === 'balloon') {
                nums.appendChild(numberField('წნევა atm', 'pressure', d, {placeholder: '10', inputmode: 'numeric'}));
            } else {
                var dep = el('label', {'class': 'fld pr-num'});
                dep.appendChild(el('span', {}, 'გაშლა'));
                var depSel = el('select', {'class': 'form-select form-select-sm', 'data-key': 'deploy'});
                (catalog.deploy || []).forEach(function (pair) { option(depSel, pair[0], pair[1], d.deploy); });
                dep.appendChild(depSel);
                nums.appendChild(dep);
            }
            row.appendChild(nums);

            var segs = el('div', {'class': 'pr-segs'});
            if (!d.segments.length) {
                segs.appendChild(el('span', {'class': 'pr-warn'}, i === active ? 'დააჭირეთ სეგმენტებს რუკაზე' : 'სეგმენტი არ არის მონიშნული'));
            }
            d.segments.forEach(function (s) {
                var chip = el('button', {type: 'button', 'class': 'pr-seg', 'data-act': 'unseg', 'data-seg': s, title: 'მოხსნა'});
                chip.textContent = (catalog.segments[s] || s) + ' ✕';
                segs.appendChild(chip);
            });
            row.appendChild(segs);

            var model = el('input', {type: 'text', 'class': 'form-control form-control-sm pr-model', 'data-key': 'model',
                                     maxlength: '80', placeholder: 'მწარმოებელი / მოდელი (სურვილისამებრ)'});
            model.value = d.model || '';
            row.appendChild(model);
            list.appendChild(row);
        });
        hint.textContent = active >= 0
            ? 'მონიშვნა: ' + (active + 1) + ' — დააჭირეთ სეგმენტებს რუკაზე'
            : 'აირჩიეთ მოწყობილობა და დააჭირეთ სეგმენტებს რუკაზე';
        paint();
    }

    function paint() {
        var segs = active >= 0 && devices[active] ? devices[active].segments : [];
        mapBox.querySelectorAll('[data-seg]').forEach(function (g) {
            g.classList.toggle('sg-selected', segs.indexOf(g.getAttribute('data-seg')) >= 0);
        });
    }

    function parseNum(value) {
        var v = String(value || '').replace(',', '.').trim();
        if (!v) { return null; }
        var n = Number(v);
        return isFinite(n) ? n : null;
    }

    function preview() {
        clearTimeout(timer);
        timer = setTimeout(function () {
            var mine = ++seq;
            var data = new FormData();
            data.append('csrfmiddlewaretoken', form.querySelector('[name=csrfmiddlewaretoken]').value);
            data.append('devices', JSON.stringify(devices));
            data.append('preview', '1');
            fetch(form.action, {method: 'POST', body: data, headers: {'X-Requested-With': 'XMLHttpRequest'}, credentials: 'same-origin'})
                .then(function (r) { return r.ok ? r.json() : null; })
                .then(function (j) {
                    if (!j || mine !== seq) { return; }
                    mapBox.innerHTML = j.map_html;
                    legend.innerHTML = j.legend_html;
                    if (focusBtn) {
                        focusBtn.setAttribute('data-viewbox', j.focus || '');
                        focusBtn.hidden = !j.focus;
                        if (!j.focus && currentZoom === 'focus') { currentZoom = 'all'; }
                        zoomBtns.forEach(function (b) { b.classList.toggle('on', b.getAttribute('data-zoom') === currentZoom); });
                    }
                    applyZoom();
                    paint();
                })
                .catch(function () {});
        }, 250);
    }

    function changed(full) {
        if (full) { render(); } else { paint(); }
        preview();
    }

    form.querySelectorAll('[data-add]').forEach(function (b) {
        b.addEventListener('click', function () {
            devices.push(newDevice(b.getAttribute('data-add')));
            active = devices.length - 1;
            changed(true);
        });
    });

    list.addEventListener('click', function (e) {
        var btn = e.target.closest('[data-act]');
        if (!btn) { return; }
        var row = btn.closest('.pr-dev');
        var i = Number(row.getAttribute('data-i'));
        var act = btn.getAttribute('data-act');
        if (act === 'pick') {
            active = active === i ? -1 : i;
            render();
            return;
        }
        if (act === 'del') {
            devices.splice(i, 1);
            if (active === i) { active = -1; } else if (active > i) { active -= 1; }
        } else if (act === 'up' && i > 0) {
            devices.splice(i - 1, 0, devices.splice(i, 1)[0]);
            if (active === i) { active = i - 1; } else if (active === i - 1) { active = i; }
        } else if (act === 'down' && i < devices.length - 1) {
            devices.splice(i + 1, 0, devices.splice(i, 1)[0]);
            if (active === i) { active = i + 1; } else if (active === i + 1) { active = i; }
        } else if (act === 'unseg') {
            var s = btn.getAttribute('data-seg');
            devices[i].segments = devices[i].segments.filter(function (x) { return x !== s; });
        } else {
            return;
        }
        changed(true);
    });

    list.addEventListener('focusin', function (e) {
        var row = e.target.closest('.pr-dev');
        if (!row) { return; }
        var i = Number(row.getAttribute('data-i'));
        if (i !== active) {
            active = i;
            list.querySelectorAll('.pr-dev').forEach(function (r) {
                var on = Number(r.getAttribute('data-i')) === i;
                r.classList.toggle('active', on);
                r.querySelector('.pr-pick').setAttribute('aria-pressed', String(on));
            });
            hint.textContent = 'მონიშვნა: ' + (i + 1) + ' — დააჭირეთ სეგმენტებს რუკაზე';
            paint();
        }
    });

    list.addEventListener('change', function (e) {
        var key = e.target.getAttribute('data-key');
        if (!key) { return; }
        var i = Number(e.target.closest('.pr-dev').getAttribute('data-i'));
        var d = devices[i];
        if (key === 'diameter' || key === 'length' || key === 'pressure') {
            d[key] = parseNum(e.target.value);
        } else {
            d[key] = e.target.value;
        }
        changed(false);
    });

    function toggleSegment(key) {
        if (active < 0 || !devices[active]) {
            hint.textContent = 'ჯერ აირჩიეთ ან დაამატეთ მოწყობილობა';
            return;
        }
        var segs = devices[active].segments;
        var at = segs.indexOf(key);
        if (at >= 0) { segs.splice(at, 1); } else { segs.push(key); }
        changed(true);
    }

    mapBox.addEventListener('click', function (e) {
        var g = e.target.closest('[data-seg]');
        if (g) { toggleSegment(g.getAttribute('data-seg')); }
    });
    mapBox.addEventListener('keydown', function (e) {
        if (e.key !== 'Enter' && e.key !== ' ') { return; }
        var g = e.target.closest('[data-seg]');
        if (g) { e.preventDefault(); toggleSegment(g.getAttribute('data-seg')); }
    });

    form.addEventListener('submit', function () {
        list.querySelectorAll('[data-key]').forEach(function (input) {
            var i = Number(input.closest('.pr-dev').getAttribute('data-i'));
            var key = input.getAttribute('data-key');
            devices[i][key] = (key === 'diameter' || key === 'length' || key === 'pressure') ? parseNum(input.value) : input.value;
        });
        hidden.value = JSON.stringify(devices);
    });

    render();
    applyZoom();
}());
