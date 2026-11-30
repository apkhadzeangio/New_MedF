/* =====================================================================
   1C Localhost Bridge for ramaz.ge (New_MedF)
   - Talks ONLY to the doctor's local 1C Thin Client at 127.0.0.1:8787
   - Silently stays invisible when the local 1C bridge is not running
   - Never sends 1C credentials to ramaz.ge; passwords are never persisted
   ===================================================================== */
(function () {
    'use strict';

    var LOCAL_BASE = 'http://127.0.0.1:8787';
    var TOKEN_KEY = 'c1_bridge_token';
    var VIEW_KEY = 'c1_bridge_vk';
    var USER_KEY = 'c1_bridge_user';

    function getCsrfToken() {
        var inp = document.querySelector('input[name="csrfmiddlewaretoken"]');
        if (inp && inp.value) return inp.value;
        var m = document.cookie.match(/(?:^|;\s*)csrftoken=([^;]+)/);
        return m ? decodeURIComponent(m[1]) : '';
    }

    function getToken() {
        try { return window.localStorage.getItem(TOKEN_KEY) || ''; } catch (e) { return ''; }
    }
    function setToken(tok) {
        try {
            if (tok) window.localStorage.setItem(TOKEN_KEY, tok);
            else window.localStorage.removeItem(TOKEN_KEY);
        } catch (e) {}
    }
    function getViewKey() {
        try { return window.localStorage.getItem(VIEW_KEY) || ''; } catch (e) { return ''; }
    }
    function setViewKey(vk) {
        try {
            if (vk) window.localStorage.setItem(VIEW_KEY, vk);
            else window.localStorage.removeItem(VIEW_KEY);
        } catch (e) {}
    }
    function getSavedUser() {
        try { return window.localStorage.getItem(USER_KEY) || ''; } catch (e) { return ''; }
    }
    function setSavedUser(u) {
        try {
            if (u) window.localStorage.setItem(USER_KEY, u);
            else window.localStorage.removeItem(USER_KEY);
        } catch (e) {}
    }

    function flashEl(el) {
        if (!el) return;
        el.classList.remove('c1b-flash');
        void el.offsetWidth;
        el.classList.add('c1b-flash');
    }

    function dispatchChange(el) {
        try {
            el.dispatchEvent(new Event('input', { bubbles: true }));
            el.dispatchEvent(new Event('change', { bubbles: true }));
        } catch (e) {}
        if (window.jQuery) {
            try { window.jQuery(el).trigger('input').trigger('change'); } catch (e) {}
        }
    }

    function setInputValue(el, value, opts) {
        if (!el) return false;
        var val = (value === null || value === undefined) ? '' : String(value).trim();
        if (!val) return false;
        if (opts && opts.onlyIfEmpty && String(el.value || '').trim()) return false;
        if (el.maxLength && el.maxLength > 0 && val.length > el.maxLength) {
            val = val.slice(0, el.maxLength);
        }
        el.value = val;
        dispatchChange(el);
        flashEl(el);
        return true;
    }

    function setRadioValue(container, name, value) {
        if (!container || !value) return false;
        var target = container.querySelector('input[type="radio"][name="' + name + '"][value="' + value + '"]');
        if (!target) return false;
        target.checked = true;
        dispatchChange(target);
        flashEl(target.closest('label') || target);
        return true;
    }

    function tokenizeName(s) {
        return String(s || '')
            .toLowerCase()
            .replace(/[^\p{L}\p{N}]+/gu, ' ')
            .trim()
            .split(/\s+/)
            .filter(function (w) { return w.length >= 2; });
    }

    function selectDoctorFuzzy(selectEl, doctorName) {
        if (!selectEl || !doctorName) return false;
        var dTokens = tokenizeName(doctorName);
        if (!dTokens.length) return false;
        var surname = dTokens[0];
        var bestOpt = null;
        var bestScore = 0;

        for (var i = 0; i < selectEl.options.length; i++) {
            var opt = selectEl.options[i];
            if (!opt.value) continue;
            var oTokens = tokenizeName(opt.textContent || '');
            if (!oTokens.length) continue;

            var score = 0;
            for (var a = 0; a < dTokens.length; a++) {
                var dt = dTokens[a];
                for (var b = 0; b < oTokens.length; b++) {
                    var ot = oTokens[b];
                    if (dt === ot) {
                        score += (dt === surname ? 25 : 15);
                    } else if (dt.length >= 5 && ot.length >= 5 && (dt.indexOf(ot) === 0 || ot.indexOf(dt) === 0)) {
                        score += (dt === surname ? 18 : 10);
                    }
                }
            }
            if (score > bestScore) {
                bestScore = score;
                bestOpt = opt;
            }
        }

        if (bestOpt && bestScore >= 15) {
            selectEl.value = bestOpt.value;
            dispatchChange(selectEl);
            flashEl(selectEl);
            return true;
        }
        return false;
    }

    function setNivField(id, value) {
        var el = document.getElementById(id);
        var ok = setInputValue(el, value);
        if (ok) {
            var hidden = document.getElementById('form-' + id);
            if (hidden && el) hidden.value = el.value;
        }
        return ok;
    }

    /* ------------------------------------------------------------------ */
    /* Supported ramaz.ge patient-entry forms                              */
    /* ------------------------------------------------------------------ */
    function detectForm() {
        // 1. Prescription sheet (Form NIV-300-9/a)
        var nivForm = document.getElementById('niv-cover-template');
        var rxCards = document.querySelector('.rx-cards');
        if (nivForm && rxCards && rxCards.parentNode) {
            return {
                id: 'niv',
                showLabs: true,
                showDoppler: true,
                mount: function (bar) { rxCards.parentNode.insertBefore(bar, rxCards); },
                getCurrentPatient: function () {
                    var cn = document.getElementById('card_number');
                    var pn = document.getElementById('patient_name');
                    var pi = document.getElementById('person_id');
                    return {
                        person_id: pi ? pi.value.trim() : '',
                        card_number: cn ? cn.value.trim() : '',
                        patient_name: pn ? pn.value.trim() : ''
                    };
                },
                fill: function (p) {
                    var n = 0;
                    if (setNivField('patient_name', p.patient_name)) n++;
                    if (setNivField('dob', p.dob)) n++;
                    if (setNivField('person_id', p.person_id)) n++;
                    if (setNivField('doe', p.doe)) n++;
                    if (setNivField('card_number', p.card_number)) n++;
                    if (setNivField('department', p.department)) n++;
                    if (setNivField('chamber_number', p.bed_short || p.ward)) n++;
                    if (setNivField('diagnosis', p.diagnosis)) n++;
                    return n;
                }
            };
        }

        // 2. Blood order
        var bloodForm = document.getElementById('blood-form');
        if (bloodForm && bloodForm.parentNode) {
            return {
                id: 'blood',
                showLabs: true,
                mount: function (bar) { bloodForm.parentNode.insertBefore(bar, bloodForm); },
                getCurrentPatient: function () {
                    var cn = document.getElementById('id_card_number');
                    var pn = document.getElementById('id_patient_name');
                    var pi = document.getElementById('id_person_id');
                    return {
                        person_id: pi ? pi.value.trim() : '',
                        card_number: cn ? cn.value.trim() : '',
                        patient_name: pn ? pn.value.trim() : ''
                    };
                },
                fill: function (p) {
                    var n = 0;
                    if (setInputValue(document.getElementById('id_patient_name'), p.patient_name)) n++;
                    if (setInputValue(document.getElementById('id_person_id'), p.person_id)) n++;
                    if (setInputValue(document.getElementById('id_dob'), p.dob)) n++;
                    if (setInputValue(document.getElementById('id_blood_group'), p.blood_group)) n++;
                    if (setInputValue(document.getElementById('id_card_number'), p.card_number)) n++;
                    if (setInputValue(document.getElementById('id_phone'), p.phone)) n++;
                    if (setInputValue(document.getElementById('id_diagnosis'), p.diagnosis)) n++;
                    if (setInputValue(document.getElementById('id_sender'), p.department)) n++;
                    if (setInputValue(document.getElementById('id_doctor'), p.attending_doctor)) n++;
                    return n;
                }
            };
        }

        // 3. Board patient add/edit
        var boardForm = document.querySelector('form.pf-card');
        if (boardForm && boardForm.parentNode) {
            return {
                id: 'board',
                mount: function (bar) { boardForm.parentNode.insertBefore(bar, boardForm); },
                fill: function (p) {
                    var n = 0;
                    if (setInputValue(boardForm.querySelector('input[name="name"]'), p.patient_name)) n++;
                    if (setInputValue(boardForm.querySelector('input[name="bed"]'), p.bed_short || p.ward)) n++;
                    if (setInputValue(boardForm.querySelector('input[name="diagnosis"]'), p.diagnosis)) n++;
                    if (selectDoctorFuzzy(boardForm.querySelector('select[name="doctor"]'), p.attending_doctor)) n++;
                    var dept = String(p.department || '').toLowerCase();
                    if (dept.indexOf('ინტენსიურ') !== -1 || dept.indexOf('რეანიმ') !== -1) {
                        if (setRadioValue(boardForm, 'unit', 'icu')) n++;
                    }
                    return n;
                }
            };
        }

        // 4. Vascular Case create/edit
        var caseForm = document.querySelector('form.cs-form');
        if (caseForm && caseForm.parentNode) {
            return {
                id: 'cases',
                showLabs: true,
                showDoppler: true,
                mount: function (bar) { caseForm.parentNode.insertBefore(bar, caseForm); },
                getCurrentPatient: function () {
                    var pn = caseForm.querySelector('input[name="patient_name"]');
                    return { card_number: '', patient_name: pn ? pn.value.trim() : '' };
                },
                fill: function (p) {
                    var n = 0;
                    if (setInputValue(caseForm.querySelector('input[name="patient_name"]'), p.patient_name)) n++;
                    if (p.age !== null && p.age !== undefined && setInputValue(caseForm.querySelector('input[name="age"]'), String(p.age))) n++;
                    if (setRadioValue(caseForm, 'sex', p.sex)) n++;
                    if (setInputValue(caseForm.querySelector('textarea[name="diagnosis"]'), p.diagnosis)) n++;
                    if (setInputValue(caseForm.querySelector('textarea[name="comorbidities"]'), p.comorbidities)) n++;
                    if (setInputValue(caseForm.querySelector('textarea[name="past_history"]'), p.past_history)) n++;
                    if (setInputValue(caseForm.querySelector('textarea[name="history"]'), p.complaints)) n++;
                    if (setInputValue(caseForm.querySelector('textarea[name="findings"]'), p.lab_summary)) n++;
                    if (selectDoctorFuzzy(caseForm.querySelector('select[name="doctor"]'), p.attending_doctor)) n++;
                    return n;
                }
            };
        }

        // 5. Pre-op patient registration
        var preopForm = document.getElementById('nw-register-form');
        if (preopForm && preopForm.parentNode) {
            return {
                id: 'preop',
                mount: function (bar) { preopForm.parentNode.insertBefore(bar, preopForm); },
                fill: function (p) {
                    var n = 0;
                    if (setInputValue(document.getElementById('reg-name'), p.patient_name)) n++;
                    if (setInputValue(document.getElementById('reg-phone'), p.phone)) n++;
                    if (p.age !== null && p.age !== undefined && setInputValue(document.getElementById('reg-age'), String(p.age))) n++;
                    if (setRadioValue(preopForm, 'sex', p.sex)) n++;
                    if (selectDoctorFuzzy(document.getElementById('reg-surgeon'), p.attending_doctor)) n++;
                    return n;
                }
            };
        }

        // 6. Informed consent sheet
        var csPatient = document.getElementById('cs-patient');
        var csTools = document.querySelector('.cs-tools-wrap');
        if (csPatient && csTools) {
            return {
                id: 'consent',
                mount: function (bar) { csTools.appendChild(bar); },
                fill: function (p) {
                    var n = 0;
                    if (setInputValue(csPatient, p.patient_name)) n++;
                    if (setInputValue(document.getElementById('cs-doctor'), p.attending_doctor)) n++;
                    return n;
                }
            };
        }

        // 7. On-duty doctor's note
        var dutyForm = document.getElementById('duty-form');
        var dutyPatient = document.getElementById('duty-patient');
        if (dutyForm && dutyPatient && dutyForm.parentNode) {
            return {
                id: 'duty',
                mount: function (bar) { dutyForm.parentNode.insertBefore(bar, dutyForm); },
                fill: function (p) {
                    var label = p.patient_name || '';
                    if (label && p.card_number) label += ' (№ ' + p.card_number + ')';
                    return setInputValue(dutyPatient, label) ? 1 : 0;
                }
            };
        }

        // 8. Case detail page — Doppler section: 1C Doppler dynamics + import into the case
        var caseCtx = document.getElementById('c1-case-doppler');
        if (caseCtx && caseCtx.parentNode) {
            return {
                id: 'case_detail',
                showLabs: true,
                showDoppler: true,
                noFill: true,
                defaultMode: 'doppler',
                importUrl: caseCtx.getAttribute('data-import-url') || '',
                mount: function (bar) { caseCtx.parentNode.insertBefore(bar, caseCtx); },
                getCurrentPatient: function () {
                    return { card_number: '', patient_name: (caseCtx.getAttribute('data-patient-name') || '').trim() };
                },
                fill: function () { return 0; }
            };
        }

        return null;
    }

    /* ------------------------------------------------------------------ */
    /* Transport adapters: direct ramaz.ge /api/1c/ OR local 127.0.0.1    */
    /* ------------------------------------------------------------------ */
    function timedFetch(url, fetchOpts, timeoutMs) {
        var controller = typeof AbortController !== 'undefined' ? new AbortController() : null;
        var timer = null;
        if (controller && timeoutMs) {
            timer = setTimeout(function () { controller.abort(); }, timeoutMs);
        }
        var opts = Object.assign({}, fetchOpts, { signal: controller ? controller.signal : undefined });
        return fetch(url, opts).then(function (resp) {
            if (timer) clearTimeout(timer);
            return resp.json().catch(function () { return {}; }).then(function (data) {
                return { ok: resp.ok, status: resp.status, data: data };
            });
        }, function (err) {
            if (timer) clearTimeout(timer);
            throw err;
        });
    }

    function createServerApi() {
        return {
            kind: 'server',
            loginNote: '1C-ის ანგარიში დაშიფრული სახით გამოიყენება მხოლოდ მიმდინარე სესიაში წასაკითხად.',
            ping: function () {
                return timedFetch('/api/1c/ping/?probe=1', { method: 'GET', credentials: 'same-origin' }, 6000);
            },
            login: function (username, password) {
                return timedFetch('/api/1c/login/', {
                    method: 'POST',
                    credentials: 'same-origin',
                    headers: { 'Content-Type': 'application/json', 'X-CSRFToken': getCsrfToken() },
                    body: JSON.stringify({ username: username, password: password })
                }, 20000);
            },
            logout: function () {
                return timedFetch('/api/1c/logout/', {
                    method: 'POST',
                    credentials: 'same-origin',
                    headers: { 'X-CSRFToken': getCsrfToken() }
                }, 5000);
            },
            search: function (q) {
                return timedFetch('/api/1c/search/?q=' + encodeURIComponent(q || ''), {
                    method: 'GET',
                    credentials: 'same-origin'
                }, 20000);
            },
            patient: function (patientKey, cardKey) {
                var url = '/api/1c/patient/?patient_key=' + encodeURIComponent(patientKey || '');
                if (cardKey) url += '&card_key=' + encodeURIComponent(cardKey);
                return timedFetch(url, { method: 'GET', credentials: 'same-origin' }, 25000);
            },
            labs: function (params) {
                var q = [];
                if (params.patient_key) q.push('patient_key=' + encodeURIComponent(params.patient_key));
                if (params.card_key) q.push('card_key=' + encodeURIComponent(params.card_key));
                if (params.card_number) q.push('card_number=' + encodeURIComponent(params.card_number));
                if (params.patient_name) q.push('patient_name=' + encodeURIComponent(params.patient_name));
                if (params.person_id) q.push('person_id=' + encodeURIComponent(params.person_id));
                return timedFetch('/api/1c/labs/?' + q.join('&'), { method: 'GET', credentials: 'same-origin' }, 30000);
            },
            dopplers: function (params) {
                var q = [];
                if (params.patient_key) q.push('patient_key=' + encodeURIComponent(params.patient_key));
                if (params.card_number) q.push('card_number=' + encodeURIComponent(params.card_number));
                if (params.patient_name) q.push('patient_name=' + encodeURIComponent(params.patient_name));
                if (params.person_id) q.push('person_id=' + encodeURIComponent(params.person_id));
                return timedFetch('/api/1c/dopplers/?' + q.join('&'), { method: 'GET', credentials: 'same-origin' }, 110000);
            },
            fileUrl: function (versionKey) {
                return '/api/1c/file/?version_key=' + encodeURIComponent(versionKey || '');
            },
            docUrl: function (docKey, title) {
                return '/api/1c/doc/?doc_key=' + encodeURIComponent(docKey || '') + (title ? '&title=' + encodeURIComponent(title) : '');
            }
        };
    }

    function createLocalApi() {
        function localReq(path, opts) {
            opts = opts || {};
            var headers = opts.headers ? Object.assign({}, opts.headers) : {};
            var tok = getToken();
            if (tok && !opts.noAuth) headers['X-Session-Token'] = tok;
            return timedFetch(LOCAL_BASE + path, {
                method: opts.method || 'GET',
                headers: headers,
                body: opts.body,
                credentials: 'omit',
                mode: 'cors'
            }, opts.timeoutMs || 15000);
        }
        return {
            kind: 'local',
            loginNote: 'კავშირი კლინიკის ლოკალურ LAN ხიდთან (127.0.0.1:8787 → 10.10.1.180). პაროლი ramaz.ge-ზე არ ინახება.',
            ping: function () {
                return localReq('/api/bridge/ping', { timeoutMs: 3000 });
            },
            login: function (username, password) {
                return localReq('/api/login', {
                    method: 'POST',
                    noAuth: true,
                    headers: { 'Content-Type': 'application/json' },
                    body: JSON.stringify({ username: username, password: password }),
                    timeoutMs: 15000
                }).then(function (res) {
                    if (res.ok && res.data && res.data.token) {
                        setToken(res.data.token);
                        if (res.data.view_key) setViewKey(res.data.view_key);
                    }
                    return res;
                });
            },
            logout: function () {
                var p = localReq('/api/logout', { method: 'POST', timeoutMs: 4000 });
                setToken('');
                setViewKey('');
                return p;
            },
            search: function (q) {
                return localReq('/api/bridge/search?q=' + encodeURIComponent(q || ''), { timeoutMs: 12000 });
            },
            patient: function (patientKey, cardKey) {
                var url = '/api/bridge/patient?patient_key=' + encodeURIComponent(patientKey || '');
                if (cardKey) url += '&card_key=' + encodeURIComponent(cardKey);
                return localReq(url, { timeoutMs: 20000 });
            },
            labs: function (params) {
                var q = [];
                if (params.patient_key) q.push('patient_key=' + encodeURIComponent(params.patient_key));
                if (params.card_key) q.push('card_key=' + encodeURIComponent(params.card_key));
                if (params.card_number) q.push('card_number=' + encodeURIComponent(params.card_number));
                if (params.patient_name) q.push('patient_name=' + encodeURIComponent(params.patient_name));
                if (params.person_id) q.push('person_id=' + encodeURIComponent(params.person_id));
                return localReq('/api/bridge/labs?' + q.join('&'), { timeoutMs: 30000 });
            },
            dopplers: function (params) {
                var q = [];
                if (params.patient_key) q.push('patient_key=' + encodeURIComponent(params.patient_key));
                if (params.card_number) q.push('card_number=' + encodeURIComponent(params.card_number));
                if (params.patient_name) q.push('patient_name=' + encodeURIComponent(params.patient_name));
                if (params.person_id) q.push('person_id=' + encodeURIComponent(params.person_id));
                return localReq('/api/bridge/dopplers?' + q.join('&'), { timeoutMs: 110000 });
            },
            fileUrl: function (versionKey) {
                return LOCAL_BASE + '/api/bridge/file?version_key=' + encodeURIComponent(versionKey || '') + '&vk=' + encodeURIComponent(getViewKey());
            },
            docUrl: function (docKey, title) {
                return LOCAL_BASE + '/api/bridge/doc?doc_key=' + encodeURIComponent(docKey || '') + (title ? '&title=' + encodeURIComponent(title) : '') + '&vk=' + encodeURIComponent(getViewKey());
            }
        };
    }

    /* ------------------------------------------------------------------ */
    /* UI Builder & Controller                                             */
    /* ------------------------------------------------------------------ */
    function el(tag, cls, text) {
        var node = document.createElement(tag);
        if (cls) node.className = cls;
        if (text !== undefined && text !== null) node.textContent = String(text);
        return node;
    }

    function createSearchIcon() {
        var ns = 'http://www.w3.org/2000/svg';
        var svg = document.createElementNS(ns, 'svg');
        svg.setAttribute('width', '16');
        svg.setAttribute('height', '16');
        svg.setAttribute('viewBox', '0 0 24 24');
        svg.setAttribute('fill', 'none');
        svg.setAttribute('stroke', 'currentColor');
        svg.setAttribute('stroke-width', '2.2');
        svg.setAttribute('aria-hidden', 'true');
        svg.setAttribute('class', 'c1b-search-icon');
        var c = document.createElementNS(ns, 'circle');
        c.setAttribute('cx', '11'); c.setAttribute('cy', '11'); c.setAttribute('r', '7');
        var p = document.createElementNS(ns, 'path');
        p.setAttribute('d', 'M20 20l-3.5-3.5');
        svg.appendChild(c); svg.appendChild(p);
        return svg;
    }

    function createChartIcon() {
        var ns = 'http://www.w3.org/2000/svg';
        var svg = document.createElementNS(ns, 'svg');
        svg.setAttribute('width', '15');
        svg.setAttribute('height', '15');
        svg.setAttribute('viewBox', '0 0 24 24');
        svg.setAttribute('fill', 'none');
        svg.setAttribute('stroke', 'currentColor');
        svg.setAttribute('stroke-width', '2.2');
        svg.setAttribute('aria-hidden', 'true');
        var path = document.createElementNS(ns, 'path');
        path.setAttribute('d', 'M3 12h4l3-7 4 14 3-7h4');
        svg.appendChild(path);
        return svg;
    }

    function createSparkline(cells) {
        var pts = [];
        for (var i = 0; i < cells.length; i++) {
            if (cells[i] && cells[i].num !== null && cells[i].num !== undefined) {
                pts.push({ v: cells[i].num, flag: cells[i].flag || '' });
            }
        }
        if (pts.length < 2) return null;
        var min = pts[0].v, max = pts[0].v;
        for (var j = 1; j < pts.length; j++) {
            if (pts[j].v < min) min = pts[j].v;
            if (pts[j].v > max) max = pts[j].v;
        }
        var w = 54, h = 18, pad = 3;
        var span = (max - min) || 1;
        var coords = pts.map(function (pt, idx) {
            var x = pad + (idx * (w - pad * 2)) / (pts.length - 1);
            var y = (max === min) ? (h / 2) : (h - pad - ((pt.v - min) / span) * (h - pad * 2));
            return { x: Number(x.toFixed(1)), y: Number(y.toFixed(1)), flag: pt.flag };
        });

        var ns = 'http://www.w3.org/2000/svg';
        var svg = document.createElementNS(ns, 'svg');
        svg.setAttribute('width', String(w));
        svg.setAttribute('height', String(h));
        svg.setAttribute('viewBox', '0 0 ' + w + ' ' + h);
        svg.setAttribute('class', 'c1b-spark');
        svg.setAttribute('aria-hidden', 'true');

        var poly = document.createElementNS(ns, 'polyline');
        poly.setAttribute('fill', 'none');
        poly.setAttribute('stroke', '#64748B');
        poly.setAttribute('stroke-width', '1.6');
        poly.setAttribute('stroke-linecap', 'round');
        poly.setAttribute('stroke-linejoin', 'round');
        poly.setAttribute('points', coords.map(function (c) { return c.x + ',' + c.y; }).join(' '));
        svg.appendChild(poly);

        coords.forEach(function (c, idx) {
            var dot = document.createElementNS(ns, 'circle');
            dot.setAttribute('cx', String(c.x));
            dot.setAttribute('cy', String(c.y));
            dot.setAttribute('r', idx === coords.length - 1 ? '2.7' : '2');
            var fill = c.flag === 'H' ? '#D92D20' : (c.flag === 'L' ? '#0284C7' : '#1F8A5B');
            dot.setAttribute('fill', fill);
            svg.appendChild(dot);
        });
        return svg;
    }

    function formatDelta(n) {
        var r = Math.round(n * 100) / 100;
        return (r > 0 ? '+' : '') + String(r);
    }

    function buildLabCopyText(panel, data) {
        var lines = [];
        var hdr = (data.patient_name || '') + (data.card_number ? ' (№ ' + data.card_number + ')' : '');
        lines.push((hdr ? hdr + ' — ' : '') + panel.label);
        panel.rows.forEach(function (row) {
            var vals = [];
            for (var i = 0; i < row.cells.length; i++) {
                var c = row.cells[i];
                if (c) {
                    var dt = panel.columns[i] ? panel.columns[i].date_short : '';
                    vals.push(dt + ': ' + c.value + (c.flag ? ' ' + c.flag : ''));
                }
            }
            if (!vals.length) return;
            var tr = '';
            if (row.trend) {
                var arrow = row.trend.direction === 'up' ? '↑' : (row.trend.direction === 'down' ? '↓' : '→');
                tr = ' [' + arrow + ' ' + formatDelta(row.trend.delta) + ']';
            }
            lines.push(row.name + (row.unit ? ' (' + row.unit + ')' : '') + ': ' + vals.join(' → ') + tr);
        });
        return lines.join('\n');
    }

    function mountBridge(target, api, initialPing) {
        var bar = el('div', 'c1b-bar d-print-none');
        bar.setAttribute('role', 'region');
        bar.setAttribute('aria-label', '1C ბაზიდან პაციენტის შევსება');

        var row = el('div', 'c1b-row');
        var badge = el('span', 'c1b-badge');
        badge.appendChild(el('span', 'c1b-dot'));
        var badgeText = el('span', '', '1C ბაზა');
        badge.appendChild(badgeText);
        row.appendChild(badge);

        // Search area (shown when authenticated)
        var searchWrap = el('div', 'c1b-search-wrap');
        var searchBox = el('div', 'c1b-search-box');
        searchBox.appendChild(createSearchIcon());
        var searchInput = document.createElement('input');
        searchInput.type = 'text';
        searchInput.className = 'c1b-input';
        searchInput.autocomplete = 'off';
        searchInput.spellcheck = false;
        searchInput.placeholder = '1C პაციენტის ძებნა — პირადი №, სახელი, გვარი ან ბარათის №...';
        searchInput.setAttribute('aria-label', '1C პაციენტის ძებნა');
        var clearBtn = el('button', 'c1b-clear', '×');
        clearBtn.type = 'button';
        clearBtn.hidden = true;
        clearBtn.title = 'გასუფთავება';
        searchBox.appendChild(searchInput);
        searchBox.appendChild(clearBtn);
        var menu = el('div', 'c1b-menu');
        menu.hidden = true;
        searchWrap.appendChild(searchBox);
        searchWrap.appendChild(menu);
        row.appendChild(searchWrap);

        // Status + action buttons
        var statusEl = el('span', 'c1b-status', '');
        row.appendChild(statusEl);

        var actions = el('div', 'c1b-actions');
        var labsBtn = el('button', 'c1b-btn labs-toggle');
        labsBtn.type = 'button';
        labsBtn.appendChild(createChartIcon());
        labsBtn.appendChild(el('span', '', 'ანალიზების დინამიკა'));
        labsBtn.hidden = true;
        var dopBtn = el('button', 'c1b-btn labs-toggle');
        dopBtn.type = 'button';
        dopBtn.appendChild(createChartIcon());
        dopBtn.appendChild(el('span', '', 'დოპლერების დინამიკა'));
        dopBtn.hidden = true;
        var connectBtn = el('button', 'c1b-btn primary', '1C-ში შესვლა');
        connectBtn.type = 'button';
        var logoutBtn = el('button', 'c1b-btn subtle', '1C გასვლა');
        logoutBtn.type = 'button';
        if (target.showLabs && api.labs) actions.appendChild(labsBtn);
        if (target.showDoppler && api.dopplers) actions.appendChild(dopBtn);
        actions.appendChild(connectBtn);
        actions.appendChild(logoutBtn);
        row.appendChild(actions);

        bar.appendChild(row);

        // Inline 1C login strip (div to avoid nested <form> edge cases)
        var loginForm = el('div', 'c1b-login-form');
        loginForm.hidden = true;
        var userInput = document.createElement('input');
        userInput.type = 'text';
        userInput.className = 'c1b-login-input';
        userInput.placeholder = '1C მომხმარებელი';
        userInput.autocomplete = 'username';
        userInput.value = getSavedUser();
        var passInput = document.createElement('input');
        passInput.type = 'password';
        passInput.className = 'c1b-login-input';
        passInput.placeholder = '1C პაროლი';
        passInput.autocomplete = 'current-password';
        var submitBtn = el('button', 'c1b-btn primary', 'დაკავშირება');
        submitBtn.type = 'button';
        var cancelBtn = el('button', 'c1b-btn subtle', 'დახურვა');
        cancelBtn.type = 'button';
        var loginErr = el('div', 'c1b-login-err', '');
        loginErr.hidden = true;
        var loginNote = el('div', 'c1b-login-note', api.loginNote);
        loginForm.appendChild(userInput);
        loginForm.appendChild(passInput);
        loginForm.appendChild(submitBtn);
        loginForm.appendChild(cancelBtn);
        loginForm.appendChild(loginErr);
        loginForm.appendChild(loginNote);
        bar.appendChild(loginForm);

        // Collapsible Lab Dynamics panel (strictly d-print-none via parent .c1b-bar)
        var labsPanel = el('div', 'c1b-labs-panel');
        labsPanel.hidden = true;
        var labsHead = el('div', 'c1b-labs-head');
        var labsTitle = el('div', 'c1b-labs-title');
        var labsTitleTxt = el('span', '', 'ანალიზების დინამიკა');
        var labsCount = el('span', 'c1b-labs-count', '');
        labsTitle.appendChild(labsTitleTxt);
        labsTitle.appendChild(labsCount);
        labsHead.appendChild(labsTitle);

        var labsTools = el('div', 'c1b-labs-tools');
        var labsFilter = document.createElement('input');
        labsFilter.type = 'text';
        labsFilter.className = 'c1b-labs-filter';
        labsFilter.placeholder = 'მაჩვენებლის ძებნა (HGB, K+, INR...)';
        labsFilter.autocomplete = 'off';
        var abnLabel = el('label', 'c1b-labs-check');
        var abnCheck = document.createElement('input');
        abnCheck.type = 'checkbox';
        abnLabel.appendChild(abnCheck);
        abnLabel.appendChild(el('span', '', 'მხოლოდ გადახრილი'));
        var labsCopyBtn = el('button', 'c1b-btn subtle', 'კოპირება');
        labsCopyBtn.type = 'button';
        var dopImportBtn = el('button', 'c1b-btn primary', 'ქეისში შემოტანა');
        dopImportBtn.type = 'button';
        dopImportBtn.hidden = true;
        dopImportBtn.title = '1C-ის ყველა Smart-XT დოპლერი შეინახება ამ ქეისში (დუბლიკატების გარეშე)';
        var labsRefreshBtn = el('button', 'c1b-btn subtle', 'განახლება');
        labsRefreshBtn.type = 'button';
        var labsCloseBtn = el('button', 'c1b-btn subtle', '×');
        labsCloseBtn.type = 'button';
        labsCloseBtn.title = 'დახურვა';
        labsTools.appendChild(labsFilter);
        labsTools.appendChild(abnLabel);
        labsTools.appendChild(labsCopyBtn);
        labsTools.appendChild(dopImportBtn);
        labsTools.appendChild(labsRefreshBtn);
        labsTools.appendChild(labsCloseBtn);
        labsHead.appendChild(labsTools);

        var labsTabs = el('div', 'c1b-lab-tabs');
        var labsBody = el('div', 'c1b-lab-body');
        labsPanel.appendChild(labsHead);
        labsPanel.appendChild(labsTabs);
        labsPanel.appendChild(labsBody);
        bar.appendChild(labsPanel);

        target.mount(bar);

        // State
        var isServiceMode = Boolean(initialPing && initialPing.mode === 'service');
        var isAuth = Boolean(initialPing && initialPing.authenticated);
        var username = (initialPing && initialPing.username) || '';
        var selectedPatient = null;
        var labData = null;
        var panelMode = 'labs';
        var dataCache = { labs: null, doppler: null };
        var activePanelId = '';
        var items = [];
        var activeIdx = -1;
        var debounceTimer = null;
        var searchSeq = 0;

        function setStatus(msg, cls) {
            statusEl.textContent = msg || '';
            statusEl.className = 'c1b-status' + (cls ? ' ' + cls : '');
        }

        function syncMode() {
            bar.classList.toggle('is-auth', isAuth);
            searchWrap.hidden = !isAuth;
            logoutBtn.hidden = !isAuth || isServiceMode;
            connectBtn.hidden = isAuth || isServiceMode;
            labsBtn.hidden = !(isAuth && target.showLabs && api.labs);
            dopBtn.hidden = !(isAuth && target.showDoppler && api.dopplers);
            if (!isAuth) {
                labsPanel.hidden = true;
                labsBtn.classList.remove('is-open');
                dopBtn.classList.remove('is-open');
            }
            if (isAuth) {
                loginForm.hidden = true;
                badgeText.textContent = '1C დაკავშირებულია';
                if (!statusEl.textContent) {
                    setStatus(isServiceMode ? '' : (username ? ('მომხმარებელი: ' + username) : ''), '');
                }
            } else {
                badgeText.textContent = '1C ბაზა';
                setStatus('პაციენტის ავტოშევსებისთვის შედით 1C-ში', '');
                closeMenu();
            }
        }

        function closeMenu() {
            menu.hidden = true;
            activeIdx = -1;
        }

        function highlightActive() {
            var btns = menu.querySelectorAll('.c1b-item');
            for (var i = 0; i < btns.length; i++) {
                var on = i === activeIdx;
                btns[i].classList.toggle('is-active', on);
                if (on && btns[i].scrollIntoView) {
                    btns[i].scrollIntoView({ block: 'nearest' });
                }
            }
        }

        function renderMenu(list, emptyMsg) {
            menu.textContent = '';
            items = list || [];
            activeIdx = -1;
            if (!items.length) {
                menu.appendChild(el('div', 'c1b-menu-msg', emptyMsg || 'პაციენტი ვერ მოიძებნა'));
                menu.hidden = false;
                return;
            }
            items.forEach(function (it, idx) {
                var btn = el('button', 'c1b-item');
                btn.type = 'button';

                var top = el('div', 'c1b-item-top');
                top.appendChild(el('span', 'c1b-item-name', it.patient_name || '—'));
                top.appendChild(el(
                    'span',
                    'c1b-tag' + (it.is_active_inpatient ? ' inpatient' : ''),
                    it.is_active_inpatient ? 'სტაციონარში' : 'ბაზაში'
                ));
                btn.appendChild(top);

                var metaParts = [];
                if (it.card_number) metaParts.push('ბარათი № ' + it.card_number);
                if (it.ward_name) metaParts.push(it.ward_name);
                if (it.age !== null && it.age !== undefined) metaParts.push(it.age + ' წ.');
                if (it.attending_doctor) metaParts.push('ექ.: ' + it.attending_doctor);
                if (metaParts.length) {
                    var meta = el('div', 'c1b-item-meta');
                    metaParts.forEach(function (mp) { meta.appendChild(el('span', '', mp)); });
                    btn.appendChild(meta);
                }

                btn.addEventListener('mousedown', function (ev) {
                    ev.preventDefault();
                    selectPatient(it);
                });
                btn.addEventListener('mouseenter', function () {
                    activeIdx = idx;
                    highlightActive();
                });
                menu.appendChild(btn);
            });
            menu.hidden = false;
        }

        function handleUnauthorized() {
            if (api.kind === 'local') setToken('');
            isAuth = false;
            isServiceMode = false;
            username = '';
            syncMode();
            setStatus('1C სესია დასრულდა — შედით ხელახლა', 'err');
            loginForm.hidden = false;
            passInput.focus();
        }

        function runSearch(q) {
            var seq = ++searchSeq;
            menu.textContent = '';
            menu.appendChild(el('div', 'c1b-menu-msg', 'იძებნება 1C-ში...'));
            menu.hidden = false;

            api.search(q || '')
                .then(function (res) {
                    if (seq !== searchSeq) return;
                    if (res.status === 401) {
                        handleUnauthorized();
                        return;
                    }
                    if (!res.ok) {
                        renderMenu([], (res.data && res.data.error) || 'ძებნის შეცდომა');
                        return;
                    }
                    renderMenu(
                        (res.data && res.data.items) || [],
                        q ? 'პაციენტი ვერ მოიძებნა' : 'სტაციონარში აქტიური პაციენტები არ მოიძებნა — აკრიფეთ სახელი ან გვარი'
                    );
                })
                .catch(function () {
                    if (seq !== searchSeq) return;
                    renderMenu([], '1C ბაზასთან კავშირი ვერ დამყარდა');
                });
        }

        function selectPatient(item) {
            closeMenu();
            searchInput.value = item.patient_name || '';
            clearBtn.hidden = !searchInput.value;

            if (target.noFill) {
                selectedPatient = {
                    patient_key: item.patient_key || '',
                    card_key: item.card_key || '',
                    patient_name: item.patient_name || '',
                    card_number: item.card_number || ''
                };
                dataCache = { labs: null, doppler: null };
                labData = null;
                setStatus('✓ არჩეულია: ' + (item.patient_name || ''), 'ok');
                openPanel(target.defaultMode || 'doppler', true);
                return;
            }

            setStatus('იტვირთება 1C-დან: ' + (item.patient_name || '') + '...', '');

            api.patient(item.patient_key || '', item.card_key || '')
                .then(function (res) {
                    if (res.status === 401) {
                        handleUnauthorized();
                        return;
                    }
                    if (!res.ok) {
                        setStatus((res.data && res.data.error) || 'მონაცემების წაკითხვა ვერ მოხერხდა', 'err');
                        return;
                    }
                    var count = target.fill(res.data || {});
                    var who = (res.data && res.data.patient_name) || item.patient_name || '';
                    selectedPatient = {
                        patient_key: (res.data && res.data.patient_key) || item.patient_key || '',
                        card_key: (res.data && res.data.card_key) || item.card_key || '',
                        patient_name: who,
                        card_number: (res.data && res.data.card_number) || item.card_number || ''
                    };
                    labData = null;
                    dataCache = { labs: null, doppler: null };
                    setStatus('✓ შეივსო: ' + who + ' (' + count + ' ველი)', 'ok');
                    if (!labsPanel.hidden) loadPanel(panelMode);
                })
                .catch(function () {
                    setStatus('1C-დან მონაცემების წაკითხვის შეცდომა', 'err');
                });
        }

        function renderLabTable() {
            labsTabs.textContent = '';
            labsBody.textContent = '';
            dopImportBtn.hidden = !(panelMode === 'doppler' && target.importUrl && labData && labData.studies && labData.studies.length);
            if (!labData || !labData.panels || !labData.panels.length) {
                labsBody.appendChild(el('div', 'c1b-labs-empty', panelMode === 'doppler'
                    ? 'ამ პაციენტისთვის 1C-ში Smart-XT დოპლერის PDF ვერ მოიძებნა.'
                    : 'ამ პაციენტისთვის ლაბორატორიული ანალიზები 1C-ში არ მოიძებნა.'));
                appendUnparsedNote();
                return;
            }
            var panels = labData.panels;
            var current = null;
            for (var p = 0; p < panels.length; p++) {
                if (panels[p].id === activePanelId) { current = panels[p]; break; }
            }
            if (!current) {
                current = panels[0];
                activePanelId = current.id;
            }

            panels.forEach(function (pan) {
                var tb = el('button', 'c1b-lab-tab' + (pan.id === current.id ? ' is-active' : ''));
                tb.type = 'button';
                tb.appendChild(el('span', '', pan.label));
                tb.appendChild(el('span', 'c1b-lab-tab-n', String(pan.run_count || pan.columns.length)));
                tb.addEventListener('click', function () {
                    activePanelId = pan.id;
                    renderLabTable();
                });
                labsTabs.appendChild(tb);
            });

            var q = labsFilter.value.trim().toLowerCase();
            var onlyAbn = abnCheck.checked;
            var visibleRows = current.rows.filter(function (r) {
                if (onlyAbn && !r.has_abnormal) return false;
                if (q && (r.name || '').toLowerCase().indexOf(q) === -1) return false;
                return true;
            });

            if (!visibleRows.length) {
                labsBody.appendChild(el('div', 'c1b-labs-empty', 'ფილტრის მიხედვით მაჩვენებელი ვერ მოიძებნა.'));
                return;
            }

            var wrap = el('div', 'c1b-lab-table-wrap');
            var table = el('table', 'c1b-lab-table' + (current.text_panel ? ' is-text' : ''));
            var thead = document.createElement('thead');
            var htr = document.createElement('tr');
            htr.appendChild(el('th', 'col-name', 'მაჩვენებელი / ნორმა'));
            current.columns.forEach(function (col, cIdx) {
                var th = el('th', cIdx === current.columns.length - 1 ? 'is-latest' : '');
                if (col.templates && col.templates.length) {
                    th.title = col.full_label + '\n' + col.templates.join(', ');
                } else {
                    th.title = col.full_label || col.date_short;
                }
                if (col.link && api.fileUrl) {
                    var a = el('a', 'c1b-lab-date', col.date_short);
                    a.href = api.fileUrl(col.link);
                    a.target = '_blank';
                    a.rel = 'noopener';
                    a.title = 'ორიგინალი PDF-ის გახსნა';
                    th.appendChild(a);
                } else if (col.doc_link && api.docUrl) {
                    var ad = el('a', 'c1b-lab-date', col.date_short);
                    ad.href = api.docUrl(col.doc_link, (col.templates && col.templates[0]) || '');
                    ad.target = '_blank';
                    ad.rel = 'noopener';
                    ad.title = '1C დოკუმენტის გახსნა';
                    th.appendChild(ad);
                } else {
                    th.appendChild(el('span', 'c1b-lab-date', col.date_short));
                }
                if (col.time_short) th.appendChild(el('span', 'c1b-lab-time', col.time_short));
                htr.appendChild(th);
            });
            htr.appendChild(el('th', 'c1b-lab-trend-col', 'დინამიკა'));
            thead.appendChild(htr);
            table.appendChild(thead);

            var tbody = document.createElement('tbody');
            visibleRows.forEach(function (row) {
                var tr = document.createElement('tr');
                var tdName = el('td', 'col-name');
                tdName.appendChild(el('div', 'c1b-lab-ind', row.name));
                var subParts = [];
                if (row.unit) subParts.push(row.unit);
                if (row.norm) subParts.push('ნორმა: ' + row.norm);
                if (subParts.length) tdName.appendChild(el('div', 'c1b-lab-sub', subParts.join(' · ')));
                tr.appendChild(tdName);

                row.cells.forEach(function (cell, cIdx) {
                    var isLatest = cIdx === current.columns.length - 1;
                    if (!cell) {
                        tr.appendChild(el('td', 'c1b-lab-cell is-empty' + (isLatest ? ' is-latest' : ''), '—'));
                        return;
                    }
                    var td = el('td', 'c1b-lab-cell' + (isLatest ? ' is-latest' : ''));
                    var valSpan = el('span', 'c1b-lab-val' + (cell.flag ? ' flag-' + cell.flag : ''));
                    var arrow = cell.flag === 'H' ? ' ↑' : (cell.flag === 'L' ? ' ↓' : '');
                    valSpan.textContent = cell.value + arrow;
                    td.appendChild(valSpan);
                    tr.appendChild(td);
                });

                var tdTr = el('td', 'c1b-lab-trend-col');
                if (row.trend) {
                    var tw = el('div', 'c1b-trend-wrap');
                    var sp = createSparkline(row.cells);
                    if (sp) tw.appendChild(sp);
                    var dir = row.trend.direction;
                    var pill = el('span', 'c1b-trend-pill dir-' + dir);
                    if (dir === 'up') {
                        pill.textContent = '▲ ' + formatDelta(row.trend.delta) + (row.trend.pct !== null ? ' (' + formatDelta(row.trend.pct) + '%)' : '');
                    } else if (dir === 'down') {
                        pill.textContent = '▼ ' + formatDelta(row.trend.delta) + (row.trend.pct !== null ? ' (' + formatDelta(row.trend.pct) + '%)' : '');
                    } else {
                        pill.textContent = '→ უცვლელი';
                    }
                    pill.title = 'წინა: ' + row.trend.prev + ' → ბოლო: ' + row.trend.last + ' (საწყისი: ' + row.trend.first + ')';
                    tw.appendChild(pill);
                    tdTr.appendChild(tw);
                } else {
                    tdTr.appendChild(el('span', 'c1b-lab-sub', '1 გაზომვა'));
                }
                tr.appendChild(tdTr);
                tbody.appendChild(tr);
            });
            table.appendChild(tbody);
            wrap.appendChild(table);
            labsBody.appendChild(wrap);
            appendUnparsedNote();
        }

        function appendUnparsedNote() {
            appendDopplerDiag();
            if (panelMode !== 'doppler' || !labData || !labData.unparsed || !labData.unparsed.length) return;
            var note = el('div', 'c1b-labs-empty');
            note.appendChild(el('span', '', labData.unparsed.length + ' მიმაგრებული ფაილი Smart-XT ფორმატით ვერ წავიკითხე: '));
            labData.unparsed.forEach(function (u, i) {
                var a = el('a', '', (u.iso || '').slice(0, 10) + ' ' + (u.template || u.file_name || '') + (u.on_volume ? ' (1C სერვერის დისკზეა)' : ''));
                if (api.fileUrl) {
                    a.href = api.fileUrl(u.version_key);
                    a.target = '_blank';
                    a.rel = 'noopener';
                }
                if (i) note.appendChild(document.createTextNode(' · '));
                note.appendChild(a);
            });
            labsBody.appendChild(note);
        }

        function appendDopplerDiag() {
            if (panelMode !== 'doppler' || !labData || !labData.diag || labData.total_runs) return;
            var d = labData.diag;
            var box = el('details', 'c1b-diag');
            box.appendChild(el('summary', '', 'დიაგნოსტიკა — რა ვნახე 1C-ში (გადამიგზავნეთ სქრინი)'));
            var lines = [];
            lines.push('პაციენტის დოკუმენტები 1C-ში: ' + (d.docs_total || 0));
            lines.push('მიმაგრებული ფაილები (პაციენტი / ბარათები / დოკუმენტები): ' + (d.files_total || 0));
            lines.push('დოპლერის მსგავსი შაბლონები: ' + ((d.doppler_docs && d.doppler_docs.length) ? d.doppler_docs.join('; ') : 'ვერ ვიპოვე'));
            if (d.template_docs_read) lines.push('შაბლონის დოკუმენტებიდან შიგთავსი წავიკითხე: ' + d.template_docs_read);
            lines.forEach(function (t) { box.appendChild(el('div', '', t)); });
            if (d.files && d.files.length) {
                box.appendChild(el('div', 'c1b-diag-h', 'ფაილები:'));
                d.files.forEach(function (f) {
                    box.appendChild(el('div', '', '• ' + f.name + '.' + f.ext + ' — ' + f.owner_type + ' — ' + (f.created || '').slice(0, 10) + (f.on_volume ? ' — ინახება დისკზე (ტომში)' : '')));
                });
            }
            if (d.errors && d.errors.length) {
                box.appendChild(el('div', 'c1b-diag-h', 'შეცდომები:'));
                d.errors.forEach(function (e) { box.appendChild(el('div', '', '• ' + e)); });
            }
            if (d.templates && d.templates.length) {
                box.appendChild(el('div', 'c1b-diag-h', 'პაციენტის დოკუმენტების შაბლონები:'));
                d.templates.forEach(function (t) { box.appendChild(el('div', '', '• ' + t[0] + ' (' + t[1] + ')')); });
            }
            labsBody.appendChild(box);
        }

        var MODE_TEXT = {
            labs: { title: 'ანალიზების დინამიკა', unit: ' ანალიზი', loading: 'იტვირთება ანალიზების დინამიკა 1C-დან...', first: 'cbc' },
            doppler: { title: 'დოპლერების დინამიკა', unit: ' დოპლერი', loading: 'იტვირთება დოპლერები 1C-დან (PDF-ების წაკითხვას პირველად ~10-30 წამი სჭირდება)...', first: 'dop_idx' }
        };

        function loadPanel(mode) {
            panelMode = mode;
            var fetcher = mode === 'doppler' ? api.dopplers : api.labs;
            var txt = MODE_TEXT[mode];
            if (!fetcher) return;
            var reqParams = selectedPatient ? Object.assign({}, selectedPatient) : (target.getCurrentPatient ? target.getCurrentPatient() : {});
            labsTabs.textContent = '';
            labsBody.textContent = '';
            dopImportBtn.hidden = true;
            if (!(reqParams.patient_key || reqParams.person_id || reqParams.card_number || reqParams.patient_name)) {
                labsCount.textContent = '';
                labsTitleTxt.textContent = txt.title;
                labsBody.appendChild(el('div', 'c1b-labs-empty', 'ჯერ აირჩიეთ პაციენტი 1C-ის ძებნის ველიდან ან შეავსეთ პაციენტის სახელი / ბარათის ნომერი.'));
                return;
            }
            if (dataCache[mode]) {
                labData = dataCache[mode];
                applyHeader(txt);
                renderLabTable();
                return;
            }
            labsTitleTxt.textContent = txt.title;
            labsCount.textContent = '';
            labsBody.appendChild(el('div', 'c1b-labs-empty', txt.loading));
            labsRefreshBtn.disabled = true;

            fetcher(reqParams)
                .then(function (res) {
                    labsRefreshBtn.disabled = false;
                    if (panelMode !== mode) return;
                    if (res.status === 401) {
                        handleUnauthorized();
                        return;
                    }
                    if (!res.ok) {
                        labsBody.textContent = '';
                        labsBody.appendChild(el('div', 'c1b-labs-empty err', (res.data && res.data.error) || 'მონაცემების წაკითხვა ვერ მოხერხდა'));
                        return;
                    }
                    var data = res.data || {};
                    if (!data.found) {
                        labsBody.textContent = '';
                        labsBody.appendChild(el('div', 'c1b-labs-empty', 'პაციენტი 1C ბაზაში ვერ მოიძებნა — აირჩიეთ ძებნის ველიდან.'));
                        return;
                    }
                    if (data.patient_key) {
                        selectedPatient = {
                            patient_key: data.patient_key,
                            card_key: data.card_key || (selectedPatient && selectedPatient.card_key) || '',
                            patient_name: data.patient_name || '',
                            card_number: data.card_number || ''
                        };
                    }
                    dataCache[mode] = data;
                    labData = data;
                    activePanelId = '';
                    if (data.panels && data.panels.length) {
                        var first = data.panels.find(function (x) { return x.id === txt.first; });
                        activePanelId = first ? first.id : data.panels[0].id;
                    }
                    applyHeader(txt);
                    renderLabTable();
                })
                .catch(function () {
                    labsRefreshBtn.disabled = false;
                    labsBody.textContent = '';
                    labsBody.appendChild(el('div', 'c1b-labs-empty err', '1C სერვერთან კავშირის შეცდომა ან დრო ამოიწურა — სცადეთ „განახლება“.'));
                });
        }

        function applyHeader(txt) {
            labsTitleTxt.textContent = txt.title + ' — ' + (labData.patient_name || '') + (labData.card_number ? (' · № ' + labData.card_number) : '');
            labsCount.textContent = (labData.total_runs || 0) + txt.unit;
        }

        function openPanel(mode, forceReload) {
            labsPanel.hidden = false;
            labsBtn.classList.toggle('is-open', mode === 'labs');
            dopBtn.classList.toggle('is-open', mode === 'doppler');
            if (forceReload) dataCache[mode] = null;
            if (mode !== panelMode) activePanelId = '';
            loadPanel(mode);
        }

        function togglePanel(mode) {
            if (!labsPanel.hidden && panelMode === mode) {
                labsPanel.hidden = true;
                labsBtn.classList.remove('is-open');
                dopBtn.classList.remove('is-open');
                return;
            }
            openPanel(mode, false);
        }

        labsBtn.addEventListener('click', function () { togglePanel('labs'); });
        dopBtn.addEventListener('click', function () { togglePanel('doppler'); });
        labsCloseBtn.addEventListener('click', function () {
            labsPanel.hidden = true;
            labsBtn.classList.remove('is-open');
            dopBtn.classList.remove('is-open');
        });
        labsRefreshBtn.addEventListener('click', function () {
            openPanel(panelMode, true);
        });
        dopImportBtn.addEventListener('click', function () {
            if (!target.importUrl || !selectedPatient || !selectedPatient.patient_key) return;
            dopImportBtn.disabled = true;
            dopImportBtn.textContent = 'შემოდის...';
            timedFetch(target.importUrl, {
                method: 'POST',
                credentials: 'same-origin',
                headers: { 'Content-Type': 'application/json', 'X-CSRFToken': getCsrfToken() },
                body: JSON.stringify({ patient_key: selectedPatient.patient_key })
            }, 120000).then(function (res) {
                dopImportBtn.disabled = false;
                dopImportBtn.textContent = 'ქეისში შემოტანა';
                if (!res.ok) {
                    setStatus((res.data && res.data.error) || 'შემოტანა ვერ მოხერხდა', 'err');
                    return;
                }
                var d = res.data || {};
                setStatus('✓ შემოვიდა ' + (d.created || 0) + ' დოპლერი' + (d.skipped ? (' (' + d.skipped + ' უკვე იყო)') : ''), 'ok');
                if (d.created) window.location.hash = 'doppler';
                if (d.created) window.location.reload();
            }).catch(function () {
                dopImportBtn.disabled = false;
                dopImportBtn.textContent = 'ქეისში შემოტანა';
                setStatus('შემოტანის დრო ამოიწურა — სცადეთ თავიდან', 'err');
            });
        });
        labsFilter.addEventListener('input', renderLabTable);
        abnCheck.addEventListener('change', renderLabTable);
        labsCopyBtn.addEventListener('click', function () {
            if (!labData || !labData.panels || !labData.panels.length) return;
            var pan = labData.panels.find(function (x) { return x.id === activePanelId; }) || labData.panels[0];
            var txt = buildLabCopyText(pan, labData);
            if (navigator.clipboard && navigator.clipboard.writeText) {
                navigator.clipboard.writeText(txt).then(function () {
                    labsCopyBtn.textContent = '✓ დაკოპირდა';
                    setTimeout(function () { labsCopyBtn.textContent = 'კოპირება'; }, 1600);
                }).catch(function () {});
            }
        });

        // Events
        connectBtn.addEventListener('click', function () {
            loginForm.hidden = !loginForm.hidden;
            loginErr.hidden = true;
            if (!loginForm.hidden) {
                (userInput.value ? passInput : userInput).focus();
            }
        });

        cancelBtn.addEventListener('click', function () {
            loginForm.hidden = true;
            loginErr.hidden = true;
        });

        function submitLogin() {
            var u = userInput.value.trim();
            var pw = passInput.value;
            if (!u) {
                loginErr.textContent = 'შეიყვანეთ 1C მომხმარებლის სახელი';
                loginErr.hidden = false;
                userInput.focus();
                return;
            }
            submitBtn.disabled = true;
            loginErr.hidden = true;
            api.login(u, pw).then(function (res) {
                submitBtn.disabled = false;
                if (!res.ok || !res.data || !res.data.ok) {
                    loginErr.textContent = (res.data && res.data.error) || 'ავტორიზაცია ვერ მოხერხდა';
                    loginErr.hidden = false;
                    passInput.select();
                    return;
                }
                setSavedUser(u);
                passInput.value = '';
                isAuth = true;
                username = u;
                setStatus('დაკავშირებულია: ' + u, 'ok');
                syncMode();
                searchInput.focus();
            }).catch(function () {
                submitBtn.disabled = false;
                loginErr.textContent = '1C სერვერთან კავშირი ვერ დამყარდა';
                loginErr.hidden = false;
            });
        }

        submitBtn.addEventListener('click', submitLogin);
        [userInput, passInput].forEach(function (inp) {
            inp.addEventListener('keydown', function (ev) {
                if (ev.key === 'Enter') {
                    ev.preventDefault();
                    submitLogin();
                } else if (ev.key === 'Escape') {
                    ev.preventDefault();
                    loginForm.hidden = true;
                }
            });
        });

        logoutBtn.addEventListener('click', function () {
            api.logout().catch(function () {});
            isAuth = false;
            username = '';
            searchInput.value = '';
            clearBtn.hidden = true;
            syncMode();
        });

        searchInput.addEventListener('focus', function () {
            if (!isAuth) return;
            runSearch(searchInput.value.trim());
        });

        searchInput.addEventListener('input', function () {
            var q = searchInput.value.trim();
            clearBtn.hidden = !searchInput.value;
            if (debounceTimer) clearTimeout(debounceTimer);
            debounceTimer = setTimeout(function () {
                if (isAuth) runSearch(q);
            }, 220);
        });

        searchInput.addEventListener('keydown', function (ev) {
            if (menu.hidden) {
                if (ev.key === 'ArrowDown' && isAuth) {
                    ev.preventDefault();
                    runSearch(searchInput.value.trim());
                }
                return;
            }
            if (ev.key === 'ArrowDown') {
                ev.preventDefault();
                if (items.length) {
                    activeIdx = (activeIdx + 1) % items.length;
                    highlightActive();
                }
            } else if (ev.key === 'ArrowUp') {
                ev.preventDefault();
                if (items.length) {
                    activeIdx = (activeIdx - 1 + items.length) % items.length;
                    highlightActive();
                }
            } else if (ev.key === 'Enter') {
                if (items.length) {
                    ev.preventDefault();
                    selectPatient(items[activeIdx >= 0 ? activeIdx : 0]);
                }
            } else if (ev.key === 'Escape') {
                ev.preventDefault();
                closeMenu();
            }
        });

        clearBtn.addEventListener('click', function () {
            searchInput.value = '';
            clearBtn.hidden = true;
            searchInput.focus();
            runSearch('');
        });

        document.addEventListener('click', function (ev) {
            if (!searchWrap.contains(ev.target)) closeMenu();
        });

        syncMode();
        try {
            var rawPick = window.sessionStorage.getItem('c1_autofill_pick');
            if (rawPick && isAuth) {
                window.sessionStorage.removeItem('c1_autofill_pick');
                var pickObj = JSON.parse(rawPick);
                if (pickObj && pickObj.patient_key) selectPatient(pickObj);
            }
        } catch (e) {}
    }

    /* ------------------------------------------------------------------ */
    /* Boot: try direct ramaz.ge /api/1c/ first, else local 127.0.0.1     */
    /* ------------------------------------------------------------------ */
    function mountOfflineNotice(target, retryFn) {
        var bar = el('div', 'c1b-bar d-print-none');
        var row = el('div', 'c1b-row');
        var badge = el('span', 'c1b-badge');
        badge.appendChild(el('span', 'c1b-dot'));
        badge.appendChild(el('span', '', '1C ბაზა'));
        row.appendChild(badge);
        row.appendChild(el('span', 'c1b-status err', '1C-თან პირდაპირი კავშირი ამჟამად გათიშულია — ჩართეთ კლინიკის LAN ხიდი (start_c1_lan_bridge.bat) ან გახსენით HIS პორტალი.'));
        var actions = el('div', 'c1b-actions');
        var retryBtn = el('button', 'c1b-btn subtle', '↻ ხელახლა ცდა');
        retryBtn.type = 'button';
        retryBtn.addEventListener('click', function () {
            if (bar.parentNode) bar.parentNode.removeChild(bar);
            retryFn();
        });
        var portalLink = el('a', 'c1b-btn primary', 'HIS პორტალი (/1c/)');
        portalLink.href = '/1c/';
        actions.appendChild(retryBtn);
        actions.appendChild(portalLink);
        row.appendChild(actions);
        bar.appendChild(row);
        target.mount(bar);
    }

    function init() {
        var target = detectForm();
        if (!target) return;

        function bootProbe() {
            var serverApi = createServerApi();
            serverApi.ping()
                .then(function (res) {
                    var sdata = (res && res.ok && res.data) ? res.data : null;
                    if (sdata && sdata.enabled && sdata.reachable !== false) {
                        mountBridge(target, serverApi, sdata);
                        return;
                    }
                    var localApi = createLocalApi();
                    return localApi.ping().then(function (lres) {
                        if (lres && lres.ok && lres.data && lres.data.ok) {
                            if (!lres.data.authenticated && getToken()) { setToken(''); setViewKey(''); }
                            if (lres.data.view_key) setViewKey(lres.data.view_key);
                            mountBridge(target, localApi, lres.data);
                            return;
                        }
                        if (sdata && (sdata.enabled || sdata.portal_enabled)) {
                            mountOfflineNotice(target, bootProbe);
                        }
                    }, function () {
                        if (sdata && (sdata.enabled || sdata.portal_enabled)) {
                            mountOfflineNotice(target, bootProbe);
                        }
                    });
                })
                .catch(function () {
                    var localApi = createLocalApi();
                    localApi.ping().then(function (lres) {
                        if (lres && lres.ok && lres.data && lres.data.ok) {
                            if (!lres.data.authenticated && getToken()) { setToken(''); setViewKey(''); }
                            mountBridge(target, localApi, lres.data);
                        }
                    }).catch(function () {});
                });
        }
        bootProbe();
    }

    if (document.readyState === 'loading') {
        document.addEventListener('DOMContentLoaded', init);
    } else {
        init();
    }
})();
