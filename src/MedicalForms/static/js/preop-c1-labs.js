(function () {
    'use strict';

    var root = document.getElementById('preop-c1-labs-root');
    if (!root) return;

    var previewUrl = root.getAttribute('data-preview-url') || '';
    var attachUrl = root.getAttribute('data-attach-url') || '';
    var applyUrl = root.getAttribute('data-apply-url') || '';
    var personId = (root.getAttribute('data-person-id') || '').replace(/\D/g, '');
    var hasC1Key = root.getAttribute('data-has-c1-key') === '1';
    var isInactive = root.getAttribute('data-inactive') === '1';

    var banner = document.getElementById('preop-c1-labs-banner');
    var modal = document.getElementById('c1-preop-modal');
    var bodyEl = document.getElementById('c1-preop-body');
    var footEl = document.getElementById('c1-preop-foot');
    var footNote = document.getElementById('c1-preop-foot-note');
    var applyBtn = document.getElementById('c1-preop-apply');
    var closeBtn = document.getElementById('c1-preop-close');
    var cancelBtn = document.getElementById('c1-preop-cancel');

    var cachedPreview = null;
    var activePatientKey = '';
    var bridgeLatest = null;
    var lastBridgeCtx = null;
    var LOCAL_BASE = 'http://127.0.0.1:8787';
    var TOKEN_KEY = 'c1_bridge_token';
    var VIEW_KEY = 'c1_bridge_vk';

    function getLanToken() { try { return localStorage.getItem(TOKEN_KEY) || ''; } catch (e) { return ''; } }
    function setLanToken(t, vk) {
        try {
            if (t) localStorage.setItem(TOKEN_KEY, t); else localStorage.removeItem(TOKEN_KEY);
            if (vk) localStorage.setItem(VIEW_KEY, vk);
        } catch (e) {}
    }

    function esc(s) {
        return String(s == null ? '' : s)
            .replace(/&/g, '&amp;')
            .replace(/</g, '&lt;')
            .replace(/>/g, '&gt;')
            .replace(/"/g, '&quot;');
    }

    function getCsrf() {
        var inp = document.querySelector('input[name="csrfmiddlewaretoken"]');
        if (inp && inp.value) return inp.value;
        var m = document.cookie.match(/(?:^|;\s*)csrftoken=([^;]+)/);
        return m ? decodeURIComponent(m[1]) : '';
    }

    function renderProvenanceBadges() {
        var scriptEl = document.getElementById('po-c1-lab-sources');
        if (!scriptEl) return;
        var sources = {};
        try { sources = JSON.parse(scriptEl.textContent || '{}') || {}; } catch (e) { return; }
        Object.keys(sources).forEach(function (fld) {
            var meta = sources[fld];
            if (!meta || meta.source !== '1C') return;
            var inputs = document.querySelectorAll('input[name="' + fld + '"]');
            inputs.forEach(function (inp) {
                var host = inp.closest('.fld') || inp.closest('.nw-field') || inp.parentElement;
                if (!host || host.querySelector('.c1-src-mark')) return;
                var badge = document.createElement('span');
                badge.className = 'c1-src-mark';
                badge.textContent = '1C' + (meta.date_short ? ' · ' + meta.date_short : '');
                var tip = 'წყარო: 1C';
                if (meta.result_date) tip += ' · შედეგის თარიღი: ' + meta.result_date;
                if (meta.imported_by) tip += ' · შემოიტანა: ' + meta.imported_by;
                if (meta.imported_at) tip += ' (' + meta.imported_at + ')';
                badge.title = tip;
                var lbl = host.tagName === 'LABEL' ? host : host.querySelector('label');
                if (lbl && lbl !== host) {
                    lbl.appendChild(document.createTextNode(' '));
                    lbl.appendChild(badge);
                } else {
                    inp.insertAdjacentElement('afterend', badge);
                }
            });
        });
    }

    function openModal() {
        if (!modal) return;
        modal.hidden = false;
        if (cachedPreview) {
            renderPreviewData(cachedPreview);
        } else {
            fetchPreview('');
        }
    }

    function closeModal() {
        if (modal) modal.hidden = true;
    }

    function parseQueryMap(qs) {
        var out = {};
        String(qs || '').replace(/^\?/, '').split('&').forEach(function (kv) {
            if (!kv) return;
            var p = kv.split('=');
            out[decodeURIComponent(p[0])] = decodeURIComponent(p[1] || '');
        });
        return out;
    }

    function tryLocalBridgePreview(ctx, extraQuery, silent) {
        if (!ctx) return Promise.resolve(null);
        lastBridgeCtx = ctx;
        var qm = parseQueryMap(extraQuery);
        var hdrs = { 'Content-Type': 'application/json', 'Accept': 'application/json' };
        var tok = getLanToken();
        if (tok) hdrs['X-Session-Token'] = tok;
        return fetch(LOCAL_BASE + '/api/bridge/preop-labs', {
            method: 'POST',
            mode: 'cors',
            credentials: 'omit',
            headers: hdrs,
            body: JSON.stringify({
                person_id: ctx.person_id || '',
                saved_c1_key: ctx.saved_c1_key || '',
                patient_name: ctx.patient_name || '',
                required_fields: ctx.required_fields || [],
                current_studies: ctx.current_studies || {},
                already_imported: Boolean(ctx.already_imported),
                q: qm.q || '',
                force_pick: qm.pick === '1'
            })
        }).then(function (r) {
            return r.json().catch(function () { return {}; }).then(function (d) {
                if (r.status === 401) {
                    if (tok) setLanToken('', '');
                    return silent ? null : { ok: false, unauthenticated: true, use_lan_login: true, message: 'შედით კლინიკის 1C LAN ხიდში (10.10.1.180)' };
                }
                if (!r.ok || !d || !d.ok) return null;
                bridgeLatest = d.latest || null;
                return d;
            });
        }).catch(function () { return null; });
    }

    function fetchPreview(extraQuery) {
        if (!previewUrl || !bodyEl) return;
        footEl.hidden = true;
        bridgeLatest = null;
        bodyEl.innerHTML = '<div class="c1-preop-msg">მიმდინარეობს 1C-დან ანალიზების წამოღება...</div>';
        fetch(previewUrl + (extraQuery || ''), {
            method: 'GET',
            credentials: 'same-origin',
            headers: { 'Accept': 'application/json', 'X-Requested-With': 'XMLHttpRequest' }
        })
            .then(function (r) { return r.json().catch(function () { return {}; }); })
            .then(function (data) {
                if (data && (data.disabled || data.unavailable) && data.bridge_context) {
                    return tryLocalBridgePreview(data.bridge_context, extraQuery, false).then(function (ld) {
                        var finalData = ld || data;
                        if (!extraQuery && finalData && finalData.ok) cachedPreview = finalData;
                        renderPreviewData(finalData);
                    });
                }
                if (!extraQuery) cachedPreview = data;
                renderPreviewData(data);
            })
            .catch(function () {
                bodyEl.innerHTML = '<div class="c1-preop-calm">1C ახლა მიუწვდომელია — სცადეთ მოგვიანებით</div>';
            });
    }

    function renderLoginPrompt(msg, useLanLogin) {
        footEl.hidden = true;
        bodyEl.innerHTML =
            '<div class="c1-preop-msg mb-2">' + esc(msg || 'შედით 1C-ში ანალიზების სანახავად') + '</div>' +
            '<form id="c1-preop-login-form" class="d-flex flex-wrap gap-2 align-items-end">' +
            '  <label class="fld" style="flex:1 1 160px">1C მომხმარებელი<input type="text" id="c1-preop-u" class="form-control" required></label>' +
            '  <label class="fld" style="flex:1 1 160px">1C პაროლი<input type="password" id="c1-preop-p" class="form-control"></label>' +
            '  <button type="submit" class="x-btn sm primary">შესვლა 1C-ში</button>' +
            '</form>' +
            '<div id="c1-preop-login-err" class="c1-preop-err mt-2" hidden></div>';
        var form = document.getElementById('c1-preop-login-form');
        if (form) {
            form.addEventListener('submit', function (e) {
                e.preventDefault();
                var u = (document.getElementById('c1-preop-u').value || '').trim();
                var p = document.getElementById('c1-preop-p').value || '';
                if (useLanLogin) {
                    fetch(LOCAL_BASE + '/api/login', {
                        method: 'POST', mode: 'cors', credentials: 'omit',
                        headers: { 'Content-Type': 'application/json' },
                        body: JSON.stringify({ username: u, password: p })
                    })
                        .then(function (r) { return r.json().then(function (d) { return { ok: r.ok, d: d }; }); })
                        .then(function (res) {
                            if (!res.ok) {
                                var eb = document.getElementById('c1-preop-login-err');
                                eb.textContent = (res.d && res.d.error) || 'ავტორიზაცია ვერ მოხერხდა';
                                eb.hidden = false;
                                return;
                            }
                            setLanToken(res.d.token || '', res.d.view_key || '');
                            cachedPreview = null;
                            fetchPreview('');
                        })
                        .catch(function () {
                            var eb = document.getElementById('c1-preop-login-err');
                            eb.textContent = '1C ახლა მიუწვდომელია — სცადეთ მოგვიანებით';
                            eb.hidden = false;
                        });
                    return;
                }
                fetch('/api/1c/login/', {
                    method: 'POST',
                    credentials: 'same-origin',
                    headers: { 'Content-Type': 'application/json', 'X-CSRFToken': getCsrf() },
                    body: JSON.stringify({ username: u, password: p })
                })
                    .then(function (r) { return r.json().then(function (d) { return { ok: r.ok, status: r.status, d: d }; }); })
                    .then(function (res) {
                        if (!res.ok && (res.status === 502 || res.status === 503)) {
                            return fetch(LOCAL_BASE + '/api/login', {
                                method: 'POST', mode: 'cors', credentials: 'omit',
                                headers: { 'Content-Type': 'application/json' },
                                body: JSON.stringify({ username: u, password: p })
                            }).then(function (lr) { return lr.json().then(function (ld) { return { ok: lr.ok, lan: true, d: ld }; }); });
                        }
                        return res;
                    })
                    .then(function (res) {
                        if (!res.ok) {
                            var eb = document.getElementById('c1-preop-login-err');
                            eb.textContent = (res.d && res.d.error) || 'ავტორიზაცია ვერ მოხერხდა';
                            eb.hidden = false;
                            return;
                        }
                        if (res.lan && res.d) setLanToken(res.d.token || '', res.d.view_key || '');
                        cachedPreview = null;
                        fetchPreview('');
                    })
                    .catch(function () {
                        var eb = document.getElementById('c1-preop-login-err');
                        eb.textContent = '1C ახლა მიუწვდომელია — სცადეთ მოგვიანებით';
                        eb.hidden = false;
                    });
            });
        }
    }

    function renderCandidatePicker(data) {
        footEl.hidden = true;
        var reasonMap = {
            no_person_id: 'პაციენტს 11-ციფრიანი პირადი ნომერი არ აქვს მითითებული — სახელით ავტომატური მიბმა გამორთულია. გადაამოწმეთ და თავად აირჩიეთ პაციენტი:',
            person_id_not_found: 'მითითებული პირადი ნომრით 1C-ში პაციენტი ვერ მოიძებნა — აირჩიეთ სიიდან ან მოძებნეთ:',
            duplicate_person_id: 'ამ პირადი ნომრით 1C-ში რამდენიმე ბარათია — აირჩიეთ სწორი პაციენტი:',
            force_pick: 'აირჩიეთ პაციენტი 1C-ის კარტოთეკიდან:',
            manual_search: 'ძებნის შედეგები 1C-ში:'
        };
        var cands = data.candidates || [];
        var rowsHtml = cands.length
            ? cands.map(function (c) {
                return '<tr>' +
                    '<td><strong>' + esc(c.patient_name || '—') + '</strong></td>' +
                    '<td>' + esc(c.dob || '—') + '</td>' +
                    '<td>' + esc(c.card_number || '—') + '</td>' +
                    '<td class="text-end"><button type="button" class="x-btn sm primary js-c1-pick-cand" data-pkey="' + esc(c.patient_key) + '">არჩევა</button></td>' +
                    '</tr>';
            }).join('')
            : '<tr><td colspan="4" class="text-muted text-center py-3">კანდიდატები ვერ მოიძებნა — მოძებნეთ პირადი ნომრით, ბარათის №-ით ან გვარით.</td></tr>';

        bodyEl.innerHTML =
            '<div class="c1-preop-warn mb-2">' + esc(reasonMap[data.reason] || reasonMap.no_person_id) + '</div>' +
            '<div class="d-flex gap-2 mb-2">' +
            '  <input type="text" id="c1-cand-q" class="form-control" placeholder="ძებნა 1C-ში: 11-ციფრიანი პირადი №, ბარათის №, გვარი...">' +
            '  <button type="button" class="x-btn sm" id="c1-cand-search-btn">ძებნა</button>' +
            '</div>' +
            '<div class="table-responsive">' +
            '  <table class="c1-preop-table">' +
            '    <thead><tr><th>სახელი და გვარი</th><th>დაბადების თარიღი</th><th>ბარათის №</th><th></th></tr></thead>' +
            '    <tbody>' + rowsHtml + '</tbody>' +
            '  </table>' +
            '</div>';

        var sBtn = document.getElementById('c1-cand-search-btn');
        var sInp = document.getElementById('c1-cand-q');
        function doSearch() {
            var q = (sInp && sInp.value || '').trim();
            if (q) fetchPreview('?q=' + encodeURIComponent(q));
        }
        if (sBtn) sBtn.addEventListener('click', doSearch);
        if (sInp) sInp.addEventListener('keydown', function (e) { if (e.key === 'Enter') { e.preventDefault(); doSearch(); } });

        bodyEl.querySelectorAll('.js-c1-pick-cand').forEach(function (btn) {
            btn.addEventListener('click', function () {
                var pkey = btn.getAttribute('data-pkey') || '';
                btn.disabled = true;
                fetch(attachUrl, {
                    method: 'POST',
                    credentials: 'same-origin',
                    headers: { 'Content-Type': 'application/json', 'X-CSRFToken': getCsrf() },
                    body: JSON.stringify({ patient_key: pkey })
                })
                    .then(function (r) { return r.json(); })
                    .then(function (res) {
                        if (res && res.ok) {
                            cachedPreview = null;
                            fetchPreview('');
                        } else {
                            btn.disabled = false;
                        }
                    })
                    .catch(function () { btn.disabled = false; });
            });
        });
    }

    function updateApplyBtnState() {
        if (!applyBtn || !bodyEl) return;
        var checked = bodyEl.querySelectorAll('.js-c1-lab-cb:checked');
        applyBtn.disabled = checked.length === 0;
        if (footNote) {
            footNote.textContent = checked.length
                ? ('მონიშნულია ' + checked.length + ' ანალიზი შესავსებად')
                : 'მონიშნეთ მინიმუმ ერთი ველი';
        }
    }

    function renderLabsTable(data) {
        var pat = data.patient || {};
        activePatientKey = pat.patient_key || '';
        var rows = data.rows || [];
        var patMeta = [
            pat.patient_name ? '<strong>' + esc(pat.patient_name) + '</strong>' : '',
            pat.dob ? 'დაბ.: ' + esc(pat.dob) : '',
            pat.card_number ? 'ბარათი: № ' + esc(pat.card_number) : ''
        ].filter(Boolean).join(' · ');

        var trs = rows.map(function (r) {
            var valCell = '—';
            if (r.found) {
                if (r.unit_unknown) {
                    valCell = '<div><strong>' + esc(r.raw_display) + '</strong>' +
                        (r.date_ka ? ' <span class="text-muted small">(' + esc(r.date_ka) + ')</span>' : '') +
                        '</div><div class="c1-badge-err">' + esc(r.status_note) + '</div>';
                } else {
                    var sameDisp = r.raw_display.toLowerCase() === r.converted_display.toLowerCase();
                    valCell = '<div><strong>' + esc(r.converted_display) + '</strong>' +
                        (!sameDisp ? ' <span class="text-muted small">(1C: ' + esc(r.raw_display) + ')</span>' : '') +
                        ' · <span class="c1-date-pill">' + esc(r.date_ka) + '</span>' +
                        (r.is_stale ? ' <span class="c1-badge-stale">' + esc(r.status_note) + '</span>' : '') +
                        '</div>';
                }
            } else {
                valCell = '<span class="text-muted small">1C-ში არ მოიძებნა</span>';
            }

            var curCell = r.has_current
                ? '<span class="c1-cur-filled">' + esc(r.current_display) + '</span>'
                : '<span class="text-muted">ცარიელი</span>';

            var cbCell = r.can_tick
                ? '<input type="checkbox" class="js-c1-lab-cb" value="' + esc(r.field) + '"' + (r.pre_ticked ? ' checked' : '') + '>'
                : '<input type="checkbox" disabled>';

            return '<tr class="' + (r.is_stale ? 'is-stale' : '') + '">' +
                '<td><strong>' + esc(r.label) + '</strong></td>' +
                '<td>' + valCell + '</td>' +
                '<td>' + curCell + '</td>' +
                '<td class="text-center">' + cbCell + '</td>' +
                '</tr>';
        }).join('');

        bodyEl.innerHTML =
            '<div class="c1-preop-patbar mb-2">' +
            '  <div>1C პაციენტი: ' + patMeta + '</div>' +
            '  <button type="button" class="x-btn sm" id="c1-switch-pat-btn">სხვა პაციენტი</button>' +
            '</div>' +
            '<div class="table-responsive">' +
            '  <table class="c1-preop-table">' +
            '    <thead><tr><th>ველი</th><th>1C მნიშვნელობა · ერთეული · თარიღი</th><th>ამჟამად ფორმაში</th><th class="text-center">☑</th></tr></thead>' +
            '    <tbody>' + trs + '</tbody>' +
            '  </table>' +
            '</div>' +
            '<div id="c1-preop-apply-err" class="c1-preop-err mt-2" hidden></div>';

        footEl.hidden = false;
        updateApplyBtnState();

        bodyEl.querySelectorAll('.js-c1-lab-cb').forEach(function (cb) {
            cb.addEventListener('change', updateApplyBtnState);
        });
        var swBtn = document.getElementById('c1-switch-pat-btn');
        if (swBtn) swBtn.addEventListener('click', function () { fetchPreview('?pick=1'); });
    }

    function renderPreviewData(data) {
        if (!data) {
            bodyEl.innerHTML = '<div class="c1-preop-calm">1C ახლა მიუწვდომელია — სცადეთ მოგვიანებით</div>';
            return;
        }
        if (data.unauthenticated) {
            renderLoginPrompt(data.message, Boolean(data.use_lan_login));
            return;
        }
        if (data.unavailable || !data.ok) {
            footEl.hidden = true;
            bodyEl.innerHTML = '<div class="c1-preop-calm">' + esc(data.message || '1C ახლა მიუწვდომელია — სცადეთ მოგვიანებით') + '</div>';
            return;
        }
        if (!data.matched) {
            renderCandidatePicker(data);
            return;
        }
        renderLabsTable(data);
    }

    if (applyBtn) {
        applyBtn.addEventListener('click', function () {
            var fields = Array.prototype.map.call(
                bodyEl.querySelectorAll('.js-c1-lab-cb:checked'),
                function (cb) { return cb.value; }
            );
            if (!fields.length) return;
            applyBtn.disabled = true;
            var postBody = { fields: fields, patient_key: activePatientKey };
            if (bridgeLatest) postBody.bridge_latest = bridgeLatest;
            fetch(applyUrl, {
                method: 'POST',
                credentials: 'same-origin',
                headers: { 'Content-Type': 'application/json', 'X-CSRFToken': getCsrf() },
                body: JSON.stringify(postBody)
            })
                .then(function (r) { return r.json().then(function (d) { return { ok: r.ok, d: d }; }); })
                .then(function (res) {
                    if (!res.ok || !res.d || !res.d.ok) {
                        var eb = document.getElementById('c1-preop-apply-err');
                        if (eb) {
                            eb.textContent = (res.d && (res.d.error || res.d.message)) || '1C ახლა მიუწვდომელია — სცადეთ მოგვიანებით';
                            eb.hidden = false;
                        }
                        applyBtn.disabled = false;
                        return;
                    }
                    var isNewUi = Boolean(document.getElementById('nw-patient-root'));
                    var base = window.location.pathname;
                    window.location.href = isNewUi ? (base + '#nw-vitals-card') : (base + '?tab=s1');
                    if (isNewUi) window.location.reload();
                })
                .catch(function () {
                    var eb = document.getElementById('c1-preop-apply-err');
                    if (eb) {
                        eb.textContent = '1C ახლა მიუწვდომელია — სცადეთ მოგვიანებით';
                        eb.hidden = false;
                    }
                    applyBtn.disabled = false;
                });
        });
    }

    document.querySelectorAll('.js-open-preop-c1-labs').forEach(function (btn) {
        btn.addEventListener('click', openModal);
    });
    if (closeBtn) closeBtn.addEventListener('click', closeModal);
    if (cancelBtn) cancelBtn.addEventListener('click', closeModal);
    if (modal) {
        modal.addEventListener('click', function (e) {
            if (e.target === modal) closeModal();
        });
    }

    renderProvenanceBadges();

    // Async post-load check when patient has 11-digit personal number (never blocks rendering, never writes silently)
    if (!isInactive && banner && (personId.length === 11 || hasC1Key)) {
        setTimeout(function () {
            fetch(previewUrl, {
                method: 'GET',
                credentials: 'same-origin',
                headers: { 'Accept': 'application/json', 'X-Requested-With': 'XMLHttpRequest' }
            })
                .then(function (r) { return r.json().catch(function () { return null; }); })
                .then(function (data) {
                    if (data && (data.disabled || data.unavailable) && data.bridge_context && getLanToken()) {
                        return tryLocalBridgePreview(data.bridge_context, '', true);
                    }
                    return data;
                })
                .then(function (data) {
                    if (!data || !data.ok || !data.matched || !data.found_count) return;
                    cachedPreview = data;
                    if (data.fresh_empty_count > 0 || !data.already_imported) {
                        banner.innerHTML =
                            '<span><strong>1C-ში ნაპოვნია ' + Number(data.found_count) + ' ანალიზი — გადახედეთ</strong></span>' +
                            '<button type="button" class="x-btn sm primary" id="btn-banner-open-c1">გადახედეთ</button>';
                        banner.hidden = false;
                        var bBtn = document.getElementById('btn-banner-open-c1');
                        if (bBtn) bBtn.addEventListener('click', openModal);
                    }
                })
                .catch(function () {});
        }, 120);
    }
})();
