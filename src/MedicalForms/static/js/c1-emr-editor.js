/* Stage II Clinical EMR Document Authoring Workspace (`/1c/`) */
(function () {
    'use strict';

    var modal = document.getElementById('c1e-editor-modal');
    if (!modal) return;

    var catalog = null;
    var ed = {
        uuid: '',
        docType: 'daily_note',
        isNew: true,
        icd10: [],
        ncsp: [],
        lastFocusedTextarea: null,
        phraseTimer: null,
        icdTimer: null,
        ncspTimer: null
    };

    function $(id) { return document.getElementById(id); }

    function esc(s) {
        return String(s == null ? '' : s)
            .replace(/&/g, '&amp;').replace(/</g, '&lt;')
            .replace(/>/g, '&gt;').replace(/"/g, '&quot;');
    }

    function nowLocalInput() {
        var d = new Date();
        var pad = function (n) { return String(n).padStart(2, '0'); };
        return d.getFullYear() + '-' + pad(d.getMonth() + 1) + '-' + pad(d.getDate()) + 'T' + pad(d.getHours()) + ':' + pad(d.getMinutes());
    }

    function toast(msg, isErr) {
        var el = $('c1e-ed-toast');
        if (!el) return;
        el.textContent = msg;
        el.style.background = isErr ? '#FEF2F2' : '#ECFDF5';
        el.style.color = isErr ? '#B91C1C' : '#065F46';
        el.style.borderColor = isErr ? '#FECACA' : '#A7F3D0';
        el.hidden = false;
    }

    function apiJson(url, opts) {
        if ((!opts || !opts.method || opts.method === 'GET') && url.indexOf('/api/1c/emr/icd10/') === 0 && window.C1EmrBridge && window.C1EmrBridge.apiGet) {
            return window.C1EmrBridge.apiGet(url);
        }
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

    function ensureCatalog() {
        if (catalog) return Promise.resolve(catalog);
        return apiJson('/api/1c/emr/schemas/', { method: 'GET' }).then(function (d) {
            catalog = d;
            return d;
        });
    }

    function getSchema(dtype) {
        var list = (catalog && catalog.schemas) || [];
        return list.find(function (s) { return s.doc_type === dtype; }) || list[0];
    }

    function currentPatientMeta() {
        var st = window.C1EmrBridge ? window.C1EmrBridge.getState() : {};
        var pd = st.patData || {};
        var p = pd.patient || {};
        var cards = pd.cards || [];
        var activeCard = cards.find(function (c) { return c.ref_key === pd.active_card_key; }) || cards[0] || {};
        var hosps = pd.hospitalizations || [];
        return {
            c1_patient_key: st.pkey || '',
            c1_card_key: (st.ckey && st.ckey !== 'all') ? st.ckey : (activeCard.ref_key || ''),
            patient_name: p.name || '',
            person_id: p.person_id || '',
            birth_date: (p.birth_date || '').slice(0, 10),
            gender: p.gender === 'Мужской' ? 'მამრ.' : (p.gender === 'Женский' ? 'მდედრ.' : (p.gender || '')),
            card_number: activeCard.number || '',
            department_name: (hosps[0] && hosps[0].department) || ''
        };
    }

    function openNew(docType) {
        ensureCatalog().then(function () {
            var meta = currentPatientMeta();
            var spec = getSchema(docType || 'daily_note');
            ed.uuid = '';
            ed.isNew = true;
            ed.docType = spec.doc_type;
            ed.icd10 = [];
            ed.ncsp = [];
            $('c1e-ed-toast').hidden = true;
            renderEditor(meta, {
                title: spec.default_title,
                doc_date_input: nowLocalInput(),
                department_name: meta.department_name,
                attending_doctor_name: catalog.current_doctor || '',
                structured_data: {}
            });
            modal.hidden = false;
        });
    }

    function openExisting(doc) {
        ensureCatalog().then(function () {
            ed.uuid = doc.local_uuid || '';
            ed.isNew = false;
            ed.docType = doc.doc_type;
            ed.icd10 = (doc.icd10_codes || []).slice();
            ed.ncsp = (doc.ncsp_codes || []).slice();
            $('c1e-ed-toast').hidden = true;
            renderEditor({
                c1_patient_key: doc.c1_patient_key || '',
                c1_card_key: doc.c1_card_key || '',
                patient_name: doc.patient_name || '',
                person_id: doc.person_id || '',
                birth_date: doc.birth_date || '',
                gender: doc.gender || '',
                card_number: doc.card_number || ''
            }, doc);
            modal.hidden = false;
        });
    }

    function renderChips(hostId, arr, kind) {
        var host = $(hostId);
        if (!host) return;
        host.innerHTML = arr.map(function (c, i) {
            var role = c.role ? '[' + esc(c.role) + '] ' : '';
            return '<span class="c1e-chip">' + role + '<strong>' + esc(c.code) + '</strong>' + (c.name ? ' — ' + esc(c.name) : '') +
                '<button type="button" data-rm="' + i + '" title="წაშლა">×</button></span>';
        }).join('');
        host.querySelectorAll('[data-rm]').forEach(function (b) {
            b.addEventListener('click', function () {
                arr.splice(Number(b.getAttribute('data-rm')), 1);
                renderChips(hostId, arr, kind);
            });
        });
    }

    function renderEditor(meta, docValues) {
        var spec = getSchema(ed.docType);
        var presets = ((catalog && catalog.presets) || {})[ed.docType] || [];
        var sdata = docValues.structured_data || {};

        $('c1e-ed-heading').textContent = (ed.isNew ? 'ახალი ჩანაწერი: ' : 'რედაქტირება: ') + spec.label;
        $('c1e-ed-sub').textContent = (meta.patient_name || 'პაციენტი') +
            (meta.person_id ? ' · პირადი № ' + meta.person_id : '') +
            (meta.card_number ? ' · ბარათი № ' + meta.card_number : '');

        var typeOptions = (catalog.schemas || []).map(function (s) {
            return '<option value="' + esc(s.doc_type) + '"' + (s.doc_type === ed.docType ? ' selected' : '') + '>' + esc(s.label) + '</option>';
        }).join('');

        var presetSel = presets.length ? (
            '<select id="c1e-ed-preset" class="c1e-inp"><option value="">+ სწრაფი კლინიკური შაბლონი...</option>' +
            presets.map(function (p) { return '<option value="' + esc(p.id) + '">' + esc(p.label) + '</option>'; }).join('') +
            '</select>'
        ) : '';

        var fieldsHtml = (spec.fields || []).map(function (f) {
            var val = sdata[f.key] != null ? sdata[f.key] : (f.default || '');
            if (f.type === 'select') {
                var opts = (f.options || []).map(function (o) {
                    return '<option value="' + esc(o) + '"' + (o === val ? ' selected' : '') + '>' + esc(o) + '</option>';
                }).join('');
                return '<div class="c1e-ed-field"><label>' + esc(f.label) + '</label><select data-fk="' + esc(f.key) + '">' + opts + '</select></div>';
            }
            if (f.type === 'textarea') {
                return '<div class="c1e-ed-field"><label>' + esc(f.label) + '</label><textarea rows="' + (f.rows || 3) + '" data-fk="' + esc(f.key) + '">' + esc(val) + '</textarea></div>';
            }
            return '<div class="c1e-ed-field"><label>' + esc(f.label) + '</label><input type="text" data-fk="' + esc(f.key) + '" value="' + esc(val) + '"></div>';
        }).join('');

        $('c1e-ed-body').innerHTML =
            '<div class="c1e-cmdbar mb-2" style="border-bottom:1px solid #CDC5AA">' +
            '  <div class="c1e-cmd-group">' +
            '    <button type="button" class="c1e-cmd-btn is-default" id="c1e-ed-top-sign">✓ გატარება და დახურვა (Готов)</button>' +
            '    <button type="button" class="c1e-cmd-btn" id="c1e-ed-top-save" title="შენახვა (Ctrl+S)">💾 ჩაწერა</button>' +
            '    <button type="button" class="c1e-cmd-btn" id="c1e-ed-top-print">🖨️ Печать ШМД (A4)</button>' +
            '    <span class="c1e-cmd-sep"></span>' +
            '    <button type="button" class="c1e-cmd-btn" id="c1e-ed-autofill">⚡ ავტო-შევსება (1C + საიტი)</button>' +
                 presetSel +
            '    <button type="button" class="c1e-cmd-btn" id="c1e-ed-phrase-btn">+ მზა ფრაზა (ШМД)</button>' +
            '  </div>' +
            '  <div class="c1e-muted">Ctrl+S — სწრაფი ჩაწერა</div>' +
            '</div>' +
            '<div id="c1e-ed-phrase-box" class="c1e-code-box" hidden>' +
            '  <div class="d-flex gap-2 align-items-center"><input type="text" id="c1e-phrase-q" class="c1e-inp" style="flex:1" placeholder="მოძებნეთ 1C მზა ფრაზა... (ჩაისმება აქტიურ ტექსტურ ველში)"><button type="button" class="c1e-btn xs" id="c1e-phrase-close">✕</button></div>' +
            '  <div id="c1e-phrase-res" class="c1e-ac-results" hidden></div>' +
            '</div>' +
            '<div class="c1e-ed-grid">' +
            '  <div class="c1e-ed-field"><label>დოკუმენტის ტიპი</label><select id="c1e-ed-dtype"' + (!ed.isNew ? ' disabled' : '') + '>' + typeOptions + '</select></div>' +
            '  <div class="c1e-ed-field"><label>სათაური</label><input type="text" id="c1e-ed-title" value="' + esc(docValues.title || spec.default_title) + '"></div>' +
            '  <div class="c1e-ed-field"><label>თარიღი და დრო</label><input type="datetime-local" id="c1e-ed-date" value="' + esc(docValues.doc_date_input || nowLocalInput()) + '"></div>' +
            '  <div class="c1e-ed-field"><label>განყოფილება</label><input type="text" id="c1e-ed-dept" value="' + esc(docValues.department_name || '') + '"></div>' +
            '  <div class="c1e-ed-field"><label>პასუხისმგებელი / მკურნალი ექიმი</label><input type="text" id="c1e-ed-doc" value="' + esc(docValues.attending_doctor_name || '') + '"></div>' +
            '</div>' +
            '<div class="c1e-code-box">' +
            '  <div class="d-flex flex-wrap gap-2 align-items-center">' +
            '    <strong style="font-size:12.5px">ICD-10 დიაგნოზები:</strong>' +
            '    <select id="c1e-icd-role" class="c1e-inp" style="width:auto"><option value="ძირითადი">ძირითადი</option><option value="გართულება">გართულება</option><option value="თანმხლები">თანმხლები</option></select>' +
            '    <input type="text" id="c1e-ed-icd-q" class="c1e-inp" style="flex:1;min-width:220px" placeholder="მოძებნეთ ICD-10 კოდი ან დასახელება (მაგ. I70.2, I71.4, I65.2)...">' +
            '  </div>' +
            '  <div id="c1e-ed-icd-res" class="c1e-ac-results" hidden></div>' +
            '  <div id="c1e-ed-icd-chips" class="c1e-chips"></div>' +
            '</div>' +
            (spec.supports_ncsp ? (
                '<div class="c1e-code-box">' +
                '  <div class="d-flex flex-wrap gap-2 align-items-center">' +
                '    <strong style="font-size:12.5px">NCSP ჩარევები / ოპერაციები:</strong>' +
                '    <input type="text" id="c1e-ed-ncsp-q" class="c1e-inp" style="flex:1;min-width:240px" placeholder="მოძებნეთ NCSP კოდი ან დასახელება 1C ცნობარში (მაგ. PAF, PCE, PHQ)...">' +
                '  </div>' +
                '  <div id="c1e-ed-ncsp-res" class="c1e-ac-results" hidden></div>' +
                '  <div id="c1e-ed-ncsp-chips" class="c1e-chips"></div>' +
                '</div>'
            ) : '') +
            fieldsHtml;

        $('c1e-ed-foot').innerHTML =
            '<div class="c1e-muted">' + (ed.uuid ? ('სტატუსი: ჩაწერილია · ID: ' + esc(ed.uuid.slice(0, 8))) : 'სტატუსი: ახალი სამედიცინო დოკუმენტი (არ არის მზად)') + '</div>' +
            '<div class="d-flex flex-wrap gap-2">' +
            '  <button type="button" class="c1e-btn primary" id="c1e-ed-sign">✓ გატარება და დახურვა (მზად არის)</button>' +
            '  <button type="button" class="c1e-btn" id="c1e-ed-save">💾 ჩაწერა (შავი ვერსია)</button>' +
            '  <button type="button" class="c1e-btn" id="c1e-ed-save-print">🖨️ Печать ШМД (A4)</button>' +
            '</div>';

        renderChips('c1e-ed-icd-chips', ed.icd10, 'icd');
        if (spec.supports_ncsp) renderChips('c1e-ed-ncsp-chips', ed.ncsp, 'ncsp');

        bindEditorEvents(meta, presets);
    }

    function collectPayload(meta) {
        var sdata = {};
        $('c1e-ed-body').querySelectorAll('[data-fk]').forEach(function (el) {
            sdata[el.getAttribute('data-fk')] = el.value;
        });
        return {
            uuid: ed.uuid,
            doc_type: ed.docType,
            title: ($('c1e-ed-title').value || '').trim(),
            doc_date: ($('c1e-ed-date').value || '').trim(),
            department_name: ($('c1e-ed-dept').value || '').trim(),
            attending_doctor_name: ($('c1e-ed-doc').value || '').trim(),
            c1_patient_key: meta.c1_patient_key,
            c1_card_key: meta.c1_card_key,
            patient_name: meta.patient_name,
            person_id: meta.person_id,
            birth_date: meta.birth_date,
            gender: meta.gender,
            card_number: meta.card_number,
            icd10_codes: ed.icd10,
            ncsp_codes: ed.ncsp,
            structured_data: sdata
        };
    }

    var activeMetaForShortcut = null;
    document.addEventListener('keydown', function (e) {
        if (!modal || modal.hidden || !activeMetaForShortcut) return;
        if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 's') {
            e.preventDefault();
            doSave(activeMetaForShortcut, false, false);
        }
    });

    function bindEditorEvents(meta, presets) {
        activeMetaForShortcut = meta;
        if ($('c1e-ed-top-save')) $('c1e-ed-top-save').addEventListener('click', function () { doSave(meta, false, false); });
        if ($('c1e-ed-top-sign')) $('c1e-ed-top-sign').addEventListener('click', function () { doSave(meta, true, false); });
        if ($('c1e-ed-top-print')) $('c1e-ed-top-print').addEventListener('click', function () { doSave(meta, false, true); });
        $('c1e-ed-body').querySelectorAll('textarea').forEach(function (ta) {
            ta.addEventListener('focus', function () { ed.lastFocusedTextarea = ta; });
        });

        $('c1e-ed-dtype').addEventListener('change', function (e) {
            ed.docType = e.target.value;
            var spec = getSchema(ed.docType);
            renderEditor(meta, {
                title: spec.default_title,
                doc_date_input: $('c1e-ed-date').value,
                department_name: $('c1e-ed-dept').value,
                attending_doctor_name: $('c1e-ed-doc').value,
                structured_data: collectPayload(meta).structured_data
            });
        });

        if ($('c1e-ed-preset')) {
            $('c1e-ed-preset').addEventListener('change', function (e) {
                var p = presets.find(function (x) { return x.id === e.target.value; });
                if (!p) return;
                Object.keys(p.values || {}).forEach(function (k) {
                    var el = $('c1e-ed-body').querySelector('[data-fk="' + k + '"]');
                    if (el && !el.value.trim()) el.value = p.values[k];
                });
                toast('შაბლონი ჩაისვა ცარიელ ველებში');
                e.target.value = '';
            });
        }

        $('c1e-ed-autofill').addEventListener('click', function () {
            var btn = $('c1e-ed-autofill');
            btn.disabled = true;
            var qs = '?doc_type=' + encodeURIComponent(ed.docType) +
                '&patient_key=' + encodeURIComponent(meta.c1_patient_key || '') +
                '&card_key=' + encodeURIComponent(meta.c1_card_key || '') +
                '&person_id=' + encodeURIComponent(meta.person_id || '') +
                '&patient_name=' + encodeURIComponent(meta.patient_name || '');
            apiJson('/api/1c/emr/autofill/' + qs, { method: 'GET' })
                .then(function (res) {
                    btn.disabled = false;
                    var flds = res.fields || {};
                    var filled = 0;
                    Object.keys(flds).forEach(function (k) {
                        var el = $('c1e-ed-body').querySelector('[data-fk="' + k + '"]');
                        if (el && !el.value.trim() && flds[k]) {
                            el.value = flds[k];
                            filled += 1;
                        }
                    });
                    var srcs = (res.sources || []).join(', ');
                    toast(filled ? ('შეივსო ' + filled + ' ველი' + (srcs ? ' (' + srcs + ')' : '')) : 'ახალი შესავსები მონაცემი ვერ მოიძებნა');
                })
                .catch(function (err) { btn.disabled = false; toast(err.message, true); });
        });

        bindAutocomplete($('c1e-ed-icd-q'), $('c1e-ed-icd-res'), '/api/1c/emr/icd10/?q=', function (it) {
            ed.icd10.push({ code: it.code, name: it.name, ref_key: it.ref_key || '', role: $('c1e-icd-role').value });
            renderChips('c1e-ed-icd-chips', ed.icd10, 'icd');
        });

        if ($('c1e-ed-ncsp-q')) {
            bindAutocomplete($('c1e-ed-ncsp-q'), $('c1e-ed-ncsp-res'), '/api/1c/emr/ncsp/?q=', function (it) {
                ed.ncsp.push({ code: it.code, name: it.name, ref_key: it.ref_key || '', role: '' });
                renderChips('c1e-ed-ncsp-chips', ed.ncsp, 'ncsp');
            });
        }

        $('c1e-ed-phrase-btn').addEventListener('click', function () {
            $('c1e-ed-phrase-box').hidden = !$('c1e-ed-phrase-box').hidden;
            if (!$('c1e-ed-phrase-box').hidden) { $('c1e-phrase-q').focus(); loadPhrases(''); }
        });
        $('c1e-phrase-close').addEventListener('click', function () { $('c1e-ed-phrase-box').hidden = true; });
        $('c1e-phrase-q').addEventListener('input', function (e) {
            clearTimeout(ed.phraseTimer);
            ed.phraseTimer = setTimeout(function () { loadPhrases(e.target.value); }, 240);
        });

        $('c1e-ed-save').addEventListener('click', function () { doSave(meta, false, false); });
        $('c1e-ed-save-print').addEventListener('click', function () { doSave(meta, false, true); });
        $('c1e-ed-sign').addEventListener('click', function () { doSave(meta, true, false); });
    }

    function bindAutocomplete(inp, box, urlPrefix, onPick) {
        var timer = null;
        inp.addEventListener('input', function () {
            clearTimeout(timer);
            var q = inp.value.trim();
            if (!q) { box.hidden = true; return; }
            timer = setTimeout(function () {
                apiJson(urlPrefix + encodeURIComponent(q), { method: 'GET' }).then(function (d) {
                    var items = d.items || [];
                    if (!items.length) { box.hidden = true; return; }
                    box.innerHTML = items.slice(0, 25).map(function (it, idx) {
                        return '<div class="c1e-ac-item" data-i="' + idx + '"><strong>' + esc(it.code) + '</strong> — ' + esc(it.name) + '</div>';
                    }).join('');
                    box.hidden = false;
                    box.querySelectorAll('.c1e-ac-item').forEach(function (row) {
                        row.addEventListener('click', function () {
                            onPick(items[Number(row.getAttribute('data-i'))]);
                            inp.value = '';
                            box.hidden = true;
                        });
                    });
                }).catch(function () {});
            }, 250);
        });
    }

    function loadPhrases(q) {
        var box = $('c1e-phrase-res');
        apiJson('/api/1c/emr/phrases/?q=' + encodeURIComponent(q || ''), { method: 'GET' }).then(function (d) {
            var items = d.items || [];
            if (!items.length) {
                box.innerHTML = '<div class="p-2 c1e-muted">მზა ფრაზა ვერ მოიძებნა.</div>';
                box.hidden = false;
                return;
            }
            box.innerHTML = items.slice(0, 25).map(function (it, idx) {
                return '<div class="c1e-ac-item" data-i="' + idx + '"><strong>' + esc(it.title) + '</strong><div class="c1e-muted">' + esc((it.body || '').slice(0, 120)) + '</div></div>';
            }).join('');
            box.hidden = false;
            box.querySelectorAll('.c1e-ac-item').forEach(function (row) {
                row.addEventListener('click', function () {
                    var ph = items[Number(row.getAttribute('data-i'))];
                    var target = ed.lastFocusedTextarea || $('c1e-ed-body').querySelector('textarea');
                    if (target) {
                        target.value = target.value ? (target.value.replace(/\s+$/, '') + '\n' + ph.body) : ph.body;
                        target.focus();
                        toast('მზა ფრაზა ჩაისვა');
                    }
                });
            });
        }).catch(function () {});
    }

    function doSave(meta, andSign, andPrint) {
        var payload = collectPayload(meta);
        apiJson('/api/1c/emr/doc/save/', { method: 'POST', body: JSON.stringify(payload) })
            .then(function (res) {
                var doc = res.document;
                ed.uuid = doc.local_uuid;
                ed.isNew = false;
                if (andSign) {
                    return apiJson('/api/1c/emr/doc/' + encodeURIComponent(ed.uuid) + '/sign/', {
                        method: 'POST',
                        body: JSON.stringify({ sync_to_1c: true })
                    }).then(function (sres) {
                        modal.hidden = true;
                        if (window.C1EmrBridge) window.C1EmrBridge.refreshAfterSave(ed.uuid);
                        return sres;
                    });
                }
                toast('შენახულია (' + new Date().toLocaleTimeString('ka-GE', { hour: '2-digit', minute: '2-digit' }) + ')');
                if (window.C1EmrBridge) window.C1EmrBridge.refreshAfterSave(ed.uuid);
                if (andPrint && doc.print_url) window.open(doc.print_url, '_blank');
            })
            .catch(function (err) { toast(err.message, true); });
    }

    if ($('c1e-ed-close')) $('c1e-ed-close').addEventListener('click', function () { modal.hidden = true; });

    window.C1EmrEditor = {
        openNew: openNew,
        openExisting: openExisting,
        signDoc: function (localUuid, msgEl, isModal) {
            apiJson('/api/1c/emr/doc/' + encodeURIComponent(localUuid) + '/sign/', {
                method: 'POST', body: JSON.stringify({ sync_to_1c: true })
            }).then(function (res) {
                if (msgEl && res.sync && res.sync.message) {
                    msgEl.className = 'c1e-ro-banner mb-2';
                    msgEl.textContent = res.sync.message;
                    msgEl.hidden = false;
                }
                if (window.C1EmrBridge) {
                    window.C1EmrBridge.refreshAfterSave(localUuid);
                    if (isModal) window.C1EmrBridge.openLocalDoc(localUuid, true);
                }
            });
        },
        reopenDoc: function (localUuid) {
            apiJson('/api/1c/emr/doc/' + encodeURIComponent(localUuid) + '/reopen/', {
                method: 'POST', body: JSON.stringify({ reason: 'ექიმის მიერ ჩასწორებისთვის გახსნა' })
            }).then(function (res) {
                if (window.C1EmrBridge) window.C1EmrBridge.refreshAfterSave(localUuid);
                openExisting(res.document);
            });
        },
        syncDoc: function (localUuid, msgEl, isModal) {
            apiJson('/api/1c/emr/doc/' + encodeURIComponent(localUuid) + '/sync/', {
                method: 'POST', body: JSON.stringify({})
            }).then(function (res) {
                if (msgEl && res.sync && res.sync.message) {
                    msgEl.className = (res.sync.ok ? 'c1e-ro-banner' : 'c1e-err') + ' mb-2';
                    msgEl.textContent = res.sync.message;
                    msgEl.hidden = false;
                }
                if (window.C1EmrBridge) {
                    window.C1EmrBridge.refreshAfterSave(localUuid);
                    if (isModal) window.C1EmrBridge.openLocalDoc(localUuid, true);
                }
            });
        }
    };
})();
