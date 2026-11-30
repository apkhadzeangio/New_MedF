/* Stage II-B, III & IV Full Hospital Information System (HIS) Workspace (`/1c/`) */
(function () {
    'use strict';

    function $(id) { return document.getElementById(id); }
    function esc(s) {
        return String(s == null ? '' : s)
            .replace(/&/g, '&amp;').replace(/</g, '&lt;')
            .replace(/>/g, '&gt;').replace(/"/g, '&quot;');
    }

    function fmtDate(iso) {
        var s = String(iso || '').trim();
        if (!s || s.indexOf('0001-01-01') === 0) return '—';
        var m = s.match(/^(\d{4})-(\d{2})-(\d{2})(?:[T ](\d{2}):(\d{2}))?/);
        if (!m) return s;
        return m[3] + '.' + m[2] + '.' + m[1] + (m[4] ? (' ' + m[4] + ':' + m[5]) : '');
    }

    function api(url, opts) {
        var csrf = window.C1EmrBridge ? window.C1EmrBridge.getCsrf() : '';
        var cfg = Object.assign({
            credentials: 'same-origin',
            headers: { 'Accept': 'application/json', 'Content-Type': 'application/json', 'X-CSRFToken': csrf }
        }, opts || {});
        return fetch(url, cfg).then(function (r) {
            return r.json().catch(function () { return {}; }).then(function (d) {
                if (!r.ok) throw new Error(d.error || ('HTTP ' + r.status));
                return d;
            });
        });
    }

    function patMeta() {
        var st = window.C1EmrBridge ? window.C1EmrBridge.getState() : {};
        var pd = st.patData || {};
        var p = pd.patient || {};
        var cards = pd.cards || [];
        var ac = cards.find(function (c) { return c.ref_key === pd.active_card_key; }) || cards[0] || {};
        var rawPk = st.pkey || '';
        return {
            c1_patient_key: rawPk.indexOf('local-pat:') === 0 ? '' : rawPk,
            c1_card_key: (st.ckey && st.ckey !== 'all') ? st.ckey : (ac.ref_key || ''),
            patient_name: p.name || '',
            person_id: p.person_id || '',
            birth_date: (p.birth_date || '').slice(0, 10),
            card_number: ac.number || '',
            department_name: ((pd.hospitalizations || [])[0] || {}).department || ''
        };
    }

    /* ---------- 1. Patient Service / TerraLab Orders Tab ---------- */
    function renderOrdersTab(host) {
        var m = patMeta();
        host.innerHTML = '<div class="c1e-card"><div class="c1e-empty">იტვირთება შეკვეთები...</div></div>';
        var qs = '?patient_key=' + encodeURIComponent(m.c1_patient_key) + '&person_id=' + encodeURIComponent(m.person_id) + '&card_key=' + encodeURIComponent(m.c1_card_key);
        api('/api/1c/emr/orders/' + qs, { method: 'GET' }).then(function (data) {
            var sets = data.order_sets || [];
            var orders = data.orders || [];
            var picked = [];

            var setBtns = sets.map(function (s, idx) {
                return '<button type="button" class="c1e-btn xs js-oset" data-i="' + idx + '">+ ' + esc(s.label) + '</button>';
            }).join('');

            var listHtml = orders.length ? orders.map(function (o) {
                var svcs = (o.items || []).map(function (x) { return esc(x.name) + (x.cito ? ' <strong>[CITO]</strong>' : ''); }).join(' · ');
                return '<tr>' +
                    '<td><strong>' + esc(o.number) + '</strong><div class="c1e-muted">' + fmtDate(o.ordered_at) + '</div></td>' +
                    '<td>' + esc(o.order_kind_label) + (o.cito ? ' <span class="c1e-badge warn">CITO</span>' : '') + '</td>' +
                    '<td>' + (o.barcode ? '<code>' + esc(o.barcode) + '</code>' : '—') + '</td>' +
                    '<td>' + svcs + '</td>' +
                    '<td><span class="c1e-badge info">' + esc(o.status_label) + '</span> <span class="c1e-muted">' + esc(o.sync_label) + '</span></td>' +
                    '<td class="text-end">' + (o.print_url ? '<a class="c1e-btn primary xs" href="' + esc(o.print_url) + '" target="_blank" rel="noopener">🖨️ შტრიხკოდი / ბლანკი</a>' : '') + '</td>' +
                    '</tr>';
            }).join('') : '<tr><td colspan="6" class="c1e-empty">ამ პაციენტზე შეკვეთები ჯერ არ არის.</td></tr>';

            host.innerHTML =
                '<div class="c1e-card">' +
                '  <h3 class="c1e-title mb-2">🧪 ახალი კვლევის / TerraLab ლაბორატორიის / კონსულტაციის შეკვეთა</h3>' +
                '  <div class="d-flex flex-wrap gap-2 mb-2"><span class="c1e-muted">სწრაფი პაკეტები:</span>' + setBtns + '</div>' +
                '  <div class="d-flex flex-wrap gap-2 align-items-center mb-2">' +
                '    <select id="his-ord-kind" class="c1e-inp"><option value="lab">ლაბორატორია (TerraLab)</option><option value="imaging">ინსტრუმენტული კვლევა</option><option value="consultation">კონსულტაცია</option><option value="procedure">პროცედურა</option></select>' +
                '    <input type="text" id="his-svc-q" class="c1e-inp" style="flex:1;min-width:240px" placeholder="მოძებნეთ კვლევა ან მომსახურება (CBC, კრეატინინი, დუპლექსი, კოაგულოგრამა)...">' +
                '    <label class="c1e-chk"><input type="checkbox" id="his-ord-cito"> <span>CITO (სასწრაფო)</span></label>' +
                '    <label class="c1e-chk"><input type="checkbox" id="his-ord-terra" checked> <span>TerraLab შტრიხკოდი</span></label>' +
                '  </div>' +
                '  <div id="his-svc-res" class="c1e-ac-results" hidden></div>' +
                '  <div id="his-ord-chips" class="c1e-chips mb-2"></div>' +
                '  <div class="d-flex flex-wrap gap-2 align-items-center">' +
                '    <input type="text" id="his-ord-diag" class="c1e-inp" style="flex:1" placeholder="სავარაუდო დიაგნოზი / კლინიკური ჩვენება (არასავალდებულო)">' +
                '    <button type="button" class="c1e-btn primary sm" id="his-ord-submit">✓ შეკვეთის გაფორმება და შტრიხკოდი</button>' +
                '  </div>' +
                '</div>' +
                '<div class="c1e-table-card"><table class="c1e-table"><thead><tr><th>№ / თარიღი</th><th>ტიპი</th><th>TerraLab კოდი</th><th>კვლევები</th><th>სტატუსი</th><th></th></tr></thead><tbody>' + listHtml + '</tbody></table></div>';

            function drawPicked() {
                $('his-ord-chips').innerHTML = picked.map(function (it, idx) {
                    return '<span class="c1e-chip"><strong>' + esc(it.code || '') + '</strong> ' + esc(it.name) + '<button type="button" data-rm="' + idx + '">×</button></span>';
                }).join('');
                $('his-ord-chips').querySelectorAll('[data-rm]').forEach(function (b) {
                    b.addEventListener('click', function () { picked.splice(Number(b.getAttribute('data-rm')), 1); drawPicked(); });
                });
            }

            host.querySelectorAll('.js-oset').forEach(function (b) {
                b.addEventListener('click', function () {
                    var s = sets[Number(b.getAttribute('data-i'))];
                    $('his-ord-kind').value = s.order_kind;
                    $('his-ord-terra').checked = Boolean(s.send_to_terralab);
                    (s.items || []).forEach(function (it) { picked.push(Object.assign({}, it)); });
                    drawPicked();
                });
            });

            var tmr = null;
            $('his-svc-q').addEventListener('input', function (e) {
                clearTimeout(tmr);
                var q = e.target.value.trim();
                if (!q) { $('his-svc-res').hidden = true; return; }
                tmr = setTimeout(function () {
                    api('/api/1c/emr/services/?q=' + encodeURIComponent(q), { method: 'GET' }).then(function (r) {
                        var items = r.items || [];
                        if (!items.length) { $('his-svc-res').hidden = true; return; }
                        $('his-svc-res').innerHTML = items.map(function (it, idx) {
                            return '<div class="c1e-ac-item" data-i="' + idx + '"><strong>' + esc(it.code) + '</strong> ' + esc(it.name) + '</div>';
                        }).join('');
                        $('his-svc-res').hidden = false;
                        $('his-svc-res').querySelectorAll('.c1e-ac-item').forEach(function (el) {
                            el.addEventListener('click', function () {
                                picked.push(items[Number(el.getAttribute('data-i'))]);
                                $('his-svc-q').value = '';
                                $('his-svc-res').hidden = true;
                                drawPicked();
                            });
                        });
                    });
                }, 220);
            });

            $('his-ord-submit').addEventListener('click', function () {
                if (!picked.length) return;
                api('/api/1c/emr/orders/create/', {
                    method: 'POST',
                    body: JSON.stringify(Object.assign({}, m, {
                        order_kind: $('his-ord-kind').value,
                        cito: $('his-ord-cito').checked,
                        send_to_terralab: $('his-ord-terra').checked,
                        diagnosis_text: $('his-ord-diag').value.trim(),
                        items: picked
                    }))
                }).then(function () { renderOrdersTab(host); });
            });
        }).catch(function (err) { host.innerHTML = '<div class="c1e-err">' + esc(err.message) + '</div>'; });
    }

    /* ---------- 2. Inpatient Medication Sheet (MAR / ЛВН) Tab ---------- */
    function renderMarTab(host) {
        var m = patMeta();
        host.innerHTML = '<div class="c1e-card"><div class="c1e-empty">იტვირთება დანიშნულების ფურცელი...</div></div>';
        var qs = '?patient_key=' + encodeURIComponent(m.c1_patient_key) + '&person_id=' + encodeURIComponent(m.person_id) + '&card_key=' + encodeURIComponent(m.c1_card_key);
        api('/api/1c/emr/mar/' + qs, { method: 'GET' }).then(function (data) {
            var meds = data.medications || [];
            var presets = data.drug_presets || [];
            var presetOpts = '<option value="">+ სწრაფი მედიკამენტი (სისხლძარღვთა)...</option>' + presets.map(function (p, i) {
                return '<option value="' + i + '">' + esc(p.drug_name + ' ' + p.dose + ' (' + p.route + ', ' + p.frequency + ')') + '</option>';
            }).join('');

            var rowsHtml = meds.length ? meds.map(function (it) {
                var lastAdm = (it.administrations || [])[0];
                var admTxt = lastAdm ? ('ბოლო: ' + esc(lastAdm.at) + ' (' + esc(lastAdm.by) + ')') : '—';
                var actBtns = (it.is_local && it.status === 'active')
                    ? '<button type="button" class="c1e-btn primary xs js-mar-adm" data-u="' + esc(it.local_uuid) + '">✓ შესრულდა</button> ' +
                      '<button type="button" class="c1e-btn xs js-mar-stop" data-u="' + esc(it.local_uuid) + '">შეჩერება</button>'
                    : '';
                return '<tr>' +
                    '<td><strong>' + esc(it.drug_name) + '</strong>' + (it.instructions ? '<div class="c1e-muted">' + esc(it.instructions) + '</div>' : '') + '</td>' +
                    '<td>' + esc(it.dose || '—') + '</td>' +
                    '<td>' + esc(it.route || '—') + '</td>' +
                    '<td>' + esc(it.frequency || '—') + '</td>' +
                    '<td>' + esc(it.start_date || '—') + '</td>' +
                    '<td><span class="c1e-badge ' + (it.status === 'active' ? 'ok' : 'warn') + '">' + esc(it.status_label) + '</span><div class="c1e-muted">' + admTxt + '</div></td>' +
                    '<td class="text-end">' + actBtns + '</td></tr>';
            }).join('') : '<tr><td colspan="7" class="c1e-empty">სტაციონარული დანიშნულების ფურცელი ცარიელია.</td></tr>';

            host.innerHTML =
                '<div class="c1e-card">' +
                '  <div class="d-flex flex-wrap justify-content-between align-items-center gap-2 mb-2">' +
                '    <h3 class="c1e-title m-0">💊 სტაციონარული დანიშნულების ფურცელი (MAR / ЛВН)</h3>' +
                '    <div class="d-flex gap-2">' +
                '      <select id="his-mar-preset" class="c1e-inp">' + presetOpts + '</select>' +
                '      <button type="button" class="c1e-btn sm" id="his-mar-niv">↓ გადმოტანა NIV-300 ფურცლიდან</button>' +
                '    </div>' +
                '  </div>' +
                '  <div class="d-flex flex-wrap gap-2 align-items-center">' +
                '    <input type="text" id="his-mar-drug" class="c1e-inp" style="flex:2;min-width:200px" placeholder="მედიკამენტის დასახელება...">' +
                '    <input type="text" id="his-mar-dose" class="c1e-inp" style="width:130px" placeholder="დოზა (მაგ. 5000 სე)">' +
                '    <select id="his-mar-route" class="c1e-inp"><option value="p/o">p/o</option><option value="i/v">i/v</option><option value="s/c">s/c</option><option value="i/m">i/m</option><option value="ინფუზია">ინფუზია</option></select>' +
                '    <input type="text" id="his-mar-freq" class="c1e-inp" style="width:140px" value="1x დღეში" placeholder="ჯერადობა">' +
                '    <input type="text" id="his-mar-inst" class="c1e-inp" style="flex:1;min-width:150px" placeholder="შენიშვნა">' +
                '    <button type="button" class="c1e-btn primary sm" id="his-mar-add">+ დამატება</button>' +
                '  </div>' +
                '</div>' +
                '<div class="c1e-table-card"><table class="c1e-table"><thead><tr><th>მედიკამენტი</th><th>დოზა</th><th>გზა</th><th>გრაფიკი</th><th>დაწყება</th><th>სტატუსი / შესრულება</th><th></th></tr></thead><tbody>' + rowsHtml + '</tbody></table></div>';

            $('his-mar-preset').addEventListener('change', function (e) {
                var p = presets[Number(e.target.value)];
                if (!p) return;
                $('his-mar-drug').value = p.drug_name;
                $('his-mar-dose').value = p.dose;
                $('his-mar-route').value = p.route;
                $('his-mar-freq').value = p.frequency;
                $('his-mar-inst').value = p.instructions || '';
                e.target.value = '';
            });
            $('his-mar-add').addEventListener('click', function () {
                var drug = $('his-mar-drug').value.trim();
                if (!drug) return;
                api('/api/1c/emr/mar/add/', {
                    method: 'POST',
                    body: JSON.stringify(Object.assign({}, m, {
                        drug_name: drug,
                        dose: $('his-mar-dose').value.trim(),
                        route: $('his-mar-route').value,
                        frequency: $('his-mar-freq').value.trim(),
                        instructions: $('his-mar-inst').value.trim()
                    }))
                }).then(function () { renderMarTab(host); });
            });
            $('his-mar-niv').addEventListener('click', function () {
                api('/api/1c/emr/mar/add/', { method: 'POST', body: JSON.stringify(Object.assign({}, m, { import_from_niv: true })) })
                    .then(function () { renderMarTab(host); });
            });
            host.querySelectorAll('.js-mar-adm').forEach(function (b) {
                b.addEventListener('click', function () {
                    api('/api/1c/emr/mar/' + b.getAttribute('data-u') + '/administer/', { method: 'POST', body: '{}' }).then(function () { renderMarTab(host); });
                });
            });
            host.querySelectorAll('.js-mar-stop').forEach(function (b) {
                b.addEventListener('click', function () {
                    api('/api/1c/emr/mar/' + b.getAttribute('data-u') + '/stop/', { method: 'POST', body: '{}' }).then(function () { renderMarTab(host); });
                });
            });
        });
    }

    /* ---------- 3. Ward & Bed Map + Patient Registration / ADT ---------- */
    function synthesizeWardsFromPost(st) {
        var map = {};
        (st.postItems || []).forEach(function (r) {
            var wn = (r.ward_name || '').trim() || 'პალატა (დაუზუსტებელი)';
            if (!map[wn]) {
                map[wn] = { ward_name: wn, department_name: r.department_name || '', occupied: 0, capacity: 4, free: 4, patients: [] };
            }
            map[wn].patients.push({
                patient_key: r.patient_key, card_key: r.card_key || '',
                patient_name: r.patient_name, card_number: r.card_number || '',
                attending_doctor: r.attending_doctor || ''
            });
            map[wn].occupied = map[wn].patients.length;
            map[wn].capacity = Math.max(4, map[wn].occupied);
            map[wn].free = Math.max(0, map[wn].capacity - map[wn].occupied);
        });
        return Object.keys(map).sort(function (a, b) { return a.localeCompare(b, 'ka', { numeric: true }); }).map(function (k) { return map[k]; });
    }

    function renderBedsSec() {
        var host = $('c1e-sec-beds');
        var st = window.C1EmrBridge ? window.C1EmrBridge.getState() : {};
        host.innerHTML = '<div class="c1e-card"><div class="c1e-empty">იტვირთება საწოლფონდის რუკა...</div></div>';
        var qs = st.deptKey ? ('?department_key=' + encodeURIComponent(st.deptKey)) : '';
        api('/api/1c/emr/beds/' + qs, { method: 'GET' }).then(function (d) {
            var wards = (d.wards && d.wards.length) ? d.wards : synthesizeWardsFromPost(st);
            var totalWards = wards.length;
            var totalBeds = wards.reduce(function (a, w) { return a + (w.capacity || 0); }, 0);
            var occBeds = wards.reduce(function (a, w) { return a + (w.occupied || 0); }, 0);
            var freeBeds = Math.max(0, totalBeds - occBeds);
            var occPct = totalBeds ? Math.round((occBeds * 100) / totalBeds) : 0;

            var wardsHtml = wards.map(function (w) {
                var occs = (w.patients || []).map(function (p) {
                    return '<div class="c1e-occ-item js-bed-pat" data-pk="' + esc(p.patient_key) + '" data-ck="' + esc(p.card_key) + '">' +
                        '<strong>' + esc(p.patient_name) + '</strong> ' + (p.card_number ? '<span class="c1e-muted">№' + esc(p.card_number) + '</span>' : '') +
                        (p.attending_doctor ? '<div class="c1e-muted">ექიმი: ' + esc(p.attending_doctor) + '</div>' : '') + '</div>';
                }).join('');
                return '<div class="c1e-ward-card">' +
                    '<div class="c1e-ward-head"><strong>' + esc(w.ward_name) + '</strong><span class="c1e-badge ' + (w.free > 0 ? 'ok' : 'warn') + '">' + w.occupied + ' / ' + w.capacity + ' დაკავებული</span></div>' +
                    (w.department_name ? '<div class="c1e-muted mb-2">' + esc(w.department_name) + '</div>' : '') +
                    (occs || '<div class="c1e-muted">პალატა თავისუფალია</div>') +
                    '</div>';
            }).join('');

            var movHtml = (d.recent_movements || []).map(function (m) {
                return '<tr><td>' + esc(m.event_at) + '</td><td><span class="c1e-badge info">' + esc(m.movement_label) + '</span></td><td><strong>' + esc(m.patient_name) + '</strong></td><td>' + esc(m.department_name || '—') + ' / ' + esc(m.ward_name || '—') + '</td><td>' + esc(m.attending_doctor_name || '—') + '</td></tr>';
            }).join('');

            host.innerHTML =
                '<h2 class="c1e-form-title">რეგისტრატურა — საწოლფონდი და მიმღები განყოფილება (ADT)</h2>' +
                '<div class="c1e-form-frame">' +
                '  <div class="c1e-cmdbar mb-2">' +
                '    <div class="c1e-cmd-group">' +
                '      <button type="button" class="c1e-cmd-btn" id="his-beds-refresh">🔄 განახლება</button>' +
                '      <span class="c1e-cmd-sep"></span>' +
                '      <button type="button" class="c1e-cmd-btn is-default is-green-add" id="his-beds-reg"><span class="c1e-plus-ico">+</span> ახალი პაციენტის რეგისტრაცია / ჰოსპიტალიზაცია</button>' +
                '    </div>' +
                '  </div>' +
                '  <div class="c1e-kpi-row">' +
                '    <div class="c1e-kpi-box"><div class="c1e-muted">სულ პალატა</div><div class="c1e-kpi-val">' + totalWards + '</div></div>' +
                '    <div class="c1e-kpi-box"><div class="c1e-muted">სულ საწოლი</div><div class="c1e-kpi-val">' + totalBeds + '</div></div>' +
                '    <div class="c1e-kpi-box"><div class="c1e-muted">დაკავებული</div><div class="c1e-kpi-val">' + occBeds + '</div></div>' +
                '    <div class="c1e-kpi-box"><div class="c1e-muted">თავისუფალი / დატვირთვა</div><div class="c1e-kpi-val">' + freeBeds + ' (' + occPct + '%)</div></div>' +
                '  </div>' +
                '  <div class="c1e-ward-grid">' + (wardsHtml || '<div class="c1e-card">პალატების მონაცემები ცარიელია.</div>') + '</div>' +
                (movHtml ? '<div class="c1e-card"><h3 class="c1e-title mb-2">ბოლო სტაციონარული მოძრაობები (ADT ჟურნალი)</h3><table class="c1e-table"><thead><tr><th>დრო</th><th>მოძრაობა</th><th>პაციენტი</th><th>განყოფილება / პალატა</th><th>ექიმი</th></tr></thead><tbody>' + movHtml + '</tbody></table></div>' : '') +
                '</div>';

            $('his-beds-refresh').addEventListener('click', renderBedsSec);
            $('his-beds-reg').addEventListener('click', openRegistrationModal);
            host.querySelectorAll('.js-bed-pat').forEach(function (el) {
                el.addEventListener('click', function () {
                    var pk = el.getAttribute('data-pk');
                    if (pk && window.C1EmrBridge) window.C1EmrBridge.openPatient(pk, el.getAttribute('data-ck') || '', 'docs');
                });
            });
        });
    }

    function openRegistrationModal() {
        $('c1e-modal-title').textContent = 'პაციენტის რეგისტრაცია და ჰოსპიტალიზაცია (მიმღები)';
        $('c1e-modal-sub').textContent = 'ინახება საიტის HIS ბაზაში და ემატება 1C სინქრონიზაციის რიგში';
        $('c1e-modal-body').innerHTML =
            '<div class="c1e-ed-grid">' +
            '  <div class="c1e-ed-field"><label>პირადი ნომერი (11 ციფრი)</label><input id="reg-pid" maxlength="11"></div>' +
            '  <div class="c1e-ed-field"><label>გვარი, სახელი *</label><input id="reg-name" placeholder="მაგ. ბერიძე გიორგი"></div>' +
            '  <div class="c1e-ed-field"><label>დაბადების თარიღი</label><input type="date" id="reg-dob"></div>' +
            '  <div class="c1e-ed-field"><label>სქესი</label><select id="reg-sex"><option value="მამრ.">მამრობითი</option><option value="მდედრ.">მდედრობითი</option></select></div>' +
            '  <div class="c1e-ed-field"><label>ტელეფონი</label><input id="reg-phone"></div>' +
            '  <div class="c1e-ed-field"><label>მისამართი</label><input id="reg-addr"></div>' +
            '</div>' +
            '<hr><h4 style="font-size:14px;color:#0F766E">სტაციონარში მოთავსება (არასავალდებულო)</h4>' +
            '<label class="c1e-chk mb-2"><input type="checkbox" id="reg-admit" checked> <span>ამავდროულად გაფორმდეს სტაციონარული მიღება (ჰოსპიტალიზაცია)</span></label>' +
            '<div class="c1e-ed-grid">' +
            '  <div class="c1e-ed-field"><label>განყოფილება</label><input id="reg-dept" value="სისხლძარღვთა ქირურგია"></div>' +
            '  <div class="c1e-ed-field"><label>პალატა</label><input id="reg-ward" placeholder="მაგ. პალატა 04"></div>' +
            '  <div class="c1e-ed-field"><label>მკურნალი ექიმი</label><input id="reg-doc"></div>' +
            '  <div class="c1e-ed-field"><label>მიღების დიაგნოზი</label><input id="reg-diag"></div>' +
            '</div>' +
            '<div class="text-end mt-2"><button type="button" class="c1e-btn primary" id="reg-save-btn">✓ რეგისტრაცია და ისტორიის გახსნა</button></div>';
        $('c1e-doc-modal').hidden = false;

        $('reg-save-btn').addEventListener('click', function () {
            var pname = $('reg-name').value.trim();
            if (!pname) return;
            api('/api/1c/emr/registry/save/', {
                method: 'POST',
                body: JSON.stringify({
                    person_id: $('reg-pid').value.trim(),
                    patient_name: pname,
                    birth_date: $('reg-dob').value,
                    gender: $('reg-sex').value,
                    phone: $('reg-phone').value.trim(),
                    address: $('reg-addr').value.trim()
                })
            }).then(function (res) {
                var pPromise = $('reg-admit').checked ? api('/api/1c/emr/adt/record/', {
                    method: 'POST',
                    body: JSON.stringify({
                        movement_type: 'admission',
                        person_id: res.person_id,
                        patient_name: res.patient_name,
                        card_number: res.card_number,
                        department_name: $('reg-dept').value.trim(),
                        ward_name: $('reg-ward').value.trim(),
                        attending_doctor_name: $('reg-doc').value.trim(),
                        diagnosis_text: $('reg-diag').value.trim()
                    })
                }) : Promise.resolve();
                return pPromise.then(function () {
                    $('c1e-doc-modal').hidden = true;
                    if (window.C1EmrBridge) window.C1EmrBridge.openPatient(res.patient_key, '', 'docs');
                });
            });
        });
    }

    function openAdtModal() {
        var m = patMeta();
        $('c1e-modal-title').textContent = 'პაციენტის მოძრაობა (ADT): ' + (m.patient_name || '');
        $('c1e-modal-sub').textContent = 'პალატაში/განყოფილებაში გადაყვანა, მკურნალი ექიმის შეცვლა ან სტაციონარიდან გაწერა';
        $('c1e-modal-body').innerHTML =
            '<div class="c1e-ed-grid">' +
            '  <div class="c1e-ed-field"><label>მოქმედება</label><select id="adt-type"><option value="transfer">პალატაში / განყოფილებაში გადაყვანა</option><option value="doctor_change">მკურნალი ექიმის შეცვლა</option><option value="discharge">სტაციონარიდან გაწერა</option><option value="admission">ახალი მიღება</option></select></div>' +
            '  <div class="c1e-ed-field"><label>განყოფილება</label><input id="adt-dept" value="' + esc(m.department_name || 'სისხლძარღვთა ქირურგია') + '"></div>' +
            '  <div class="c1e-ed-field"><label>პალატა / საწოლი</label><input id="adt-ward" placeholder="მაგ. პალატა 06"></div>' +
            '  <div class="c1e-ed-field"><label>მკურნალი ექიმი</label><input id="adt-doc"></div>' +
            '  <div class="c1e-ed-field"><label>გამოსავალი (გაწერისას)</label><select id="adt-out"><option value="">—</option><option value="გაუმჯობესებით">გაუმჯობესებით</option><option value="უცვლელად">უცვლელად</option><option value="გადაყვანილია">გადაყვანილია სხვა კლინიკაში</option></select></div>' +
            '  <div class="c1e-ed-field"><label>დიაგნოზი / შენიშვნა</label><input id="adt-note"></div>' +
            '</div>' +
            '<div class="text-end"><button type="button" class="c1e-btn primary" id="adt-submit">✓ დაფიქსირება</button></div>';
        $('c1e-doc-modal').hidden = false;

        $('adt-submit').addEventListener('click', function () {
            api('/api/1c/emr/adt/record/', {
                method: 'POST',
                body: JSON.stringify(Object.assign({}, m, {
                    movement_type: $('adt-type').value,
                    department_name: $('adt-dept').value.trim(),
                    ward_name: $('adt-ward').value.trim(),
                    attending_doctor_name: $('adt-doc').value.trim(),
                    discharge_outcome: $('adt-out').value,
                    diagnosis_text: $('adt-note').value.trim()
                }))
            }).then(function () {
                $('c1e-doc-modal').hidden = true;
                if (window.C1EmrBridge) window.C1EmrBridge.refreshAfterSave('');
            });
        });
    }

    /* ---------- 4. Operations Journal, Outpatient Queue & EHR/Sync Hub ---------- */
    function renderOperationsSec(q) {
        var host = $('c1e-sec-operations');
        host.innerHTML = '<div class="c1e-card"><div class="c1e-empty">იტვირთება ოპერაციების ჟურნალი...</div></div>';
        api('/api/1c/emr/operations/?q=' + encodeURIComponent(q || ''), { method: 'GET' }).then(function (d) {
            var rows = (d.items || []).map(function (it) {
                return '<tr><td>' + fmtDate(it.date) + '</td><td><span class="c1e-badge info">' + esc(it.source) + '</span></td>' +
                    '<td><strong>' + esc(it.patient_name) + '</strong></td><td>' + esc(it.operation_name) + '</td>' +
                    '<td>' + esc((it.ncsp_codes || []).join(', ') || '—') + '</td><td>' + esc(it.surgeon || '—') + '</td>' +
                    '<td class="text-end">' + (it.print_url ? '<a class="c1e-btn xs primary" href="' + esc(it.print_url) + '" target="_blank">🖨️ ოქმი</a>' : '') + '</td></tr>';
            }).join('');
            host.innerHTML =
                '<div class="c1e-card d-flex flex-wrap justify-content-between align-items-center gap-2">' +
                '  <h2 class="c1e-title m-0">🔪 ქირურგიული და ენდოვასკულური ოპერაციების ჟურნალი (' + (d.total || 0) + ')</h2>' +
                '  <div class="d-flex gap-2"><input id="his-op-q" class="c1e-inp" value="' + esc(q || '') + '" placeholder="ფილტრი: პაციენტი, NCSP, ქირურგი..."><button type="button" class="c1e-btn sm primary" id="his-op-btn">ძებნა</button></div>' +
                '</div>' +
                '<div class="c1e-table-card"><table class="c1e-table"><thead><tr><th>თარიღი</th><th>წყარო</th><th>პაციენტი</th><th>ოპერაცია / ჩარევა</th><th>NCSP</th><th>ოპერატორი</th><th></th></tr></thead><tbody>' +
                (rows || '<tr><td colspan="7" class="c1e-empty">ჩანაწერები ვერ მოიძებნა.</td></tr>') + '</tbody></table></div>';
            $('his-op-btn').addEventListener('click', function () { renderOperationsSec($('his-op-q').value); });
        });
    }

    function renderOutpatientSec(dt) {
        var host = $('c1e-sec-outpatient');
        host.innerHTML = '<div class="c1e-card"><div class="c1e-empty">იტვირთება ამბულატორიული ცხრილი...</div></div>';
        api('/api/1c/emr/outpatient/' + (dt ? ('?date=' + encodeURIComponent(dt)) : ''), { method: 'GET' }).then(function (d) {
            var rows = (d.items || []).map(function (v) {
                var btns = v.is_local ? (
                    '<button type="button" class="c1e-btn xs js-opv-st" data-u="' + esc(v.uuid) + '" data-s="arrived">მოვიდა</button> ' +
                    '<button type="button" class="c1e-btn xs primary js-opv-st" data-u="' + esc(v.uuid) + '" data-s="completed">დასრულდა</button>'
                ) : '';
                return '<tr><td><strong>' + esc(v.time || '—') + '</strong></td><td><strong>' + esc(v.patient_name) + '</strong><div class="c1e-muted">' + esc(v.person_id || v.phone || '') + '</div></td>' +
                    '<td>' + esc(v.visit_kind) + '</td><td>' + esc(v.doctor_name || '—') + '</td><td><span class="c1e-badge info">' + esc(v.status_label) + '</span></td><td class="text-end">' + btns + '</td></tr>';
            }).join('');

            host.innerHTML =
                '<div class="c1e-card">' +
                '  <div class="d-flex flex-wrap justify-content-between align-items-center gap-2 mb-2">' +
                '    <h2 class="c1e-title m-0">📅 ამბულატორიული ჩაწერები და მიღება</h2>' +
                '    <input type="date" id="his-opv-date" class="c1e-inp" value="' + esc(d.date) + '">' +
                '  </div>' +
                '  <div class="d-flex flex-wrap gap-2 align-items-center">' +
                '    <input type="datetime-local" id="his-opv-at" class="c1e-inp" value="' + esc(d.date) + 'T11:00">' +
                '    <input type="text" id="his-opv-name" class="c1e-inp" placeholder="პაციენტის გვარი, სახელი *">' +
                '    <input type="text" id="his-opv-pid" class="c1e-inp" style="width:135px" placeholder="პირადი №">' +
                '    <select id="his-opv-kind" class="c1e-inp"><option>ანგიოქირურგის კონსულტაცია</option><option>დუპლექს-სკანირება (დოპლერი)</option><option>კარდიოლოგის კონსულტაცია</option><option>პოსტოპერაციული საკონტროლო ვიზიტი</option></select>' +
                '    <button type="button" class="c1e-btn primary sm" id="his-opv-add">+ ჩაწერა</button>' +
                '  </div>' +
                '</div>' +
                '<div class="c1e-table-card"><table class="c1e-table"><thead><tr><th>დრო</th><th>პაციენტი</th><th>ვიზიტის სახე</th><th>ექიმი</th><th>სტატუსი</th><th></th></tr></thead><tbody>' +
                (rows || '<tr><td colspan="6" class="c1e-empty">არჩეულ თარიღზე ჩაწერები არ არის.</td></tr>') + '</tbody></table></div>';

            $('his-opv-date').addEventListener('change', function (e) { renderOutpatientSec(e.target.value); });
            $('his-opv-add').addEventListener('click', function () {
                var nm = $('his-opv-name').value.trim();
                if (!nm) return;
                api('/api/1c/emr/outpatient/save/', {
                    method: 'POST',
                    body: JSON.stringify({
                        scheduled_at: $('his-opv-at').value,
                        patient_name: nm,
                        person_id: $('his-opv-pid').value.trim(),
                        visit_kind: $('his-opv-kind').value
                    })
                }).then(function () { renderOutpatientSec(d.date); });
            });
            host.querySelectorAll('.js-opv-st').forEach(function (b) {
                b.addEventListener('click', function () {
                    api('/api/1c/emr/outpatient/save/', {
                        method: 'POST',
                        body: JSON.stringify({ uuid: b.getAttribute('data-u'), status: b.getAttribute('data-s') })
                    }).then(function () { renderOutpatientSec(d.date); });
                });
            });
        });
    }

    var autoRefreshTimer = null;
    function applyAutoRefreshTimer() {
        if (autoRefreshTimer) { clearInterval(autoRefreshTimer); autoRefreshTimer = null; }
        var secVal = Number(localStorage.getItem('c1e_autorefresh_sec') || '0');
        if (secVal >= 15) {
            autoRefreshTimer = setInterval(function () {
                var st = window.C1EmrBridge ? window.C1EmrBridge.getState() : null;
                if (st && st.auth && st.sec === 'post' && document.visibilityState !== 'hidden') {
                    window.C1EmrBridge.loadPost();
                }
            }, secVal * 1000);
        }
    }
    applyAutoRefreshTimer();

    function openPersonalSettingsModal() {
        var curPrev = localStorage.getItem('c1e_preview') !== '0';
        var curFs = localStorage.getItem('c1e_fs') === '1';
        var curRef = localStorage.getItem('c1e_autorefresh_sec') || '0';
        $('c1e-modal-title').textContent = 'პარამეტრები';
        $('c1e-modal-sub').textContent = '1C:საწარმო — მომხმარებლის პერსონალური სამუშაო პარამეტრები';
        $('c1e-modal-body').innerHTML =
            '<div class="c1e-card">' +
            '  <div class="fw-bold mb-2" style="color:#8C6D1F">გარე ხედი და სამუშაო მაგიდა:</div>' +
            '  <label class="c1e-chk mb-2 d-flex"><input type="radio" name="p_viewmode" checked> <span>ფორმები ჩანართებში (ქვედა ღია ფანჯრების ზოლი — MDI)</span></label>' +
            '  <label class="c1e-chk mb-2 d-flex"><input type="checkbox" id="pset-preview"' + (curPrev ? ' checked' : '') + '> <span>დოკუმენტის წინასწარი ხედის (Preview) ჩვენება ისტორიის მარჯვენა პანელში</span></label>' +
            '  <label class="c1e-chk mb-3 d-flex"><input type="checkbox" id="pset-fs"' + (curFs ? ' checked' : '') + '> <span>სამუშაო პროგრამის სრულ ეკრანზე გაშლა ნაგულისხმევად</span></label>' +
            '  <div class="c1e-ed-field" style="max-width:340px">' +
            '    <label>სტაციონარული პოსტის ავტომატური განახლება:</label>' +
            '    <select id="pset-ref">' +
            '      <option value="0"' + (curRef === '0' ? ' selected' : '') + '>არ არის ნებადართული (მხოლოდ ხელით / F5)</option>' +
            '      <option value="30"' + (curRef === '30' ? ' selected' : '') + '>ყოველ 30 წამში</option>' +
            '      <option value="60"' + (curRef === '60' ? ' selected' : '') + '>ყოველ 60 წამში (1 წთ)</option>' +
            '      <option value="180"' + (curRef === '180' ? ' selected' : '') + '>ყოველ 3 წუთში</option>' +
            '    </select>' +
            '  </div>' +
            '</div>' +
            '<div class="d-flex justify-content-end gap-2 mt-2">' +
            '  <button type="button" class="c1e-btn primary" id="pset-ok" style="min-width:90px">OK</button>' +
            '  <button type="button" class="c1e-btn" id="pset-cancel">გაუქმება</button>' +
            '</div>';
        $('c1e-doc-modal').hidden = false;
        $('pset-cancel').addEventListener('click', function () { $('c1e-doc-modal').hidden = true; });
        $('pset-ok').addEventListener('click', function () {
            var pv = $('pset-preview').checked;
            var fs = $('pset-fs').checked;
            var rf = $('pset-ref').value;
            try {
                localStorage.setItem('c1e_preview', pv ? '1' : '0');
                localStorage.setItem('c1e_fs', fs ? '1' : '0');
                localStorage.setItem('c1e_autorefresh_sec', rf);
            } catch (e) {}
            var st = window.C1EmrBridge ? window.C1EmrBridge.getState() : null;
            if (st) st.showPreview = pv;
            document.body.classList.toggle('c1e-fullscreen', fs);
            applyAutoRefreshTimer();
            $('c1e-doc-modal').hidden = true;
        });
    }

    function openDoctorWorkloadModal() {
        var st = window.C1EmrBridge ? window.C1EmrBridge.getState() : {};
        var counts = {};
        (st.postItems || []).forEach(function (r) {
            var doc = (r.attending_doctor || '').trim() || 'ექიმი არ არის მითითებული';
            counts[doc] = (counts[doc] || 0) + 1;
        });
        var sorted = Object.keys(counts).sort(function (a, b) { return counts[b] - counts[a]; });
        var trs = sorted.map(function (doc) {
            return '<tr><td><strong>' + esc(doc) + '</strong></td><td class="text-end"><strong>' + counts[doc] + '</strong> პაციენტი</td></tr>';
        }).join('');
        $('c1e-modal-title').textContent = 'თანამშრომლების დასაქმების ნახვა';
        $('c1e-modal-sub').textContent = 'მიმდინარე განყოფილების პოსტზე განაწილებული პაციენტები მკურნალი ექიმების მიხედვით';
        $('c1e-modal-body').innerHTML =
            '<table class="c1e-table"><thead><tr><th>მკურნალი ექიმი</th><th class="text-end">პაციენტების რაოდენობა</th></tr></thead><tbody>' +
            (trs || '<tr><td colspan="2" class="c1e-empty">პოსტის სია ცარიელია.</td></tr>') + '</tbody></table>';
        $('c1e-doc-modal').hidden = false;
    }

    function openWorkplacePickerModal() {
        var deptSel = $('c1e-dept-sel');
        var optsHtml = deptSel ? deptSel.innerHTML : '<option value="">ყველა განყოფილება</option>';
        var cur = localStorage.getItem('c1e_dept') || '';
        $('c1e-modal-title').textContent = 'მიმდინარე სეანსის სამუშაო ადგილის არჩევა';
        $('c1e-modal-sub').textContent = 'არჩეული განყოფილება ავტომატურად ჩაირთვება პოსტსა და საწოლფონდში';
        $('c1e-modal-body').innerHTML =
            '<div class="c1e-ed-field"><label>განყოფილება / სამუშაო პოსტი:</label><select id="wp-dept-sel">' + optsHtml + '</select></div>' +
            '<div class="text-end mt-2"><button type="button" class="c1e-btn primary" id="wp-save">OK — არჩევა</button></div>';
        $('c1e-doc-modal').hidden = false;
        $('wp-dept-sel').value = cur;
        $('wp-save').addEventListener('click', function () {
            var val = $('wp-dept-sel').value;
            try { localStorage.setItem('c1e_dept', val); } catch (e) {}
            if (deptSel) { deptSel.value = val; }
            var st = window.C1EmrBridge ? window.C1EmrBridge.getState() : null;
            if (st) st.deptKey = val;
            $('c1e-doc-modal').hidden = true;
            if (window.C1EmrBridge) window.C1EmrBridge.loadPost();
        });
    }

    function renderEhrHubSec() {
        var host = $('c1e-sec-ehrhub');
        host.innerHTML = '<div class="c1e-card"><div class="c1e-empty">იტვირთება ორგანაიზერი და 1C სინქრონიზაციის პანელი...</div></div>';
        api('/api/1c/emr/ehr-hub/', { method: 'GET' }).then(function (d) {
            var c = d.counts || {};
            var w = d.write_config || {};
            var auditRows = (d.ehr_audit || []).map(function (a) {
                var st = a.ready_for_moh
                    ? '<span class="c1e-badge ok">მზადაა EHR-ისთვის</span>'
                    : '<span class="c1e-badge warn">' + esc((a.issues || []).join('; ') || a.status_label) + '</span>';
                return '<tr><td><strong>' + esc(a.doc_type_label) + '</strong></td><td>' + esc(a.patient_name) + ' (' + esc(a.person_id || '—') + ')</td><td>' + st + '</td><td class="text-end"><a class="c1e-btn xs" href="' + esc(a.print_url) + '" target="_blank">Печать ШМД</a></td></tr>';
            }).join('');

            var qRows = (d.queue_items || []).map(function (q) {
                return '<tr><td>' + esc(q.kind) + '</td><td><strong>' + esc(q.title) + '</strong></td><td>' + esc(q.date) + '</td><td><span class="c1e-badge info">' + esc(q.sync_status) + '</span></td></tr>';
            }).join('');

            host.innerHTML =
                '<div class="c1e-org-boxes">' +
                '  <div class="c1e-org-box"><div class="c1e-org-box-head">Сервис (სერვისი)</div><div class="c1e-org-box-body">' +
                '    <button type="button" class="c1e-btn sm" id="org-workplace-btn">მიმდინარე სეანსის სამუშაო ადგილის არჩევა</button>' +
                '  </div></div>' +
                '  <div class="c1e-org-box"><div class="c1e-org-box-head">მოქმედებები</div><div class="c1e-org-box-body">' +
                '    <button type="button" class="c1e-btn sm" id="org-workload-btn">თანამშრომლების დასაქმების ნახვა</button>' +
                '  </div></div>' +
                '  <div class="c1e-org-box"><div class="c1e-org-box-head">პარამეტრები</div><div class="c1e-org-box-body">' +
                '    <button type="button" class="c1e-btn primary sm" id="org-settings-btn">პერსონალური პარამეტრები...</button>' +
                '  </div></div>' +
                '</div>' +
                '<div class="d-flex flex-wrap justify-content-between align-items-center gap-2 mb-2">' +
                '  <h2 class="c1e-form-title m-0">განყოფილება „ორგანაიზერი“ — MoH EHR (066/უ · IV-100/ა) და 1C სინქრონიზაცია</h2>' +
                '  <button type="button" class="c1e-btn primary sm" id="his-batch-sync">↻ რიგის სინქრონიზაცია (' + (c.total_pending || 0) + ')</button>' +
                '</div>' +
                '<div class="c1e-ro-banner mb-2">' +
                (w.enabled ? ('<strong>1C ჩაწერა ჩართულია (' + esc(w.mode) + ')</strong> — დადასტურებული ობიექტები იგზავნება 1C სერვერზე.')
                           : '<strong>უსაფრთხო Local-First რეჟიმი (C1_WRITE_ENABLED=0)</strong> — ყველა ჩანაწერი მყარად ინახება ramaz.ge-ის ბაზაში და ელოდება სატესტო 1C სერვისის ჩართვას.') +
                '</div>' +
                '<div class="c1e-kpi-row">' +
                '  <div class="c1e-kpi-box"><div class="c1e-muted">დოკუმენტები რიგში</div><div class="c1e-kpi-val">' + (c.documents || 0) + '</div></div>' +
                '  <div class="c1e-kpi-box"><div class="c1e-muted">TerraLab / შეკვეთები</div><div class="c1e-kpi-val">' + (c.orders || 0) + '</div></div>' +
                '  <div class="c1e-kpi-box"><div class="c1e-muted">ADT მოძრაობები</div><div class="c1e-kpi-val">' + (c.adt_movements || 0) + '</div></div>' +
                '  <div class="c1e-kpi-box"><div class="c1e-muted">ახალი პაციენტები</div><div class="c1e-kpi-val">' + (c.patients || 0) + '</div></div>' +
                '</div>' +
                '<div class="c1e-card"><h3 class="c1e-title mb-2">ფორმა 066/უ და IV-100/ა სისრულის კონტროლი (MoH EHR)</h3>' +
                '<table class="c1e-table"><thead><tr><th>ფორმა</th><th>პაციენტი</th><th>EHR სისრულის შემოწმება</th><th></th></tr></thead><tbody>' +
                (auditRows || '<tr><td colspan="4" class="c1e-empty">შესამოწმებელი ფორმა 100 / 066/უ ჯერ არ არის შექმნილი.</td></tr>') + '</tbody></table></div>' +
                '<div class="c1e-card"><h3 class="c1e-title mb-2">1C სინქრონიზაციის Outbox რიგი</h3>' +
                '<table class="c1e-table"><thead><tr><th>ტიპი</th><th>დასახელება</th><th>თარიღი</th><th>სტატუსი</th></tr></thead><tbody>' +
                (qRows || '<tr><td colspan="4" class="c1e-empty">რიგი ცარიელია.</td></tr>') + '</tbody></table></div>';

            $('org-workplace-btn').addEventListener('click', openWorkplacePickerModal);
            $('org-workload-btn').addEventListener('click', openDoctorWorkloadModal);
            $('org-settings-btn').addEventListener('click', openPersonalSettingsModal);
            $('his-batch-sync').addEventListener('click', function () {
                api('/api/1c/emr/ehr-hub/sync-batch/', { method: 'POST', body: '{}' }).then(renderEhrHubSec);
            });
        });
    }

    if ($('c1e-reg-pat-btn')) $('c1e-reg-pat-btn').addEventListener('click', openRegistrationModal);

    /* ---------- 5. Vitals Flowsheet, Post Quick Actions, Execution Control & Statistics ---------- */
    function renderVitalsTab(host) {
        var m = patMeta();
        var qs = '?patient_key=' + encodeURIComponent(m.c1_patient_key) + '&person_id=' + encodeURIComponent(m.person_id) + '&card_key=' + encodeURIComponent(m.c1_card_key);
        api('/api/1c/emr/vitals/' + qs, { method: 'GET' }).then(function (d) {
            var rows = (d.items || []).map(function (v) {
                return '<tr class="' + (v.fever ? 'c1e-abn' : '') + '">' +
                    '<td>' + esc(v.measured_at) + ' <span class="c1e-muted">(' + esc(v.source) + ')</span></td>' +
                    '<td><strong>' + esc(v.bp || '—') + '</strong></td>' +
                    '<td>' + (v.hr != null ? esc(v.hr) : '—') + '</td>' +
                    '<td>' + (v.spo2 != null ? esc(v.spo2) + '%' : '—') + '</td>' +
                    '<td>' + (v.temp_c != null ? esc(v.temp_c) + ' °C' : '—') + '</td>' +
                    '<td>' + (v.glucose_mmol != null ? esc(v.glucose_mmol) : '—') + '</td>' +
                    '<td>' + (v.diuresis_ml != null ? esc(v.diuresis_ml) + ' მლ' : '—') + '</td>' +
                    '<td>' + esc(v.note || '—') + '</td></tr>';
            }).join('');
            host.innerHTML =
                '<div class="c1e-card">' +
                '  <h3 class="c1e-title mb-2">🌡️ ფიზიკალური მონაცემები (A/P, PS, SpO₂, t°C, გლუკოზა, დიურეზი)</h3>' +
                '  <div class="d-flex flex-wrap gap-2 align-items-center">' +
                '    <input id="vit-sys" class="c1e-inp" style="width:95px" placeholder="Sys (120)">' +
                '    <input id="vit-dia" class="c1e-inp" style="width:95px" placeholder="Dia (80)">' +
                '    <input id="vit-hr" class="c1e-inp" style="width:90px" placeholder="PS (72)">' +
                '    <input id="vit-spo2" class="c1e-inp" style="width:95px" placeholder="SpO₂ (98)">' +
                '    <input id="vit-temp" class="c1e-inp" style="width:95px" placeholder="t°C (36.6)">' +
                '    <input id="vit-gluc" class="c1e-inp" style="width:110px" placeholder="გლუკოზა">' +
                '    <input id="vit-diur" class="c1e-inp" style="width:115px" placeholder="დიურეზი (მლ)">' +
                '    <input id="vit-note" class="c1e-inp" style="flex:1;min-width:140px" placeholder="შენიშვნა">' +
                '    <button type="button" class="c1e-btn primary sm" id="vit-add-btn">+ ჩაწერა</button>' +
                '  </div>' +
                '</div>' +
                '<div class="c1e-table-card"><table class="c1e-table"><thead><tr><th>დრო</th><th>A/P (mmHg)</th><th>PS</th><th>SpO₂</th><th>t°C</th><th>გლუკოზა</th><th>დიურეზი</th><th>შენიშვნა</th></tr></thead><tbody>' +
                (rows || '<tr><td colspan="8" class="c1e-empty">ფიზიკალური მონაცემები ჯერ არ არის შეყვანილი.</td></tr>') + '</tbody></table></div>';
            $('vit-add-btn').addEventListener('click', function () {
                api('/api/1c/emr/vitals/add/', {
                    method: 'POST',
                    body: JSON.stringify(Object.assign({}, m, {
                        bp_sys: $('vit-sys').value, bp_dia: $('vit-dia').value, hr: $('vit-hr').value,
                        spo2: $('vit-spo2').value, temp_c: $('vit-temp').value, glucose_mmol: $('vit-gluc').value,
                        diuresis_ml: $('vit-diur').value, note: $('vit-note').value
                    }))
                }).then(function () { renderVitalsTab(host); });
            });
        });
    }

    function editPostComment(row) {
        var ref = row.post_ref || row.card_key || row.patient_key || row.card_number || '';
        if (!ref) return;
        $('c1e-modal-title').textContent = 'პოსტის კომენტარი: ' + (row.patient_name || '');
        $('c1e-modal-sub').textContent = 'ბარათი № ' + (row.card_number || '—');
        $('c1e-modal-body').innerHTML =
            '<div class="c1e-ed-field"><label>კომენტარი პოსტის ცხრილში</label><input id="pcmt-inp" value="' + esc(row.post_comment || '') + '" maxlength="255" placeholder="მაგ. ხვალ დილით კტ-ანგიოგრაფია უზმოდ..."></div>' +
            '<div class="text-end"><button type="button" class="c1e-btn primary" id="pcmt-save">✓ შენახვა</button></div>';
        $('c1e-doc-modal').hidden = false;
        $('pcmt-inp').focus();
        $('pcmt-inp').addEventListener('keydown', function (e) { if (e.key === 'Enter') { e.preventDefault(); $('pcmt-save').click(); } });
        $('pcmt-save').addEventListener('click', function () {
            api('/api/1c/emr/post-comment/', {
                method: 'POST',
                body: JSON.stringify({ patient_ref: ref, patient_name: row.patient_name || '', comment: $('pcmt-inp').value })
            }).then(function () {
                $('c1e-doc-modal').hidden = true;
                if (window.C1EmrBridge) window.C1EmrBridge.loadPost();
            });
        });
    }

    function openPostAction(row, mode) {
        $('c1e-modal-title').textContent = 'პოსტის მოქმედება: ' + (row.patient_name || '');
        $('c1e-modal-sub').textContent = 'ბარათი № ' + (row.card_number || '—');
        $('c1e-modal-body').innerHTML =
            '<div class="c1e-ed-grid">' +
            '  <div class="c1e-ed-field"><label>მოქმედება</label><select id="padt-type">' +
            '    <option value="transfer"' + (mode === 'transfer' ? ' selected' : '') + '>პალატის / განყოფილების ცვლილება</option>' +
            '    <option value="doctor_change"' + (mode === 'doctor_change' ? ' selected' : '') + '>მკურნალი ექიმის შეცვლა</option>' +
            '    <option value="discharge"' + (mode === 'discharge' ? ' selected' : '') + '>სტაციონარიდან გაწერა</option>' +
            '  </select></div>' +
            '  <div class="c1e-ed-field"><label>განყოფილება</label><input id="padt-dept" value="' + esc(row.department_name || '') + '"></div>' +
            '  <div class="c1e-ed-field"><label>პალატა</label><input id="padt-ward" value="' + esc(row.ward_name || '') + '"></div>' +
            '  <div class="c1e-ed-field"><label>მკურნალი ექიმი</label><input id="padt-doc" value="' + esc(row.attending_doctor || '') + '"></div>' +
            '  <div class="c1e-ed-field"><label>გამოსავალი (გაწერისას)</label><select id="padt-out"><option value="გაუმჯობესებით">გაუმჯობესებით</option><option value="უცვლელად">უცვლელად</option><option value="გადაყვანილია">გადაყვანილია</option></select></div>' +
            '</div><div class="text-end"><button type="button" class="c1e-btn primary" id="padt-save">✓ შესრულება</button></div>';
        $('c1e-doc-modal').hidden = false;
        $('padt-save').addEventListener('click', function () {
            api('/api/1c/emr/adt/record/', {
                method: 'POST',
                body: JSON.stringify({
                    movement_type: $('padt-type').value,
                    c1_patient_key: row.patient_key || '',
                    c1_card_key: row.card_key || '',
                    person_id: row.person_id || '',
                    patient_name: row.patient_name || '',
                    card_number: row.card_number || '',
                    department_name: $('padt-dept').value.trim(),
                    ward_name: $('padt-ward').value.trim(),
                    attending_doctor_name: $('padt-doc').value.trim(),
                    discharge_outcome: $('padt-out').value
                })
            }).then(function () {
                $('c1e-doc-modal').hidden = true;
                if (window.C1EmrBridge) window.C1EmrBridge.loadPost();
            });
        });
    }

    function openPostVitals(row) {
        if (window.C1EmrBridge) window.C1EmrBridge.openPatient(row.patient_key, row.card_key || '', 'vitals');
    }

    function renderExecControlSec(flt) {
        var host = $('c1e-sec-exec');
        var f = flt || { status: 'pending', kind: '', cito: false, q: '' };
        var qs = '?status=' + encodeURIComponent(f.status) + '&kind=' + encodeURIComponent(f.kind) + (f.cito ? '&cito=1' : '') + '&q=' + encodeURIComponent(f.q);
        host.innerHTML = '<div class="c1e-card"><div class="c1e-empty">იტვირთება შესრულების კონტროლი...</div></div>';
        api('/api/1c/emr/exec-control/' + qs, { method: 'GET' }).then(function (d) {
            var rows = (d.items || []).map(function (it) {
                var act = (it.is_local && it.status !== 'completed')
                    ? '<button type="button" class="c1e-btn primary xs js-ex-done" data-u="' + esc(it.order_uuid) + '">✓ შესრულდა</button>'
                    : '';
                return '<tr><td><strong>' + esc(it.number) + '</strong><div class="c1e-muted">' + esc(it.ordered_at) + '</div></td>' +
                    '<td><strong>' + esc(it.patient_name) + '</strong><div class="c1e-muted">' + esc(it.card_number || it.person_id || '') + '</div></td>' +
                    '<td>' + esc(it.order_kind_label) + (it.cito ? ' <span class="c1e-badge warn">CITO</span>' : '') + '</td>' +
                    '<td>' + (it.barcode ? '<code>' + esc(it.barcode) + '</code>' : '—') + '</td>' +
                    '<td>' + esc(it.services_summary) + '</td>' +
                    '<td><span class="c1e-badge ' + (it.status === 'completed' ? 'ok' : 'info') + '">' + esc(it.status_label) + '</span></td>' +
                    '<td class="text-end">' + (it.print_url ? '<a class="c1e-btn xs me-1" href="' + esc(it.print_url) + '" target="_blank">🖨️</a>' : '') + act + '</td></tr>';
            }).join('');
            host.innerHTML =
                '<div class="c1e-card d-flex flex-wrap justify-content-between align-items-center gap-2">' +
                '  <h2 class="c1e-title m-0">✅ მომსახურებების შესრულების კონტროლი (' + (d.total || 0) + ')</h2>' +
                '  <div class="d-flex flex-wrap gap-2 align-items-center">' +
                '    <select id="ex-st" class="c1e-inp"><option value="pending"' + (f.status === 'pending' ? ' selected' : '') + '>შესასრულებელი</option><option value="completed"' + (f.status === 'completed' ? ' selected' : '') + '>შესრულებული</option><option value="all"' + (f.status === 'all' ? ' selected' : '') + '>ყველა</option></select>' +
                '    <select id="ex-kd" class="c1e-inp"><option value="">ყველა ჯგუფი</option><option value="lab"' + (f.kind === 'lab' ? ' selected' : '') + '>ლაბორატორია (TerraLab)</option><option value="imaging"' + (f.kind === 'imaging' ? ' selected' : '') + '>ინსტრუმენტული</option><option value="consultation"' + (f.kind === 'consultation' ? ' selected' : '') + '>კონსულტაცია</option></select>' +
                '    <label class="c1e-chk"><input type="checkbox" id="ex-cito"' + (f.cito ? ' checked' : '') + '> <span>მხოლოდ CITO</span></label>' +
                '    <input id="ex-q" class="c1e-inp" value="' + esc(f.q) + '" placeholder="პაციენტი, შტრიხკოდი...">' +
                '    <button type="button" class="c1e-btn primary sm" id="ex-go">ფილტრი</button>' +
                '  </div>' +
                '</div>' +
                '<div class="c1e-table-card"><table class="c1e-table"><thead><tr><th>№ / დრო</th><th>პაციენტი</th><th>ჯგუფი</th><th>შტრიხკოდი</th><th>დანიშნული კვლევები</th><th>სტატუსი</th><th></th></tr></thead><tbody>' +
                (rows || '<tr><td colspan="7" class="c1e-empty">ჩანაწერები არ მოიძებნა.</td></tr>') + '</tbody></table></div>';
            function applyEx() {
                renderExecControlSec({ status: $('ex-st').value, kind: $('ex-kd').value, cito: $('ex-cito').checked, q: $('ex-q').value });
            }
            $('ex-go').addEventListener('click', applyEx);
            $('ex-st').addEventListener('change', applyEx);
            $('ex-kd').addEventListener('change', applyEx);
            $('ex-cito').addEventListener('change', applyEx);
            host.querySelectorAll('.js-ex-done').forEach(function (b) {
                b.addEventListener('click', function () {
                    api('/api/1c/emr/orders/' + b.getAttribute('data-u') + '/status/', {
                        method: 'POST', body: JSON.stringify({ status: 'completed' })
                    }).then(applyEx);
                });
            });
        });
    }

    function renderStatsSec(days) {
        var host = $('c1e-sec-stats');
        var dVal = days || 30;
        host.innerHTML = '<div class="c1e-card"><div class="c1e-empty">იტვირთება კლინიკის სტატისტიკა...</div></div>';
        api('/api/1c/emr/statistics/?days=' + encodeURIComponent(dVal), { method: 'GET' }).then(function (d) {
            var k = d.kpis || {};
            function tbl(arr) {
                return arr && arr.length ? ('<table class="c1e-table"><tbody>' + arr.map(function (r) {
                    return '<tr><td>' + esc(r.label) + '</td><td class="text-end"><strong>' + r.count + '</strong></td></tr>';
                }).join('') + '</tbody></table>') : '<div class="c1e-muted">მონაცემი არ არის.</div>';
            }
            host.innerHTML =
                '<div class="d-flex flex-wrap justify-content-between align-items-center gap-2 mb-2">' +
                '  <h2 class="c1e-title m-0">📊 კლინიკის სტატისტიკა და ანალიტიკა (ბოლო ' + d.period_days + ' დღე)</h2>' +
                '  <div class="d-flex gap-2">' +
                '    <select id="st-days" class="c1e-inp"><option value="7"' + (dVal == 7 ? ' selected' : '') + '>7 დღე</option><option value="30"' + (dVal == 30 ? ' selected' : '') + '>30 დღე</option><option value="90"' + (dVal == 90 ? ' selected' : '') + '>90 დღე</option><option value="365"' + (dVal == 365 ? ' selected' : '') + '>1 წელი</option></select>' +
                '    <a class="c1e-btn primary sm" href="/api/1c/emr/statistics/csv/?days=' + d.period_days + '">⬇ Excel / CSV ჩამოტვირთვა</a>' +
                '  </div>' +
                '</div>' +
                '<div class="c1e-kpi-row">' +
                '  <div class="c1e-kpi-box"><div class="c1e-muted">მიღება (ჰოსპიტალიზაცია)</div><div class="c1e-kpi-val">' + (k.admissions || 0) + '</div></div>' +
                '  <div class="c1e-kpi-box"><div class="c1e-muted">გაწერა (სულ)</div><div class="c1e-kpi-val">' + (k.discharges || 0) + '</div></div>' +
                '  <div class="c1e-kpi-box"><div class="c1e-muted">ოპერაციები / კათლაბი</div><div class="c1e-kpi-val">' + (k.operations_total || 0) + ' (' + (k.cathlab_operations || 0) + ')</div></div>' +
                '  <div class="c1e-kpi-box"><div class="c1e-muted">დოკუმენტები / შეკვეთები</div><div class="c1e-kpi-val">' + (k.clinical_documents || 0) + ' / ' + (k.orders_total || 0) + '</div></div>' +
                '</div>' +
                '<div class="c1e-ward-grid">' +
                '  <div class="c1e-card"><h3 class="c1e-title mb-2">დოკუმენტები ტიპების მიხედვით</h3>' + tbl(d.by_doc_type) + '</div>' +
                '  <div class="c1e-card"><h3 class="c1e-title mb-2">წამყვანი ICD-10 დიაგნოზები</h3>' + tbl(d.top_icd10) + '</div>' +
                '  <div class="c1e-card"><h3 class="c1e-title mb-2">წამყვანი NCSP ჩარევები</h3>' + tbl(d.top_ncsp) + '</div>' +
                '  <div class="c1e-card"><h3 class="c1e-title mb-2">დაფინანსების წყაროები</h3>' + tbl(d.by_financing) + '</div>' +
                '</div>';
            $('st-days').addEventListener('change', function (e) { renderStatsSec(Number(e.target.value)); });
        });
    }

    window.C1EmrHis = {
        renderOrdersTab: renderOrdersTab,
        renderMarTab: renderMarTab,
        renderVitalsTab: renderVitalsTab,
        editPostComment: editPostComment,
        openPostAction: openPostAction,
        openPostVitals: openPostVitals,
        openAdtModal: openAdtModal,
        openRegistrationModal: openRegistrationModal,
        loadSection: function (sec) {
            if (sec === 'beds') renderBedsSec();
            else if (sec === 'exec') renderExecControlSec();
            else if (sec === 'operations') renderOperationsSec('');
            else if (sec === 'outpatient') renderOutpatientSec('');
            else if (sec === 'stats') renderStatsSec(30);
            else if (sec === 'ehrhub') renderEhrHubSec();
        }
    };
})();
