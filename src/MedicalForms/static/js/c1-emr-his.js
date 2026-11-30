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
    function renderBedsSec() {
        var host = $('c1e-sec-beds');
        var st = window.C1EmrBridge ? window.C1EmrBridge.getState() : {};
        host.innerHTML = '<div class="c1e-card"><div class="c1e-empty">იტვირთება საწოლფონდის რუკა...</div></div>';
        var qs = st.deptKey ? ('?department_key=' + encodeURIComponent(st.deptKey)) : '';
        api('/api/1c/emr/beds/' + qs, { method: 'GET' }).then(function (d) {
            var s = d.summary || {};
            var wardsHtml = (d.wards || []).map(function (w) {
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
                '<div class="d-flex flex-wrap justify-content-between align-items-center gap-2 mb-2">' +
                '  <h2 class="c1e-title m-0">🏥 საწოლფონდის ვიზუალური რუკა და მიმღები (ADT)</h2>' +
                '  <div class="d-flex gap-2">' +
                '    <button type="button" class="c1e-btn primary sm" id="his-beds-reg">+ ახალი პაციენტის რეგისტრაცია / ჰოსპიტალიზაცია</button>' +
                '  </div>' +
                '</div>' +
                '<div class="c1e-kpi-row">' +
                '  <div class="c1e-kpi-box"><div class="c1e-muted">სულ პალატა</div><div class="c1e-kpi-val">' + (s.total_wards || 0) + '</div></div>' +
                '  <div class="c1e-kpi-box"><div class="c1e-muted">სულ საწოლი</div><div class="c1e-kpi-val">' + (s.total_beds || 0) + '</div></div>' +
                '  <div class="c1e-kpi-box"><div class="c1e-muted">დაკავებული</div><div class="c1e-kpi-val">' + (s.occupied_beds || 0) + '</div></div>' +
                '  <div class="c1e-kpi-box"><div class="c1e-muted">თავისუფალი / დატვირთვა</div><div class="c1e-kpi-val">' + (s.free_beds || 0) + ' (' + (s.occupancy_pct || 0) + '%)</div></div>' +
                '</div>' +
                '<div class="c1e-ward-grid">' + (wardsHtml || '<div class="c1e-card">პალატების მონაცემები ცარიელია.</div>') + '</div>' +
                (movHtml ? '<div class="c1e-card"><h3 class="c1e-title mb-2">ბოლო სტაციონარული მოძრაობები (ADT ჟურნალი)</h3><table class="c1e-table"><thead><tr><th>დრო</th><th>მოძრაობა</th><th>პაციენტი</th><th>განყოფილება / პალატა</th><th>ექიმი</th></tr></thead><tbody>' + movHtml + '</tbody></table></div>' : '');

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

    function renderEhrHubSec() {
        var host = $('c1e-sec-ehrhub');
        host.innerHTML = '<div class="c1e-card"><div class="c1e-empty">იტვირთება EHR აუდიტი და 1C სინქრონიზაციის რიგი...</div></div>';
        api('/api/1c/emr/ehr-hub/', { method: 'GET' }).then(function (d) {
            var c = d.counts || {};
            var w = d.write_config || {};
            var auditRows = (d.ehr_audit || []).map(function (a) {
                var st = a.ready_for_moh
                    ? '<span class="c1e-badge ok">მზადაა EHR-ისთვის</span>'
                    : '<span class="c1e-badge warn">' + esc((a.issues || []).join('; ') || a.status_label) + '</span>';
                return '<tr><td><strong>' + esc(a.doc_type_label) + '</strong></td><td>' + esc(a.patient_name) + ' (' + esc(a.person_id || '—') + ')</td><td>' + st + '</td><td class="text-end"><a class="c1e-btn xs" href="' + esc(a.print_url) + '" target="_blank">A4 ნახვა</a></td></tr>';
            }).join('');

            var qRows = (d.queue_items || []).map(function (q) {
                return '<tr><td>' + esc(q.kind) + '</td><td><strong>' + esc(q.title) + '</strong></td><td>' + esc(q.date) + '</td><td><span class="c1e-badge info">' + esc(q.sync_status) + '</span></td></tr>';
            }).join('');

            host.innerHTML =
                '<div class="d-flex flex-wrap justify-content-between align-items-center gap-2 mb-2">' +
                '  <h2 class="c1e-title m-0">☁️ ჯანდაცვის EHR (066/უ · IV-100/ა) აუდიტი და 1C სინქრონიზაციის ჰაბი</h2>' +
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

            $('his-batch-sync').addEventListener('click', function () {
                api('/api/1c/emr/ehr-hub/sync-batch/', { method: 'POST', body: '{}' }).then(renderEhrHubSec);
            });
        });
    }

    if ($('c1e-reg-pat-btn')) $('c1e-reg-pat-btn').addEventListener('click', openRegistrationModal);

    window.C1EmrHis = {
        renderOrdersTab: renderOrdersTab,
        renderMarTab: renderMarTab,
        openAdtModal: openAdtModal,
        openRegistrationModal: openRegistrationModal,
        loadSection: function (sec) {
            if (sec === 'beds') renderBedsSec();
            else if (sec === 'operations') renderOperationsSec('');
            else if (sec === 'outpatient') renderOutpatientSec('');
            else if (sec === 'ehrhub') renderEhrHubSec();
        }
    };
})();
