(function () {
    'use strict';

    var root = document.getElementById('c1e-root');
    if (!root) return;

    var LOCAL_BASE = 'http://127.0.0.1:8787';
    var TOKEN_KEY = 'c1_bridge_token';
    var VIEW_KEY = 'c1_bridge_vk';
    var USER_KEY = 'c1_bridge_user';

    var state = {
        connMode: 'server', // server | lan | offline
        serverConfigured: root.getAttribute('data-configured') === '1',
        auth: root.getAttribute('data-authenticated') === '1',
        username: root.getAttribute('data-username') || '',
        doctorName: root.getAttribute('data-doctor') || '',
        unreachableReason: '',
        sec: 'post',
        postTab: 'active',
        deptKey: localStorage.getItem('c1e_dept') || '',
        onlyMine: false,
        sortCol: 'period',
        sortAsc: false,
        postItems: [],
        visibleRows: [],
        selIdx: -1,
        selRow: null,
        openTabs: [], // MDI open patient tabs: { id, pkey, ckey, label, patData, patSub, docKey, docData }
        pkey: '',
        ckey: '',
        patData: null,
        patSub: 'docs',
        showPreview: localStorage.getItem('c1e_preview') !== '0',
        collapsed: new Set(['1. მომსახურებების დანიშვნა']),
        treeQ: '',
        docKey: '',
        docData: null,
        checkedDocs: new Set(),
        labsData: null,
        labPanel: 'all',
        dopData: null,
        templates: [],
        tplKey: ''
    };

    function $(id) { return document.getElementById(id); }

    function esc(s) {
        return String(s == null ? '' : s)
            .replace(/&/g, '&amp;').replace(/</g, '&lt;')
            .replace(/>/g, '&gt;').replace(/"/g, '&quot;');
    }

    function clean(v) {
        if (v == null) return '';
        var s = String(v).trim();
        return (!s || s === '<Не указан>' || s.indexOf('0001-01-01') === 0) ? '' : s;
    }

    function fmtDate(iso, secs) {
        var s = clean(iso);
        if (!s) return '—';
        var m = s.match(/^(\d{4})-(\d{2})-(\d{2})(?:[T ](\d{2}):(\d{2})(?::(\d{2}))?)?/);
        if (!m) return s;
        var d = m[3] + '.' + m[2] + '.' + m[1];
        if (m[4] && (m[4] !== '00' || m[5] !== '00' || secs)) {
            return d + ' ' + m[4] + ':' + m[5] + (secs ? ':' + (m[6] || '00') : '');
        }
        return d;
    }

    function fmtGender(g) {
        var s = clean(g);
        return s === 'Мужской' ? 'მამრ.' : (s === 'Женский' ? 'მდედრ.' : (s || '—'));
    }

    function docStatus(st, posted) {
        var s = clean(st);
        if (s === 'Готов') return { lbl: 'მზად არის', ok: true };
        if (s === 'НеГотов') return { lbl: 'არ არის მზად', ok: false };
        return posted ? { lbl: 'მზად არის', ok: true } : { lbl: 'არ არის მზად', ok: false };
    }

    function getCsrf() {
        var m = document.cookie.match(/(?:^|;\s*)csrftoken=([^;]+)/);
        return m ? decodeURIComponent(m[1]) : '';
    }

    function getLanToken() { try { return localStorage.getItem(TOKEN_KEY) || ''; } catch (e) { return ''; } }
    function setLanToken(t) { try { if (t) localStorage.setItem(TOKEN_KEY, t); else localStorage.removeItem(TOKEN_KEY); } catch (e) {} }
    function getLanVk() { try { return localStorage.getItem(VIEW_KEY) || ''; } catch (e) { return ''; } }
    function setLanVk(v) { try { if (v) localStorage.setItem(VIEW_KEY, v); else localStorage.removeItem(VIEW_KEY); } catch (e) {} }
    function getSavedUser() { try { return localStorage.getItem(USER_KEY) || ''; } catch (e) { return ''; } }
    function setSavedUser(u) { try { if (u) localStorage.setItem(USER_KEY, u); } catch (e) {} }

    /* ---------- Fullscreen 1C Mode ---------- */
    function applyFullscreen(on) {
        document.body.classList.toggle('c1e-fullscreen', Boolean(on));
        var fb = $('c1e-fullscreen-btn');
        if (fb) fb.textContent = on ? '❐ ჩვეულებრივი ზომა' : '⛶ სრულ ეკრანზე';
        try { localStorage.setItem('c1e_fs', on ? '1' : '0'); } catch (e) {}
    }
    if (localStorage.getItem('c1e_fs') === '1') applyFullscreen(true);
    if ($('c1e-fullscreen-btn')) {
        $('c1e-fullscreen-btn').addEventListener('click', function () {
            applyFullscreen(!document.body.classList.contains('c1e-fullscreen'));
        });
    }

    /* ---------- Transport (Server / LAN Bridge / Offline HIS) ---------- */
    function fileHref(versionKey) {
        if (state.connMode === 'lan') {
            return LOCAL_BASE + '/api/bridge/file?version_key=' + encodeURIComponent(versionKey || '') + '&vk=' + encodeURIComponent(getLanVk());
        }
        return '/api/1c/file/?version_key=' + encodeURIComponent(versionKey || '');
    }

    function docHref(docKey, title) {
        var qs = 'doc_key=' + encodeURIComponent(docKey || '') + (title ? '&title=' + encodeURIComponent(title) : '');
        if (state.connMode === 'lan') {
            return LOCAL_BASE + '/api/bridge/doc?' + qs + '&vk=' + encodeURIComponent(getLanVk());
        }
        return '/api/1c/doc/?' + qs;
    }

    function siteGet(url, ignore401) {
        return fetch(url, { credentials: 'same-origin', headers: { 'Accept': 'application/json' } })
            .then(function (r) {
                return r.json().catch(function () { return {}; }).then(function (d) {
                    if (r.status === 401 && !ignore401) { showLogin(); throw new Error(d.error || 'სესია დასრულდა'); }
                    if (!r.ok) throw new Error(d.error || ('HTTP ' + r.status));
                    return d;
                });
            });
    }

    function lanGet(path) {
        var hdrs = { 'Accept': 'application/json' };
        var tok = getLanToken();
        if (tok) hdrs['X-Session-Token'] = tok;
        return fetch(LOCAL_BASE + path, { method: 'GET', mode: 'cors', credentials: 'omit', targetAddressSpace: 'loopback', headers: hdrs })
            .then(function (r) {
                return r.json().catch(function () { return {}; }).then(function (d) {
                    if (r.status === 401) { setLanToken(''); setLanVk(''); showLogin(); throw new Error(d.error || '1C სესია დასრულდა'); }
                    if (!r.ok) throw new Error(d.error || ('HTTP ' + r.status));
                    return d;
                });
            });
    }

    function addParam(url, kv) {
        return url + (url.indexOf('?') >= 0 ? '&' : '?') + kv;
    }

    function apiGet(url) {
        if (state.connMode === 'offline') {
            if (url.indexOf('/api/1c/emr/lookups/') === 0 ||
                url.indexOf('/api/1c/emr/inpatients/') === 0 ||
                url.indexOf('/api/1c/emr/patients/') === 0 ||
                url.indexOf('/api/1c/emr/templates/') === 0 ||
                url.indexOf('/api/1c/emr/icd10/') === 0) {
                return siteGet(addParam(url, 'local=1'), true);
            }
            if (url.indexOf('/api/1c/labs/') === 0 || url.indexOf('/api/1c/dopplers/') === 0) {
                return Promise.resolve({ panels: [], studies: [], diagnostic: '1C ოფლაინ რეჟიმშია — დაუკავშირდით 1C-ს.' });
            }
            return siteGet(url, true);
        }

        if (state.connMode === 'lan') {
            var qIdx = url.indexOf('?');
            var qs = qIdx >= 0 ? url.slice(qIdx) : '';
            if (url.indexOf('/api/1c/emr/lookups/') === 0) return lanGet('/api/emr/lookups/' + qs);
            if (url.indexOf('/api/1c/emr/inpatients/') === 0) {
                return Promise.all([
                    lanGet('/api/emr/inpatients/' + qs),
                    siteGet(addParam(url, 'local=1'), true).catch(function () { return { items: [] }; })
                ]).then(function (pair) {
                    var c1Items = (pair[0] && pair[0].items) || [];
                    var locItems = ((pair[1] && pair[1].items) || []).filter(function (x) { return x.is_local_adt; });
                    var seen = {};
                    locItems.forEach(function (x) { if (x.patient_key) seen[x.patient_key] = true; });
                    var merged = locItems.concat(c1Items.filter(function (x) { return !seen[x.patient_key]; }));
                    return { items: merged, count: merged.length };
                });
            }
            if (url.indexOf('/api/1c/emr/patients/') === 0) {
                return Promise.all([
                    lanGet('/api/emr/patients/' + qs),
                    siteGet(addParam(url, 'local=1'), true).catch(function () { return { items: [] }; })
                ]).then(function (pair) {
                    var loc = (pair[1] && pair[1].items) || [];
                    var rem = (pair[0] && pair[0].items) || [];
                    var seen = {};
                    loc.forEach(function (x) { if (x.patient_key) seen[x.patient_key] = true; });
                    return { items: loc.concat(rem.filter(function (x) { return !seen[x.patient_key]; })) };
                });
            }
            if (url.indexOf('/api/1c/emr/patient/') === 0) {
                return lanGet('/api/emr/patient/' + qs).then(function (d) {
                    var pid = (d && d.patient && d.patient.person_id) || '';
                    var pkey = (d && d.patient && d.patient.ref_key) || state.pkey || '';
                    var ckey = (d && d.active_card_key) || '';
                    var lurl = '/api/1c/emr/local-docs/?patient_key=' + encodeURIComponent(pkey) + '&person_id=' + encodeURIComponent(pid) + '&card_key=' + encodeURIComponent(ckey);
                    return siteGet(lurl, true).then(function (ld) {
                        var locDocs = (ld && ld.local_documents) || [];
                        var c1Docs = (d && d.medical_documents) || [];
                        var synced = {};
                        locDocs.forEach(function (x) { if (x.c1_meddoc_key) synced[x.c1_meddoc_key] = true; });
                        var merged = locDocs.concat(c1Docs.filter(function (x) { return !synced[x.ref_key]; }));
                        merged.sort(function (a, b) { return String(b.template_date || b.date || '').localeCompare(String(a.template_date || a.date || '')); });
                        d.medical_documents = merged;
                        d.local_documents = locDocs;
                        return d;
                    }).catch(function () { return d; });
                });
            }
            if (url.indexOf('/api/1c/emr/meddoc/') === 0) return lanGet('/api/emr/meddoc/' + qs);
            if (url.indexOf('/api/1c/emr/form066/') === 0) return lanGet('/api/emr/form066/' + qs);
            if (url.indexOf('/api/1c/emr/templates/') === 0) return lanGet('/api/emr/templates/' + qs);
            if (url.indexOf('/api/1c/emr/template/') === 0) return lanGet('/api/emr/template/' + qs);
            if (url.indexOf('/api/1c/emr/icd10/') === 0) return lanGet('/api/emr/icd10/' + qs);
            if (url.indexOf('/api/1c/labs/') === 0) return lanGet('/api/bridge/labs' + qs);
            if (url.indexOf('/api/1c/dopplers/') === 0) return lanGet('/api/bridge/dopplers' + qs);
            return siteGet(url, true);
        }

        return siteGet(url, false);
    }

    function updateConnUi() {
        var pill = $('c1e-conn-pill');
        var recBtn = $('c1e-reconnect-btn');
        var outBtn = $('c1e-logout-btn');
        var stBox = $('c1e-conn-status');
        if (pill) {
            pill.classList.toggle('is-offline', state.connMode === 'offline');
            if (state.connMode === 'lan') pill.textContent = '1C · LAN ხიდი (10.10.1.180)';
            else if (state.connMode === 'offline') pill.textContent = 'HIS · ლოკალური რეჟიმი (1C ოფლაინ)';
            else pill.textContent = '1C · პირდაპირი კავშირი';
        }
        if (recBtn) recBtn.hidden = (state.connMode !== 'offline');
        if (outBtn) outBtn.textContent = state.connMode === 'offline' ? '1C შესვლა' : '1C გასვლა';
        if (stBox) {
            if (state.connMode === 'lan') {
                stBox.innerHTML = '<strong>✓ კლინიკის LAN ხიდი აქტიურია (10.10.1.180)</strong><div>შეიყვანეთ თქვენი 1C მომხმარებელი და პაროლი.</div>';
                stBox.hidden = false;
            } else if (state.connMode === 'offline' || !state.serverConfigured) {
                stBox.innerHTML = '<strong>⚠ 1C სერვერთან გვირაბი ამჟამად გათიშულია</strong><div>კლინიკის კომპიუტერზე გაუშვით <code>connect_1c_to_site.bat</code> სრული 1C ბაზის ჩასართავად, ან დროებით იმუშავეთ ლოკალურ HIS რეჟიმში.</div>';
                stBox.hidden = false;
            } else {
                stBox.hidden = true;
            }
        }
    }

    function showLogin() {
        state.auth = false;
        updateConnUi();
        if ($('c1e-user-inp') && !$('c1e-user-inp').value && getSavedUser()) {
            $('c1e-user-inp').value = getSavedUser();
        }
        if ($('c1e-app-view')) $('c1e-app-view').hidden = true;
        if ($('c1e-login-view')) $('c1e-login-view').hidden = false;
    }

    function enterApp(uname) {
        state.auth = true;
        state.username = uname || state.username || state.doctorName || 'HIS';
        updateConnUi();
        if ($('c1e-user-pill')) $('c1e-user-pill').textContent = state.username;
        if ($('c1e-win-caption')) {
            $('c1e-win-caption').textContent = 'შპს „ნ. ბოხუას სახელობის კარდიოვასკულური ცენტრი“ / ' + state.username + ' / მედიცინა. საავადმყოფო, რედაქცია 1.1 (1C:საწარმო)';
        }
        if ($('c1e-login-view')) $('c1e-login-view').hidden = true;
        if ($('c1e-app-view')) $('c1e-app-view').hidden = false;
        renderTaskbar();
        loadLookups().then(loadPost);
    }

    function tryLanLogin(u, p) {
        return fetch(LOCAL_BASE + '/api/login', {
            method: 'POST', mode: 'cors', credentials: 'omit', targetAddressSpace: 'loopback',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ username: u, password: p })
        }).then(function (r) { return r.json().then(function (d) { return { ok: r.ok, d: d }; }); });
    }

    var loginForm = $('c1e-login-form');
    if (loginForm) {
        loginForm.addEventListener('submit', function (e) {
            e.preventDefault();
            var errEl = $('c1e-login-err');
            var btn = $('c1e-login-btn');
            var uname = ($('c1e-user-inp').value || '').trim();
            var pwd = $('c1e-pass-inp').value || '';
            errEl.hidden = true;
            btn.disabled = true;

            if (state.connMode === 'lan') {
                tryLanLogin(uname, pwd).then(function (res) {
                    btn.disabled = false;
                    if (!res.ok) {
                        errEl.textContent = (res.d && res.d.error) || '1C ავტორიზაციის შეცდომა';
                        errEl.hidden = false;
                        return;
                    }
                    setLanToken(res.d.token || '');
                    setLanVk(res.d.view_key || '');
                    setSavedUser(uname);
                    $('c1e-pass-inp').value = '';
                    enterApp(uname);
                }).catch(function () {
                    btn.disabled = false;
                    errEl.textContent = 'ლოკალურ LAN ხიდთან კავშირი ვერ დამყარდა';
                    errEl.hidden = false;
                });
                return;
            }

            fetch('/api/1c/login/', {
                method: 'POST', credentials: 'same-origin',
                headers: { 'Content-Type': 'application/json', 'X-CSRFToken': getCsrf() },
                body: JSON.stringify({ username: uname, password: pwd })
            })
                .then(function (r) { return r.json().then(function (d) { return { ok: r.ok, status: r.status, d: d }; }); })
                .then(function (res) {
                    if (res.ok) {
                        btn.disabled = false;
                        state.connMode = 'server';
                        setSavedUser(uname);
                        $('c1e-pass-inp').value = '';
                        enterApp(res.d.username || uname);
                        return;
                    }
                    if (res.status === 502 || res.status === 503) {
                        return tryLanLogin(uname, pwd).then(function (lres) {
                            btn.disabled = false;
                            if (lres.ok) {
                                state.connMode = 'lan';
                                setLanToken(lres.d.token || '');
                                setLanVk(lres.d.view_key || '');
                                setSavedUser(uname);
                                $('c1e-pass-inp').value = '';
                                enterApp(uname);
                                return;
                            }
                            errEl.textContent = (lres.d && lres.d.error) || (res.d && res.d.error) || 'ავტორიზაციის შეცდომა';
                            errEl.hidden = false;
                        }).catch(function () {
                            btn.disabled = false;
                            errEl.textContent = ((res.d && res.d.error) || '1C სერვერთან კავშირი ვერ დამყარდა') + ' — გაუშვით connect_1c_to_site.bat.';
                            errEl.hidden = false;
                        });
                    }
                    btn.disabled = false;
                    errEl.textContent = (res.d && res.d.error) || 'ავტორიზაციის შეცდომა';
                    errEl.hidden = false;
                })
                .catch(function () {
                    btn.disabled = false;
                    errEl.textContent = '1C სერვერთან კავშირი ვერ დამყარდა';
                    errEl.hidden = false;
                });
        });
    }

    if ($('c1e-local-mode-btn')) {
        $('c1e-local-mode-btn').addEventListener('click', function () {
            state.connMode = 'offline';
            enterApp(state.doctorName || state.username || 'ლოკალური HIS');
        });
    }
    if ($('c1e-reconnect-btn')) $('c1e-reconnect-btn').addEventListener('click', function () { bootConnection(true); });
    if ($('c1e-logout-btn')) {
        $('c1e-logout-btn').addEventListener('click', function () {
            if (state.connMode === 'offline') { bootConnection(true); return; }
            if (state.connMode === 'lan') {
                var tok = getLanToken();
                setLanToken(''); setLanVk('');
                fetch(LOCAL_BASE + '/api/logout', { method: 'POST', mode: 'cors', credentials: 'omit', targetAddressSpace: 'loopback', headers: tok ? { 'X-Session-Token': tok } : {} })
                    .finally(showLogin);
                return;
            }
            fetch('/api/1c/logout/', { method: 'POST', credentials: 'same-origin', headers: { 'X-CSRFToken': getCsrf() } })
                .finally(showLogin);
        });
    }

    function refreshActiveScreen() {
        if (state.sec === 'post') loadPost();
        else if (state.sec === 'patient' && state.pkey) openPatient(state.pkey, state.ckey, state.patSub, true);
        else if (state.sec === 'templates') loadTemplates();
        else if (window.C1EmrHis) window.C1EmrHis.loadSection(state.sec);
    }
    if ($('c1e-refresh-btn')) $('c1e-refresh-btn').addEventListener('click', refreshActiveScreen);
    if ($('c1e-post-refresh-btn')) $('c1e-post-refresh-btn').addEventListener('click', loadPost);
    if ($('c1e-dept-reload')) $('c1e-dept-reload').addEventListener('click', loadPost);

    /* ---------- 1C Sections Ribbon, Secondary Function Bar & Bottom MDI Taskbar ---------- */
    var SECTION_GROUPS = {
        post: 'desktop',
        beds: 'registry',
        outpatient: 'registry',
        exec: 'exec',
        operations: 'dept',
        templates: 'dept',
        icd10: 'dept',
        stats: 'stats',
        ehrhub: 'organizer',
        patient: 'patient'
    };

    var FUNC_MENUS = {
        registry: [
            { sec: 'beds', label: '🛏 საწოლფონდი და მიმღები (ADT)' },
            { sec: 'outpatient', label: '📅 ამბულატორიული ჩაწერა / პოლიკლინიკა' }
        ],
        dept: [
            { sec: 'operations', label: '🔪 ოპერაციებისა და კათლაბის ჟურნალი' },
            { sec: 'templates', label: '📑 სამედიცინო შაბლონები (ШМД)' },
            { sec: 'icd10', label: '📘 ICD-10 დიაგნოზების ცნობარი' }
        ],
        organizer: [
            { sec: 'ehrhub', label: '☁️ MoH EHR (066/უ) კონტროლი და 1C სინქრონიზაცია' }
        ]
    };

    function renderFuncBar(sec) {
        var grp = SECTION_GROUPS[sec] || '';
        var items = FUNC_MENUS[grp];
        var bar = $('c1e-func-bar');
        if (!bar) return;
        if (!items || !items.length) {
            bar.hidden = true;
            bar.innerHTML = '';
            return;
        }
        bar.innerHTML = items.map(function (it) {
            return '<button type="button" class="c1e-func-link' + (it.sec === sec ? ' active' : '') + '" data-fsec="' + it.sec + '">' + esc(it.label) + '</button>';
        }).join('');
        bar.hidden = false;
        bar.querySelectorAll('[data-fsec]').forEach(function (b) {
            b.addEventListener('click', function () { switchSec(b.getAttribute('data-fsec')); });
        });
    }

    function saveCurrentPatientTabState() {
        if (!state.pkey) return;
        var tab = state.openTabs.find(function (t) { return t.pkey === state.pkey; });
        if (tab) {
            tab.ckey = state.ckey;
            tab.patData = state.patData;
            tab.patSub = state.patSub;
            tab.docKey = state.docKey;
            tab.docData = state.docData;
        }
    }

    function renderTaskbar() {
        var bar = $('c1e-taskbar');
        if (!bar) return;
        var postAct = state.sec === 'post' ? ' active' : '';
        var html = '<button type="button" class="c1e-task-tab' + postAct + '" data-tpost="1">🖥 სტაციონარული განყოფილების პოსტი</button>';
        state.openTabs.forEach(function (t, idx) {
            var isAct = (state.sec === 'patient' && state.pkey === t.pkey) ? ' active' : '';
            html += '<span class="c1e-task-tab' + isAct + '" data-tidx="' + idx + '">' +
                '<span>📋 ' + esc(t.label) + '</span>' +
                '<button type="button" class="c1e-task-x" data-tx="' + idx + '" title="ფანჯრის დახურვა">×</button>' +
                '</span>';
        });
        bar.innerHTML = html;
        var pBtn = bar.querySelector('[data-tpost]');
        if (pBtn) pBtn.addEventListener('click', function () { saveCurrentPatientTabState(); switchSec('post'); });
        bar.querySelectorAll('[data-tidx]').forEach(function (el) {
            el.addEventListener('click', function (e) {
                if (e.target.hasAttribute('data-tx')) return;
                var t = state.openTabs[Number(el.getAttribute('data-tidx'))];
                if (!t) return;
                saveCurrentPatientTabState();
                state.pkey = t.pkey;
                state.ckey = t.ckey;
                state.patData = t.patData;
                state.patSub = t.patSub || 'docs';
                state.docKey = t.docKey || '';
                state.docData = t.docData || null;
                $('c1e-pat-nav').hidden = false;
                if ($('c1e-pat-nav-lbl')) $('c1e-pat-nav-lbl').textContent = t.shortName || 'პაციენტი';
                switchSec('patient');
                if (state.patData) {
                    renderPatientHeader();
                    renderPatientBody();
                } else {
                    openPatient(t.pkey, t.ckey, state.patSub, true);
                }
            });
        });
        bar.querySelectorAll('[data-tx]').forEach(function (xb) {
            xb.addEventListener('click', function (e) {
                e.stopPropagation();
                var idx = Number(xb.getAttribute('data-tx'));
                var closing = state.openTabs[idx];
                state.openTabs.splice(idx, 1);
                if (closing && closing.pkey === state.pkey) {
                    if (state.openTabs.length) {
                        var nxt = state.openTabs[state.openTabs.length - 1];
                        state.pkey = nxt.pkey; state.ckey = nxt.ckey; state.patData = nxt.patData;
                        state.patSub = nxt.patSub || 'docs'; state.docKey = nxt.docKey || ''; state.docData = nxt.docData || null;
                        if (state.sec === 'patient') { renderPatientHeader(); renderPatientBody(); }
                    } else {
                        state.pkey = ''; state.patData = null;
                        $('c1e-pat-nav').hidden = true;
                        if (state.sec === 'patient') switchSec('post');
                    }
                }
                renderTaskbar();
            });
        });
    }

    function switchSec(sec) {
        state.sec = sec;
        var grp = SECTION_GROUPS[sec] || sec;
        document.querySelectorAll('.c1e-sec-tile').forEach(function (b) {
            b.classList.toggle('active', b.getAttribute('data-ribbon') === grp);
        });
        document.querySelectorAll('.c1e-nav-tab').forEach(function (b) {
            b.classList.toggle('active', b.getAttribute('data-sec') === sec);
        });
        ['post', 'beds', 'exec', 'patient', 'operations', 'outpatient', 'stats', 'ehrhub', 'templates', 'icd10'].forEach(function (s) {
            var el = $('c1e-sec-' + s);
            if (el) el.hidden = (s !== sec);
        });
        renderFuncBar(sec);
        renderTaskbar();
        if (sec === 'templates' && !state.templates.length) loadTemplates();
        if (window.C1EmrHis && ['beds', 'exec', 'operations', 'outpatient', 'stats', 'ehrhub'].indexOf(sec) >= 0) {
            window.C1EmrHis.loadSection(sec);
        }
    }

    document.querySelectorAll('.c1e-sec-tile').forEach(function (b) {
        b.addEventListener('click', function () { switchSec(b.getAttribute('data-sec')); });
    });
    document.querySelectorAll('.c1e-nav-tab').forEach(function (b) {
        b.addEventListener('click', function () { switchSec(b.getAttribute('data-sec')); });
    });

    function loadLookups() {
        return apiGet('/api/1c/emr/lookups/').then(function (d) {
            var sel = $('c1e-dept-sel');
            if (!sel) return;
            sel.innerHTML = '<option value="">ყველა განყოფილება</option>';
            (d.departments || []).forEach(function (it) {
                var opt = document.createElement('option');
                opt.value = it.ref_key;
                opt.textContent = it.display_name || it.name;
                sel.appendChild(opt);
            });
            if (state.deptKey) {
                sel.value = state.deptKey;
                if (sel.value !== state.deptKey) state.deptKey = '';
            }
        }).catch(function () {});
    }

    /* ---------- Screen 1: Inpatient Post ("სტაციონარული განყოფილების პოსტი") ---------- */
    function syncPostButtons() {
        var has = Boolean(state.selRow);
        ['c1e-open-docs-btn', 'c1e-open-labs-btn', 'c1e-open-066-btn', 'c1e-open-hosp-btn',
         'c1e-post-ward-btn', 'c1e-post-doc-btn', 'c1e-post-xfer-btn',
         'c1e-post-vit-btn', 'c1e-post-dis-btn'].forEach(function (id) {
            if ($(id)) $(id).disabled = !has;
        });
    }

    document.querySelectorAll('#c1e-post-tabs .c1e-seg-btn').forEach(function (btn) {
        btn.addEventListener('click', function () {
            document.querySelectorAll('#c1e-post-tabs .c1e-seg-btn').forEach(function (b) { b.classList.remove('active'); });
            btn.classList.add('active');
            state.postTab = btn.getAttribute('data-ptab');
            var isSearch = state.postTab === 'search';
            $('c1e-post-filters').hidden = isSearch;
            $('c1e-search-bar').hidden = !isSearch;
            state.selRow = null; state.selIdx = -1;
            syncPostButtons();
            if (!isSearch) loadPost();
            else {
                $('c1e-post-tbody').innerHTML = '<tr><td colspan="8" class="c1e-empty">შეიყვანეთ პირადი № (11 ციფრი), ბარათის № ან გვარი და დააჭირეთ „ძებნა 1C-ში“.</td></tr>';
                $('c1e-post-count').textContent = '';
                $('c1e-global-q').focus();
            }
        });
    });

    if ($('c1e-dept-sel')) {
        $('c1e-dept-sel').addEventListener('change', function () {
            state.deptKey = $('c1e-dept-sel').value;
            try { localStorage.setItem('c1e_dept', state.deptKey); } catch (e) {}
            loadPost();
        });
    }
    if ($('c1e-post-flt')) $('c1e-post-flt').addEventListener('input', renderPostRows);
    if ($('c1e-focus-find-btn')) {
        $('c1e-focus-find-btn').addEventListener('click', function () {
            var targetInp = state.postTab === 'search' ? $('c1e-global-q') : $('c1e-post-flt');
            if (targetInp) { targetInp.focus(); targetInp.select(); }
        });
    }
    if ($('c1e-clear-find-btn')) {
        $('c1e-clear-find-btn').addEventListener('click', function () {
            if ($('c1e-post-flt')) $('c1e-post-flt').value = '';
            renderPostRows();
        });
    }
    if ($('c1e-only-mine')) {
        $('c1e-only-mine').addEventListener('change', function () {
            state.onlyMine = $('c1e-only-mine').checked;
            renderPostRows();
        });
    }
    if ($('c1e-global-btn')) $('c1e-global-btn').addEventListener('click', runGlobalSearch);
    if ($('c1e-global-q')) $('c1e-global-q').addEventListener('keydown', function (e) { if (e.key === 'Enter') runGlobalSearch(); });

    if ($('c1e-open-docs-btn')) $('c1e-open-docs-btn').addEventListener('click', function () { if (state.selRow) openPatient(state.selRow.patient_key, state.selRow.card_key || '', 'docs'); });
    if ($('c1e-open-labs-btn')) $('c1e-open-labs-btn').addEventListener('click', function () { if (state.selRow) openPatient(state.selRow.patient_key, state.selRow.card_key || '', 'labs'); });
    if ($('c1e-open-066-btn')) $('c1e-open-066-btn').addEventListener('click', function () { if (state.selRow) openPatient(state.selRow.patient_key, state.selRow.card_key || '', 'form066'); });
    if ($('c1e-open-hosp-btn')) $('c1e-open-hosp-btn').addEventListener('click', function () { if (state.selRow) openPatient(state.selRow.patient_key, state.selRow.card_key || '', 'hosp'); });
    if ($('c1e-post-ward-btn')) $('c1e-post-ward-btn').addEventListener('click', function () { if (state.selRow && window.C1EmrHis) window.C1EmrHis.openPostAction(state.selRow, 'transfer'); });
    if ($('c1e-post-doc-btn')) $('c1e-post-doc-btn').addEventListener('click', function () { if (state.selRow && window.C1EmrHis) window.C1EmrHis.openPostAction(state.selRow, 'doctor_change'); });
    if ($('c1e-post-xfer-btn')) $('c1e-post-xfer-btn').addEventListener('click', function () { if (state.selRow && window.C1EmrHis) window.C1EmrHis.openPostAction(state.selRow, 'transfer'); });
    if ($('c1e-post-dis-btn')) $('c1e-post-dis-btn').addEventListener('click', function () { if (state.selRow && window.C1EmrHis) window.C1EmrHis.openPostAction(state.selRow, 'discharge'); });
    if ($('c1e-post-vit-btn')) $('c1e-post-vit-btn').addEventListener('click', function () { if (state.selRow && window.C1EmrHis) window.C1EmrHis.openPostVitals(state.selRow); });

    /* Column Sorting */
    document.querySelectorAll('#c1e-post-table thead th.sortable').forEach(function (th) {
        th.addEventListener('click', function () {
            var col = th.getAttribute('data-sort');
            if (state.sortCol === col) state.sortAsc = !state.sortAsc;
            else { state.sortCol = col; state.sortAsc = (col !== 'period'); }
            document.querySelectorAll('#c1e-post-table thead th.sortable').forEach(function (h) {
                var base = h.textContent.replace(/\s*[▴▾]$/, '');
                if (h.getAttribute('data-sort') === state.sortCol) h.textContent = base + (state.sortAsc ? ' ▴' : ' ▾');
                else h.textContent = base;
            });
            renderPostRows();
        });
    });

    function loadPost() {
        var tb = $('c1e-post-tbody');
        tb.innerHTML = '<tr><td colspan="8" class="c1e-empty">იტვირთება 1C-დან...</td></tr>';
        state.selRow = null; state.selIdx = -1;
        syncPostButtons();
        var qs = '?post_tab=' + encodeURIComponent(state.postTab) + (state.deptKey ? '&department_key=' + encodeURIComponent(state.deptKey) : '');
        apiGet('/api/1c/emr/inpatients/' + qs)
            .then(function (d) { state.postItems = d.items || []; renderPostRows(); })
            .catch(function (err) { tb.innerHTML = '<tr><td colspan="8"><div class="c1e-err m-2">' + esc(err.message) + '</div></td></tr>'; });
    }

    function runGlobalSearch() {
        var q = ($('c1e-global-q').value || '').trim();
        if (!q) return;
        var tb = $('c1e-post-tbody');
        tb.innerHTML = '<tr><td colspan="8" class="c1e-empty">მიმდინარეობს ძებნა 1C კარტოთეკაში...</td></tr>';
        apiGet('/api/1c/emr/patients/?q=' + encodeURIComponent(q))
            .then(function (d) { state.postItems = d.items || []; renderPostRows(); })
            .catch(function (err) { tb.innerHTML = '<tr><td colspan="8"><div class="c1e-err m-2">' + esc(err.message) + '</div></td></tr>'; });
    }

    function isMine(docName) {
        if (!docName || !state.username) return false;
        var low = docName.toLowerCase();
        return state.username.toLowerCase().split(/[\s._-]+/).some(function (p) { return p.length >= 4 && low.indexOf(p) >= 0; });
    }

    function selectPostIndex(idx, scrollIntoView) {
        if (!state.visibleRows.length) { state.selIdx = -1; state.selRow = null; syncPostButtons(); return; }
        var clamped = Math.max(0, Math.min(idx, state.visibleRows.length - 1));
        state.selIdx = clamped;
        state.selRow = state.visibleRows[clamped];
        var tb = $('c1e-post-tbody');
        if (tb) {
            tb.querySelectorAll('tr[data-idx]').forEach(function (tr) {
                var on = Number(tr.getAttribute('data-idx')) === clamped;
                tr.classList.toggle('selected', on);
                if (on && scrollIntoView && tr.scrollIntoView) tr.scrollIntoView({ block: 'nearest' });
            });
        }
        syncPostButtons();
    }

    function renderPostRows() {
        var tb = $('c1e-post-tbody');
        var flt = (($('c1e-post-flt') && $('c1e-post-flt').value) || '').trim().toLowerCase();
        var rows = state.postItems.filter(function (r) {
            if (state.postTab !== 'search' && state.onlyMine && !isMine(r.attending_doctor)) return false;
            if (state.postTab !== 'search' && flt) {
                var hay = [r.patient_name, r.card_number, r.attending_doctor, r.ward_name, r.department_name, r.post_comment].join(' ').toLowerCase();
                if (hay.indexOf(flt) < 0) return false;
            }
            return true;
        });

        var sc = state.sortCol || 'period';
        var mul = state.sortAsc ? 1 : -1;
        rows.sort(function (a, b) {
            if (sc === 'age') return ((a.age == null ? -1 : Number(a.age)) - (b.age == null ? -1 : Number(b.age))) * mul;
            var va = sc === 'period' ? String(a.period || a.card_open_date || '') : String(a[sc] || '');
            var vb = sc === 'period' ? String(b.period || b.card_open_date || '') : String(b[sc] || '');
            return va.localeCompare(vb, 'ka', { numeric: true }) * mul;
        });

        state.visibleRows = rows;
        var cntTxt = 'სულ: ' + rows.length + ' პაციენტი';
        if ($('c1e-post-count')) $('c1e-post-count').textContent = cntTxt;
        if ($('c1e-search-count')) $('c1e-search-count').textContent = state.postTab === 'search' ? cntTxt : '';

        if (!rows.length) {
            state.selRow = null; state.selIdx = -1; syncPostButtons();
            tb.innerHTML = '<tr><td colspan="8" class="c1e-empty">პაციენტები ვერ მოიძებნა.</td></tr>';
            return;
        }
        tb.innerHTML = rows.map(function (r, i) {
            var dept = state.postTab === 'transferred' && clean(r.prev_department_name)
                ? (r.prev_department_name + ' → ' + (r.department_name || ''))
                : (clean(r.department_name) || '');
            var cmt = clean(r.post_comment);
            return '<tr data-idx="' + i + '">' +
                '<td>' + esc(r.patient_name || '—') + '</td>' +
                '<td>' + esc(clean(r.card_number) || '') + '</td>' +
                '<td>' + (r.age != null ? esc(r.age) : '') + '</td>' +
                '<td>' + esc(clean(r.attending_doctor) || '') + '</td>' +
                '<td>' + esc(clean(r.ward_name) || '') + '</td>' +
                '<td>' + fmtDate(r.period || r.card_open_date) + '</td>' +
                '<td>' + esc(dept) + '</td>' +
                '<td class="c1e-col-comment js-post-cmt" data-idx="' + i + '" title="დააწკაპეთ კომენტარის ჩასაწერად">' + esc(cmt) + '</td>' +
                '</tr>';
        }).join('');

        tb.querySelectorAll('tr[data-idx]').forEach(function (tr) {
            var idx = Number(tr.getAttribute('data-idx'));
            var r = rows[idx];
            tr.addEventListener('click', function () { selectPostIndex(idx, false); });
            tr.addEventListener('dblclick', function () { openPatient(r.patient_key, r.card_key || '', 'docs'); });
            tr.addEventListener('contextmenu', function (e) {
                e.preventDefault();
                selectPostIndex(idx, false);
                showPostContextMenu(e.clientX, e.clientY, r);
            });
        });
        tb.querySelectorAll('.js-post-cmt').forEach(function (td) {
            td.addEventListener('click', function (e) {
                var idx = Number(td.getAttribute('data-idx'));
                selectPostIndex(idx, false);
                e.stopPropagation();
                if (window.C1EmrHis) window.C1EmrHis.editPostComment(rows[idx]);
            });
        });
        selectPostIndex(0, false);
    }

    /* ---------- Right-Click 1C Context Menu ---------- */
    function closeContextMenu() {
        var cm = $('c1e-ctx-menu');
        if (cm) cm.hidden = true;
    }
    document.addEventListener('click', function () {
        closeContextMenu();
        document.querySelectorAll('.c1e-dd-menu').forEach(function (m) { m.hidden = true; });
    });

    function showPostContextMenu(x, y, row) {
        var cm = $('c1e-ctx-menu');
        if (!cm || !row) return;
        cm.innerHTML =
            '<button type="button" class="c1e-dd-item" data-act="docs"><strong>📂 სამედიცინო დოკუმენტების სია</strong> <span class="c1e-muted">Enter</span></button>' +
            '<div class="c1e-dd-sep"></div>' +
            '<button type="button" class="c1e-dd-item" data-act="new_daily">⊕ ახალი დღიური ჩანაწერი</button>' +
            '<button type="button" class="c1e-dd-item" data-act="new_f100">⊕ ახალი ფორმა № IV-100/ა</button>' +
            '<button type="button" class="c1e-dd-item" data-act="orders">🧪 კვლევის / TerraLab შეკვეთა</button>' +
            '<button type="button" class="c1e-dd-item" data-act="mar">💊 დანიშნულების ფურცელი (MAR)</button>' +
            '<div class="c1e-dd-sep"></div>' +
            '<button type="button" class="c1e-dd-item" data-act="ward">🛏 პალატის ცვლილება / გადაყვანა</button>' +
            '<button type="button" class="c1e-dd-item" data-act="doc">👨‍⚕️ მკურნალი ექიმის შეცვლა</button>' +
            '<button type="button" class="c1e-dd-item" data-act="vit">🌡 ფიზიკალური მონაცემები</button>' +
            '<button type="button" class="c1e-dd-item" data-act="cmt">✎ პოსტის კომენტარი</button>' +
            '<button type="button" class="c1e-dd-item" data-act="labs">📊 ანალიზების დინამიკა</button>' +
            '<button type="button" class="c1e-dd-item" data-act="dis">🚪 სტაციონარიდან გაწერა</button>';
        cm.style.left = Math.min(x, window.innerWidth - 270) + 'px';
        cm.style.top = Math.min(y, window.innerHeight - 320) + 'px';
        cm.hidden = false;
        cm.querySelectorAll('[data-act]').forEach(function (b) {
            b.addEventListener('click', function () {
                var act = b.getAttribute('data-act');
                closeContextMenu();
                if (act === 'docs') openPatient(row.patient_key, row.card_key || '', 'docs');
                else if (act === 'orders') openPatient(row.patient_key, row.card_key || '', 'orders');
                else if (act === 'mar') openPatient(row.patient_key, row.card_key || '', 'mar');
                else if (act === 'labs') openPatient(row.patient_key, row.card_key || '', 'labs');
                else if (act === 'new_daily') {
                    openPatient(row.patient_key, row.card_key || '', 'docs');
                    setTimeout(function () { if (window.C1EmrEditor) window.C1EmrEditor.openNew('daily_note'); }, 350);
                } else if (act === 'new_f100') {
                    openPatient(row.patient_key, row.card_key || '', 'docs');
                    setTimeout(function () { if (window.C1EmrEditor) window.C1EmrEditor.openNew('form_100'); }, 350);
                } else if (act === 'ward' && window.C1EmrHis) window.C1EmrHis.openPostAction(row, 'transfer');
                else if (act === 'doc' && window.C1EmrHis) window.C1EmrHis.openPostAction(row, 'doctor_change');
                else if (act === 'vit' && window.C1EmrHis) window.C1EmrHis.openPostVitals(row);
                else if (act === 'cmt' && window.C1EmrHis) window.C1EmrHis.editPostComment(row);
                else if (act === 'dis' && window.C1EmrHis) window.C1EmrHis.openPostAction(row, 'discharge');
            });
        });
    }

    /* ---------- Desktop Keyboard Shortcuts ---------- */
    document.addEventListener('keydown', function (e) {
        if (!state.auth) return;
        var inModal = ($('c1e-editor-modal') && !$('c1e-editor-modal').hidden) || ($('c1e-doc-modal') && !$('c1e-doc-modal').hidden);
        if (e.key === 'Escape') {
            closeContextMenu();
            if ($('c1e-doc-modal') && !$('c1e-doc-modal').hidden) { $('c1e-doc-modal').hidden = true; e.preventDefault(); }
            return;
        }
        if (inModal) return;
        var tag = (e.target && e.target.tagName) ? e.target.tagName.toUpperCase() : '';
        var inInput = tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT';

        if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'f') {
            if (state.sec === 'post') {
                e.preventDefault();
                var fi = state.postTab === 'search' ? $('c1e-global-q') : $('c1e-post-flt');
                if (fi) { fi.focus(); fi.select(); }
            } else if (state.sec === 'patient' && state.patSub === 'docs' && $('c1e-tree-q')) {
                e.preventDefault();
                $('c1e-tree-q').focus();
                $('c1e-tree-q').select();
            }
            return;
        }
        if (e.key === 'F5') {
            e.preventDefault();
            refreshActiveScreen();
            return;
        }
        if (!inInput && state.sec === 'post' && state.visibleRows.length) {
            if (e.key === 'ArrowDown') { e.preventDefault(); selectPostIndex(state.selIdx + 1, true); }
            else if (e.key === 'ArrowUp') { e.preventDefault(); selectPostIndex(state.selIdx - 1, true); }
            else if (e.key === 'Enter' && state.selRow) { e.preventDefault(); openPatient(state.selRow.patient_key, state.selRow.card_key || '', 'docs'); }
            else if (e.key === 'F2' && state.selRow && window.C1EmrHis) { e.preventDefault(); window.C1EmrHis.editPostComment(state.selRow); }
        }
    });

    /* ---------- Screen 2: Patient Medical Documents List ("პაციენტის სამედიცინო დოკუმენტების სია") ---------- */
    function jumpToSiteForm(attrName) {
        var url = root.getAttribute(attrName);
        if (!url || !state.pkey) return;
        try {
            sessionStorage.setItem('c1_autofill_pick', JSON.stringify({
                patient_key: state.pkey,
                card_key: (state.ckey && state.ckey !== 'all') ? state.ckey : ''
            }));
        } catch (e) {}
        window.location.href = url;
    }

    function upsertPatientTab(pkey, ckey, d) {
        var pName = (d && d.patient && d.patient.name) || 'პაციენტი';
        var cards = (d && d.cards) || [];
        var ac = cards.find(function (c) { return c.ref_key === d.active_card_key; }) || cards[0] || {};
        var cNum = clean(ac.number);
        var lbl = pName + (cNum ? ' (' + cNum + ')' : '');
        var shortNm = pName.split(/\s+/)[0] || 'პაციენტი';
        var existing = state.openTabs.find(function (t) { return t.pkey === pkey; });
        if (existing) {
            existing.ckey = ckey;
            existing.label = lbl;
            existing.shortName = shortNm;
            existing.patData = d;
        } else {
            if (state.openTabs.length >= 8) state.openTabs.shift();
            state.openTabs.push({ pkey: pkey, ckey: ckey, label: lbl, shortName: shortNm, patData: d, patSub: state.patSub, docKey: '', docData: null });
        }
        renderTaskbar();
    }

    function openPatient(pkey, ckey, sub, forceReload) {
        saveCurrentPatientTabState();
        var cachedTab = !forceReload ? state.openTabs.find(function (t) { return t.pkey === pkey && (!ckey || t.ckey === ckey) && t.patData; }) : null;
        state.pkey = pkey;
        state.ckey = ckey || '';
        state.patSub = sub || (cachedTab && cachedTab.patSub) || 'docs';
        state.docKey = cachedTab ? (cachedTab.docKey || '') : '';
        state.docData = cachedTab ? (cachedTab.docData || null) : null;
        state.labsData = null;
        state.dopData = null;
        $('c1e-pat-nav').hidden = false;
        switchSec('patient');

        if (cachedTab && cachedTab.patData) {
            state.patData = cachedTab.patData;
            state.ckey = state.patData.active_card_key || state.ckey;
            if ($('c1e-pat-nav-lbl')) $('c1e-pat-nav-lbl').textContent = cachedTab.shortName || 'პაციენტი';
            renderPatientHeader();
            renderPatientBody();
            renderTaskbar();
            return;
        }

        $('c1e-pat-head').innerHTML = '<div class="c1e-card"><span class="c1e-muted">იტვირთება პაციენტის სამედიცინო დოკუმენტების სია...</span></div>';
        $('c1e-pat-body').innerHTML = '';
        var patUrl = (pkey && pkey.indexOf('local-pat:') === 0)
            ? ('/api/1c/emr/local-patient/' + encodeURIComponent(pkey.slice(10)) + '/')
            : ('/api/1c/emr/patient/?patient_key=' + encodeURIComponent(pkey) + (state.ckey ? '&card_key=' + encodeURIComponent(state.ckey) : ''));
        apiGet(patUrl)
            .then(function (d) {
                state.patData = d;
                state.ckey = d.active_card_key || '';
                upsertPatientTab(pkey, state.ckey, d);
                if ($('c1e-pat-nav-lbl')) $('c1e-pat-nav-lbl').textContent = ((d.patient && d.patient.name) || 'პაციენტი').split(/\s+/)[0];
                renderPatientHeader();
                renderPatientBody();
            })
            .catch(function (err) {
                $('c1e-pat-head').innerHTML = '<div class="c1e-err">' + esc(err.message) + '</div>';
            });
    }

    function buildCascadingDocMenuHtml() {
        return '<div class="c1e-dd-menu" id="c1e-newdoc-menu" hidden>' +
            '<div class="c1e-dd-sub-wrap">' +
            '  <button type="button" class="c1e-dd-item"><span>ანგიოლოგია / სისხლძარღვთა ქირურგია</span><span>▸</span></button>' +
            '  <div class="c1e-dd-submenu">' +
            '    <button type="button" class="c1e-dd-item" data-new-doc="daily_note">მკურნალი ექიმის ჩანაწერი (ანგიოლოგია)</button>' +
            '    <button type="button" class="c1e-dd-item" data-new-doc="admission_exam">წინასაოპერაციო / მიმღები ეპიკრიზი (ანგიოლოგია)</button>' +
            '    <button type="button" class="c1e-dd-item" data-new-doc="operative_report">ოპერაციის ოქმი (სისხლძარღვთა ქირურგია)</button>' +
            '    <button type="button" class="c1e-dd-item" data-new-doc="surgical_brigade">საოპერაციო ბრიგადა</button>' +
            '  </div>' +
            '</div>' +
            '<div class="c1e-dd-sub-wrap">' +
            '  <button type="button" class="c1e-dd-item"><span>კათეტერიზაციის ლაბორატორია</span><span>▸</span></button>' +
            '  <div class="c1e-dd-submenu">' +
            '    <button type="button" class="c1e-dd-item" data-new-doc="cathlab_report">ოპერაციის ოქმი — კათლაბი 2</button>' +
            '    <button type="button" class="c1e-dd-item" data-new-doc="surgical_brigade">საოპერაციო ბრიგადა (კათლაბი)</button>' +
            '  </div>' +
            '</div>' +
            '<div class="c1e-dd-sub-wrap">' +
            '  <button type="button" class="c1e-dd-item"><span>პოსტოპერაციული ინტენსიური / ანესთეზია</span><span>▸</span></button>' +
            '  <div class="c1e-dd-submenu">' +
            '    <button type="button" class="c1e-dd-item" data-new-doc="anesthesia_record">გაუტკივარების ოქმი</button>' +
            '    <button type="button" class="c1e-dd-item" data-new-doc="transfusion_protocol">სისხლის გადასხმის ოქმი</button>' +
            '    <button type="button" class="c1e-dd-item" data-new-doc="daily_note">რეანიმატოლოგის დღიური</button>' +
            '  </div>' +
            '</div>' +
            '<div class="c1e-dd-sep"></div>' +
            '<button type="button" class="c1e-dd-item" data-new-doc="daily_note">დღიური (მორიგე, მკურნალი ექიმის ჩანაწერი)</button>' +
            '<button type="button" class="c1e-dd-item" data-new-doc="form_100"><strong>ფორმა N IV-100/ა</strong></button>' +
            '<button type="button" class="c1e-dd-item" data-new-doc="operative_report">ოპერაციის ოქმი (ახალი)</button>' +
            '<button type="button" class="c1e-dd-item" data-new-doc="cathlab_report">ჩარევის ოქმი (ენდოვასკულური)</button>' +
            '<button type="button" class="c1e-dd-item" data-new-doc="surgical_brigade">საოპერაციო ბრიგადა</button>' +
            '<button type="button" class="c1e-dd-item" data-new-doc="manipulation_report">მანიპულაციის ოქმი</button>' +
            '<button type="button" class="c1e-dd-item" data-new-doc="anesthesia_record">გაუტკივარების ოქმი</button>' +
            '<button type="button" class="c1e-dd-item" data-new-doc="transfusion_protocol">სისხლის და კომპონენტების გადასხმის ოქმი</button>' +
            '<button type="button" class="c1e-dd-item" data-new-doc="epicrisis">გაწერის / გადაყვანის / ეტაპური ეპიკრიზი</button>' +
            '<button type="button" class="c1e-dd-item" data-new-doc="consultation">სპეციალისტის კონსულტაცია</button>' +
            '<button type="button" class="c1e-dd-item" data-new-doc="histopathology_referral">ჰისტომორფოლოგიური მიმართვა</button>' +
            '<button type="button" class="c1e-dd-item" data-new-doc="form_066">ფორმა № 066/უ (სტატისტიკური ბარათი)</button>' +
            '<div class="c1e-dd-sep"></div>' +
            '<button type="button" class="c1e-dd-item" data-goto-sub="orders">🧪 მომსახურებების დანიშვნა (TerraLab)</button>' +
            '<button type="button" class="c1e-dd-item" data-goto-sub="mar">💊 დანიშნულების ფურცელი (MAR)</button>' +
            '</div>';
    }

    function renderPatientHeader() {
        var d = state.patData;
        if (!d) return;
        var p = d.patient || {};
        var cards = d.cards || [];
        var pills = cards.map(function (c) {
            var on = c.ref_key === d.active_card_key ? ' active' : '';
            var st = clean(c.type_name) || (c.close_date ? 'დახურული' : 'სტაციონარული ბარათი');
            return '<button type="button" class="c1e-card-pill' + on + '" data-ck="' + esc(c.ref_key) + '">' + esc(c.number || '—') + ' от ' + fmtDate(c.date) + ', ' + esc(st) + '</button>';
        }).join('');
        if (cards.length > 1) {
            pills = '<button type="button" class="c1e-card-pill' + (d.active_card_key === 'all' ? ' active' : '') + '" data-ck="all">ყველა ბარათი (' + cards.length + ')</button>' + pills;
        }

        $('c1e-pat-head').innerHTML =
            '<div class="d-flex flex-wrap align-items-center justify-content-between gap-2 mb-1">' +
            '  <h2 class="c1e-form-title m-0">პაციენტის სამედიცინო დოკუმენტების სია — ' + esc(p.name || 'პაციენტი') + '</h2>' +
            '  <div class="d-flex flex-wrap gap-1 align-items-center">' +
            '    <span class="c1e-muted me-1">საიტის ფორმაში გადატანა:</span>' +
            '    <button type="button" class="c1e-btn xs" data-jump="data-url-niv">+ დანიშნულება</button>' +
            '    <button type="button" class="c1e-btn xs" data-jump="data-url-preop">+ წინასაოპერაციო</button>' +
            '    <button type="button" class="c1e-btn xs" data-jump="data-url-board">+ დაფაზე</button>' +
            '    <button type="button" class="c1e-btn xs" data-jump="data-url-case">+ ქეისი</button>' +
            '    <button type="button" class="c1e-btn xs" data-jump="data-url-blood">+ სისხლი</button>' +
            '    <button type="button" class="c1e-btn xs" data-jump="data-url-consent">+ თანხმობა</button>' +
            '  </div>' +
            '</div>' +
            '<div class="c1e-pat-strip">' +
            '  <div class="c1e-muted">' +
                 (p.person_id ? 'პირადი №: <strong>' + esc(p.person_id) + '</strong> · ' : '') +
                 (p.age != null ? 'ასაკი: <strong>' + esc(p.age) + ' წ.</strong> · ' : '') +
                 'დაბ.: <strong>' + fmtDate(p.birth_date) + '</strong> · სქესი: <strong>' + esc(fmtGender(p.gender)) + '</strong>' +
                 (p.phone ? ' · ტელ: <strong>' + esc(p.phone) + '</strong>' : '') +
            '  </div>' +
            '  <div class="c1e-card-pills"><span class="c1e-muted">სამედიცინო ბარათი:</span>' + (pills || '<span class="c1e-muted">—</span>') + '</div>' +
            '</div>' +
            '<div class="c1e-folder-tabs" id="c1e-pat-tabs">' +
            '  <button type="button" class="c1e-seg-btn' + (state.patSub === 'docs' ? ' active' : '') + '" data-sub="docs">სამედიცინო დოკუმენტები (' + (d.medical_documents || []).length + ')</button>' +
            '  <button type="button" class="c1e-seg-btn' + (state.patSub === 'orders' ? ' active' : '') + '" data-sub="orders">მომსახურებების დანიშვნა / TerraLab</button>' +
            '  <button type="button" class="c1e-seg-btn' + (state.patSub === 'mar' ? ' active' : '') + '" data-sub="mar">დანიშნულების ფურცელი (MAR)</button>' +
            '  <button type="button" class="c1e-seg-btn' + (state.patSub === 'vitals' ? ' active' : '') + '" data-sub="vitals">ფიზიკალური მონაცემები</button>' +
            '  <button type="button" class="c1e-seg-btn' + (state.patSub === 'labs' ? ' active' : '') + '" data-sub="labs">ანალიზების დინამიკა</button>' +
            '  <button type="button" class="c1e-seg-btn' + (state.patSub === 'dopplers' ? ' active' : '') + '" data-sub="dopplers">დოპლერები</button>' +
            '  <button type="button" class="c1e-seg-btn' + (state.patSub === 'form066' ? ' active' : '') + '" data-sub="form066">ფორმა 066/უ (' + (d.forms_066 || []).length + ')</button>' +
            '  <button type="button" class="c1e-seg-btn' + (state.patSub === 'hosp' ? ' active' : '') + '" data-sub="hosp">ჰოსპიტალიზაცია (ADT)</button>' +
            '</div>';

        $('c1e-pat-head').querySelectorAll('.c1e-card-pill').forEach(function (b) {
            b.addEventListener('click', function () { openPatient(state.pkey, b.getAttribute('data-ck'), state.patSub, true); });
        });
        $('c1e-pat-head').querySelectorAll('#c1e-pat-tabs .c1e-seg-btn').forEach(function (b) {
            b.addEventListener('click', function () {
                state.patSub = b.getAttribute('data-sub');
                saveCurrentPatientTabState();
                renderPatientHeader();
                renderPatientBody();
            });
        });
        $('c1e-pat-head').querySelectorAll('[data-jump]').forEach(function (b) {
            b.addEventListener('click', function () { jumpToSiteForm(b.getAttribute('data-jump')); });
        });
    }

    function groupDocs(docs) {
        var q = state.treeQ.trim().toLowerCase();
        var map = {};
        docs.forEach(function (d) {
            if (q && ([d.template_name, d.folder_name, d.service_group, d.author, d.number, d.card_number].join(' ').toLowerCase().indexOf(q) < 0)) return;
            var f = clean(d.folder_name) || '2. სამედიცინო დოკუმენტები';
            (map[f] = map[f] || []).push(d);
        });
        return Object.keys(map).sort(function (a, b) { return a.localeCompare(b, 'ka', { numeric: true }); })
            .map(function (f) { return { folder: f, items: map[f] }; });
    }

    function renderPatientBody() {
        var host = $('c1e-pat-body');
        var d = state.patData;
        if (!d) return;

        if (state.patSub === 'docs') {
            host.innerHTML =
                '<div class="c1e-form-frame">' +
                '  <div class="c1e-cmdbar d-print-none">' +
                '    <div class="c1e-cmd-group">' +
                '      <button type="button" class="c1e-cmd-btn" id="c1e-back-post">← პოსტზე</button>' +
                '      <span class="c1e-cmd-sep"></span>' +
                '      <button type="button" class="c1e-cmd-btn" id="c1e-pat-reload" title="განახლება">🔄</button>' +
                '      <button type="button" class="c1e-cmd-btn" id="c1e-exp-all" title="ყველა საქაღალდის გაშლა">⊟</button>' +
                '      <button type="button" class="c1e-cmd-btn" id="c1e-col-all" title="ყველა საქაღალდის ჩაკეცვა">⊞</button>' +
                '      <input type="text" id="c1e-tree-q" class="c1e-inp" style="width:200px;padding:2px 6px" value="' + esc(state.treeQ) + '" placeholder="🔍 ძებნა...">' +
                '      <button type="button" class="c1e-cmd-btn" id="c1e-open-sel-doc" title="არჩეული დოკუმენტის სრულ ფანჯარაში გახსნა">✏️ გახსნა</button>' +
                '      <span class="c1e-cmd-sep"></span>' +
                '      <div class="c1e-dd-wrap">' +
                '        <button type="button" class="c1e-cmd-btn is-default is-green-add" id="c1e-newdoc-dd-btn"><span class="c1e-plus-ico">+</span> სამედიცინო დოკუმენტი ▾</button>' +
                         buildCascadingDocMenuHtml() +
                '      </div>' +
                '      <button type="button" class="c1e-cmd-btn" id="c1e-batch-print-btn">📑 დოკუმენტების ბეჭდვა</button>' +
                '      <button type="button" class="c1e-cmd-btn" id="c1e-pat-adt-btn">⇄ გადაყვანა / გაწერა</button>' +
                '    </div>' +
                '    <div class="c1e-cmd-group">' +
                '      <button type="button" class="c1e-cmd-btn" id="c1e-toggle-preview">' + (state.showPreview ? '📐 სრული ცხრილი' : '📐 წინასწარი ხედი') + '</button>' +
                '    </div>' +
                '  </div>' +
                '  <div class="c1e-doc-workspace' + (state.showPreview ? '' : ' no-preview') + '" id="c1e-doc-ws">' +
                '    <div class="c1e-side d-print-none">' +
                '      <div class="c1e-side-scroll">' +
                '        <table class="c1e-table">' +
                '          <thead><tr>' +
                '            <th>თარიღი</th>' +
                '            <th>შაბლონი</th>' +
                '            <th>სამედიცინო ბარათი</th>' +
                '            <th>პაციენტი</th>' +
                '            <th>სტატუსი</th>' +
                '            <th>ჯგუფი / ექიმი</th>' +
                '            <th>№ / შტრიხკოდი</th>' +
                '          </tr></thead>' +
                '          <tbody id="c1e-tree-tbody"></tbody>' +
                '        </table>' +
                '      </div>' +
                '    </div>' +
                '    <div class="c1e-main-pane" id="c1e-doc-pane"' + (state.showPreview ? '' : ' hidden') + '>' +
                '      <div class="c1e-empty">აირჩიეთ დოკუმენტი მარცხნიდან წინასწარი ნახვისთვის (ან 2× დააწკაპეთ სრულ ფანჯარაში გასახსნელად).</div>' +
                '    </div>' +
                '  </div>' +
                '</div>';

            $('c1e-back-post').addEventListener('click', function () { saveCurrentPatientTabState(); switchSec('post'); });
            $('c1e-pat-reload').addEventListener('click', function () { openPatient(state.pkey, state.ckey, 'docs', true); });
            $('c1e-tree-q').addEventListener('input', function (e) { state.treeQ = e.target.value; renderDocTree(); });
            $('c1e-exp-all').addEventListener('click', function () { state.collapsed.clear(); renderDocTree(); });
            $('c1e-col-all').addEventListener('click', function () {
                groupDocs(d.medical_documents || []).forEach(function (g) { state.collapsed.add(g.folder); });
                renderDocTree();
            });
            $('c1e-open-sel-doc').addEventListener('click', function () {
                if (state.docKey) loadDoc(state.docKey, true);
            });
            $('c1e-toggle-preview').addEventListener('click', function () {
                state.showPreview = !state.showPreview;
                try { localStorage.setItem('c1e_preview', state.showPreview ? '1' : '0'); } catch (e) {}
                renderPatientBody();
            });
            var ddBtn = $('c1e-newdoc-dd-btn');
            var ddMenu = $('c1e-newdoc-menu');
            ddBtn.addEventListener('click', function (e) {
                e.stopPropagation();
                ddMenu.hidden = !ddMenu.hidden;
            });
            ddMenu.addEventListener('click', function (e) { e.stopPropagation(); });
            ddMenu.querySelectorAll('[data-new-doc]').forEach(function (b) {
                b.addEventListener('click', function () {
                    ddMenu.hidden = true;
                    if (window.C1EmrEditor) window.C1EmrEditor.openNew(b.getAttribute('data-new-doc'));
                });
            });
            ddMenu.querySelectorAll('[data-goto-sub]').forEach(function (b) {
                b.addEventListener('click', function () {
                    ddMenu.hidden = true;
                    state.patSub = b.getAttribute('data-goto-sub');
                    renderPatientHeader();
                    renderPatientBody();
                });
            });
            $('c1e-batch-print-btn').addEventListener('click', function () {
                var keys = Array.from(state.checkedDocs);
                if (!keys.length && state.docKey) keys = [state.docKey];
                if (!keys.length) return;
                var pname = (d.patient && d.patient.name) || '';
                window.open('/1c/batch-print/?keys=' + encodeURIComponent(keys.join(',')) + '&patient_name=' + encodeURIComponent(pname), '_blank');
            });
            $('c1e-pat-adt-btn').addEventListener('click', function () {
                if (window.C1EmrHis) window.C1EmrHis.openAdtModal();
            });
            renderDocTree();
            if (state.showPreview && state.docKey && state.docData) {
                if (state.docKey.indexOf('local:') === 0) renderLocalDocInto($('c1e-doc-pane'), state.docData, false);
                else renderDocInto($('c1e-doc-pane'), state.docData, false);
            }
            return;
        }

        host.innerHTML = '<div class="c1e-form-frame" id="c1e-sub-frame"></div>';
        var subHost = $('c1e-sub-frame');
        if (state.patSub === 'orders' && window.C1EmrHis) { window.C1EmrHis.renderOrdersTab(subHost); return; }
        if (state.patSub === 'mar' && window.C1EmrHis) { window.C1EmrHis.renderMarTab(subHost); return; }
        if (state.patSub === 'vitals' && window.C1EmrHis) { window.C1EmrHis.renderVitalsTab(subHost); return; }
        if (state.patSub === 'labs') { renderLabsTab(subHost); return; }
        if (state.patSub === 'dopplers') { renderDopplersTab(subHost); return; }
        if (state.patSub === 'form066') { renderForm066Tab(subHost, d.forms_066 || []); return; }
        if (state.patSub === 'hosp') { renderHospTab(subHost, d.hospitalizations || [], d.discharges || []); }
    }

    function renderDocTree() {
        var tb = $('c1e-tree-tbody');
        if (!tb || !state.patData) return;
        var pName = (state.patData.patient && state.patData.patient.name) || '';
        var cardsByKey = {};
        (state.patData.cards || []).forEach(function (c) { cardsByKey[c.ref_key] = c; });
        var ac = cardsByKey[state.patData.active_card_key] || (state.patData.cards || [])[0] || {};
        var groups = groupDocs(state.patData.medical_documents || []);
        var searching = state.treeQ.trim().length > 0;
        if (!groups.length) {
            tb.innerHTML = '<tr><td colspan="7" class="c1e-empty">დოკუმენტები ვერ მოიძებნა.</td></tr>';
            return;
        }
        var html = '';
        groups.forEach(function (g) {
            var col = !searching && state.collapsed.has(g.folder);
            html += '<tr class="c1e-folder-row" data-f="' + esc(g.folder) + '">' +
                '<td colspan="7"><span class="c1e-tree-exp">' + (col ? '+' : '−') + '</span><span class="c1e-fld-ico">📁</span>' + esc(g.folder) + ' <span class="c1e-muted">(' + g.items.length + ')</span></td>' +
                '</tr>';
            if (!col) {
                g.items.forEach(function (it) {
                    var st = docStatus(it.doc_status, it.posted);
                    var locTag = it.is_local ? ' <span class="c1e-local-tag">HIS · ' + esc(it.sync_label || 'ლოკალური') + '</span>' : '';
                    var statusLbl = it.is_local ? (it.status_label || st.lbl) : st.lbl;
                    var isChk = state.checkedDocs.has(it.ref_key) ? ' checked' : '';
                    var cObj = cardsByKey[it.card_key] || ac;
                    var cardCol = clean(it.card_number || cObj.number);
                    if (cardCol && cObj.date) cardCol += ' от ' + fmtDate(cObj.date).slice(0, 10) + ', სტაციონარული ბარათი';
                    var grpOrDoc = clean(it.service_group) || clean(it.author) || '';
                    var bcOrNum = clean(it.barcode) || clean(it.number) || '';
                    html += '<tr class="js-doc-row' + (it.ref_key === state.docKey ? ' selected' : '') + '" data-dk="' + esc(it.ref_key) + '">' +
                        '<td class="c1e-doc-indent">' +
                        '  <input type="checkbox" class="js-doc-chk me-1" data-dk="' + esc(it.ref_key) + '"' + isChk + '>' +
                        '  <span class="c1e-doc-ico' + (st.ok ? '' : ' pending') + '">' + (st.ok ? '☑' : '📄') + '</span>' +
                        fmtDate(it.template_date || it.date, true) +
                        '</td>' +
                        '<td><strong>' + esc(it.template_name) + '</strong>' + locTag + '</td>' +
                        '<td>' + esc(cardCol) + '</td>' +
                        '<td>' + esc(pName) + '</td>' +
                        '<td><span class="c1e-badge ' + (st.ok ? 'ok' : 'warn') + '">' + esc(statusLbl) + '</span></td>' +
                        '<td>' + esc(grpOrDoc) + '</td>' +
                        '<td>' + esc(bcOrNum) + '</td>' +
                        '</tr>';
                });
            }
        });
        tb.innerHTML = html;
        tb.querySelectorAll('.c1e-folder-row').forEach(function (tr) {
            tr.addEventListener('click', function () {
                var f = tr.getAttribute('data-f');
                if (state.collapsed.has(f)) state.collapsed.delete(f); else state.collapsed.add(f);
                renderDocTree();
            });
        });
        tb.querySelectorAll('.js-doc-row').forEach(function (tr) {
            tr.addEventListener('click', function () {
                var dk = tr.getAttribute('data-dk');
                if (state.showPreview) loadDoc(dk, false);
                else { state.docKey = dk; renderDocTree(); }
            });
            tr.addEventListener('dblclick', function () { loadDoc(tr.getAttribute('data-dk'), true); });
        });
        tb.querySelectorAll('.js-doc-chk').forEach(function (chk) {
            chk.addEventListener('click', function (e) {
                e.stopPropagation();
                var dk = chk.getAttribute('data-dk');
                if (chk.checked) state.checkedDocs.add(dk); else state.checkedDocs.delete(dk);
            });
        });
    }

    function loadDoc(dkey, asModal) {
        state.docKey = dkey;
        saveCurrentPatientTabState();
        renderDocTree();
        var target = asModal ? $('c1e-modal-body') : $('c1e-doc-pane');
        if (asModal) {
            $('c1e-modal-title').textContent = 'სამედიცინო დოკუმენტი';
            $('c1e-modal-sub').textContent = 'იტვირთება...';
            $('c1e-doc-modal').hidden = false;
        }
        if (dkey && dkey.indexOf('local:') === 0) {
            var luuid = dkey.slice(6);
            if (target) target.innerHTML = '<div class="c1e-empty">იტვირთება დოკუმენტი...</div>';
            apiGet('/api/1c/emr/doc/' + encodeURIComponent(luuid) + '/')
                .then(function (res) {
                    var doc = res.document;
                    state.docData = doc;
                    saveCurrentPatientTabState();
                    if (asModal) {
                        $('c1e-modal-title').textContent = doc.template_name || 'დოკუმენტი';
                        $('c1e-modal-sub').textContent = doc.number + ' (v' + doc.revision_number + ') · ' + fmtDate(doc.date, true);
                    }
                    if (target) renderLocalDocInto(target, doc, asModal);
                })
                .catch(function (err) {
                    if (target) target.innerHTML = '<div class="c1e-err">' + esc(err.message) + '</div>';
                });
            return;
        }
        if (target) target.innerHTML = '<div class="c1e-empty">იტვირთება დოკუმენტი 1C-დან...</div>';
        apiGet('/api/1c/emr/meddoc/?doc_key=' + encodeURIComponent(dkey))
            .then(function (d) {
                state.docData = d;
                saveCurrentPatientTabState();
                if (asModal) {
                    $('c1e-modal-title').textContent = d.template_name || 'დოკუმენტი';
                    $('c1e-modal-sub').textContent = '№ ' + (d.number || '') + ' · ' + fmtDate(d.template_date || d.date, true);
                }
                if (target) renderDocInto(target, d, asModal);
            })
            .catch(function (err) {
                if (target) target.innerHTML = '<div class="c1e-err">' + esc(err.message) + '</div>';
            });
    }

    function renderCleanBlocks(blocks) {
        if (!blocks || !blocks.length) return '<div class="c1e-empty">ტექსტური შიგთავსი ვერ მოიძებნა.</div>';
        return '<div class="c1e-paper">' + blocks.map(function (b) {
            if (b.kind === 'heading') return '<div class="c1e-cd-h">' + (b.html || esc(b.text)) + '</div>';
            if (b.kind === 'kv') return '<div class="c1e-cd-kv"><div class="c1e-cd-k">' + esc(b.label) + '</div><div class="c1e-cd-v">' + (b.value_html || esc(b.value)) + '</div></div>';
            if (b.kind === 'table') {
                return '<table class="c1e-cd-tbl"><tbody>' + (b.rows || []).map(function (r) {
                    return '<tr>' + r.map(function (c) { return '<td>' + (c.html || esc(c.text)) + '</td>'; }).join('') + '</tr>';
                }).join('') + '</tbody></table>';
            }
            return '<div class="c1e-cd-p">' + (b.html || esc(b.text).replace(/\n/g, '<br/>')) + '</div>';
        }).join('') + '</div>';
    }

    function renderDocInto(container, d, isModal) {
        var st = docStatus(d.status, d.posted);
        var cda = d.cda_decoded;
        var parsed = (cda && cda.parsed_xml) || null;
        var hasBlocks = parsed && parsed.clean_blocks && parsed.clean_blocks.length > 0;
        var hasSheet = parsed && parsed.sheet_html && parsed.sheet_html.length > 0;
        var plain = ((parsed && parsed.plain_text) || (cda && cda.text) || '').trim();
        var uid = isModal ? 'm' : 'p';

        var head = isModal ? '' :
            '<div class="d-flex justify-content-between align-items-start gap-2 mb-2 pb-2 border-bottom">' +
            '  <div><h3 class="m-0" style="font-size:14.5px;color:#8C6D1F;font-weight:700">' + esc(d.template_name) + '</h3>' +
            '  <div class="c1e-muted">№ ' + esc(d.number) + ' · ' + fmtDate(d.template_date || d.date, true) + (d.author ? ' · ავტორი: ' + esc(d.author) : '') + '</div></div>' +
            '  <span class="c1e-badge ' + (st.ok ? 'ok' : 'warn') + '">' + esc(st.lbl) + '</span>' +
            '</div>';

        var labs = d.lab_results || [];
        var labHtml = labs.length ? (
            '<div class="mb-3"><table class="c1e-dyn-table"><thead><tr><th>მაჩვენებელი</th><th>შედეგი</th><th>ერთეული</th><th>ნორმა</th></tr></thead><tbody>' +
            labs.map(function (r) {
                return '<tr class="' + (r.out_of_range ? 'c1e-abn' : '') + '"><td><strong>' + esc(r.name) + '</strong></td><td>' + esc(r.value) + (r.flag ? ' (' + esc(r.flag) + ')' : '') + '</td><td>' + esc(r.unit || '—') + '</td><td>' + esc(r.norm || '—') + '</td></tr>';
            }).join('') + '</tbody></table></div>'
        ) : '';

        var files = d.attachments || [];
        var fileHtml = files.length ? (
            '<div class="mb-2 d-flex flex-wrap gap-2">' + files.map(function (a) {
                return '<a class="c1e-btn sm" href="' + esc(fileHref(a.version_key)) + '" target="_blank" rel="noopener">📎 ' + esc(a.name) + (a.ext ? '.' + esc(a.ext) : '') + '</a>';
            }).join('') + '</div>'
        ) : '';

        var svcs = (d.appointed_services || []).concat(d.performed_services || []);
        var svcHtml = svcs.length ? (
            '<div class="mb-2 p-2 rounded small" style="background:#F7F2DF;border:1px solid #D8D1B8"><strong>მომსახურებები:</strong> ' + svcs.map(function (s) { return esc(s.name); }).filter(Boolean).join('; ') + '</div>'
        ) : '';

        if (!cda || !cda.ok) {
            container.innerHTML = head + fileHtml + labHtml + svcHtml + (labHtml || fileHtml || svcHtml ? '' : '<div class="c1e-empty">ამ დოკუმენტს 1C-ში შენახული CDA ტექსტი არ აქვს.</div>');
            return;
        }

        container.innerHTML = head + fileHtml + labHtml + svcHtml +
            '<div class="d-flex flex-wrap justify-content-between align-items-center gap-2 mb-2 pb-2 border-bottom d-print-none">' +
            '  <div class="c1e-seg" id="c1e-dv-' + uid + '">' +
                 (hasSheet ? '<button type="button" class="c1e-seg-btn active" data-v="sheet">1C ბლანკი (Печать ШМД)</button>' : '') +
            '    <button type="button" class="c1e-seg-btn' + (!hasSheet ? ' active' : '') + '" data-v="clean">სუფთა ხედი</button>' +
            '    <button type="button" class="c1e-seg-btn" data-v="text">ტექსტი</button>' +
            '  </div>' +
            '  <div class="d-flex gap-1">' +
                 (!isModal ? '<button type="button" class="c1e-btn xs" id="c1e-full-btn">ფანჯარაში გახსნა</button>' : '') +
            '    <button type="button" class="c1e-btn xs" id="c1e-copy-' + uid + '">კოპირება</button>' +
            '    <button type="button" class="c1e-btn primary xs" id="c1e-print-' + uid + '">🖨️ ბეჭდვა / PDF</button>' +
            '  </div>' +
            '</div>' +
            (hasSheet ? '<div id="c1e-v-' + uid + '-sheet"><div class="c1-sheet-wrap">' + parsed.sheet_html + '</div></div>' : '') +
            '<div id="c1e-v-' + uid + '-clean"' + (hasSheet ? ' hidden' : '') + '>' + (hasBlocks ? renderCleanBlocks(parsed.clean_blocks) : '<pre class="small">' + esc(plain) + '</pre>') + '</div>' +
            '<div id="c1e-v-' + uid + '-text" hidden><pre style="white-space:pre-wrap;font-family:inherit;font-size:12.5px">' + esc(plain) + '</pre></div>';

        container.querySelectorAll('#c1e-dv-' + uid + ' .c1e-seg-btn').forEach(function (b) {
            b.addEventListener('click', function () {
                container.querySelectorAll('#c1e-dv-' + uid + ' .c1e-seg-btn').forEach(function (x) { x.classList.remove('active'); });
                b.classList.add('active');
                var v = b.getAttribute('data-v');
                ['clean', 'sheet', 'text'].forEach(function (k) {
                    var el = $('c1e-v-' + uid + '-' + k);
                    if (el) el.hidden = (k !== v);
                });
            });
        });
        if ($('c1e-full-btn')) $('c1e-full-btn').addEventListener('click', function () { loadDoc(d.ref_key, true); });
        if ($('c1e-copy-' + uid)) $('c1e-copy-' + uid).addEventListener('click', function () { navigator.clipboard.writeText(plain); });
        if ($('c1e-print-' + uid)) $('c1e-print-' + uid).addEventListener('click', function () { window.print(); });
    }

    function renderLocalDocInto(container, d, isModal) {
        var isSigned = d.status === 'signed';
        var uid = isModal ? 'lm' : 'lp';
        var revsHtml = (d.revisions || []).map(function (r) {
            return '<tr><td>v' + esc(r.revision_number) + '</td><td>' + esc(r.action) + '</td><td>' + esc(r.changed_by || '—') + '</td><td>' + esc(r.changed_at) + '</td><td>' + esc(r.reason || '') + '</td></tr>';
        }).join('');
        var syncHtml = (d.sync_logs || []).map(function (s) {
            return '<tr><td>' + esc(s.created_at) + '</td><td>' + esc(s.mode) + '</td><td>' + esc(s.detail) + '</td></tr>';
        }).join('');

        container.innerHTML =
            '<div class="d-flex flex-wrap justify-content-between align-items-start gap-2 mb-2 pb-2 border-bottom">' +
            '  <div><h3 class="m-0" style="font-size:14.5px;color:#8C6D1F;font-weight:700">' + esc(d.template_name) + ' <span class="c1e-local-tag">HIS · v' + esc(d.revision_number) + '</span></h3>' +
            '  <div class="c1e-muted">' + esc(d.number) + ' · ' + fmtDate(d.date, true) + (d.author ? ' · ექიმი: ' + esc(d.author) : '') +
               (d.signed_at ? ' · დადასტურდა: ' + esc(d.signed_at) : '') + '</div></div>' +
            '  <div class="d-flex gap-1 align-items-center">' +
            '    <span class="c1e-badge info">' + esc(d.sync_label || '') + '</span>' +
            '    <span class="c1e-badge ' + (isSigned ? 'ok' : 'warn') + '">' + esc(d.status_label) + '</span>' +
            '  </div>' +
            '</div>' +
            '<div class="d-flex flex-wrap justify-content-between align-items-center gap-2 mb-2 pb-2 border-bottom d-print-none">' +
            '  <div class="d-flex flex-wrap gap-1">' +
                 (!isSigned
                     ? '<button type="button" class="c1e-btn primary xs" id="c1e-ledit-' + uid + '">✏️ რედაქტირება</button>' +
                       '<button type="button" class="c1e-btn xs" id="c1e-lsign-' + uid + '">✓ დადასტურება (Готов)</button>'
                     : '<button type="button" class="c1e-btn xs" id="c1e-lreopen-' + uid + '">🔄 ახალი რევიზია</button>' +
                       '<button type="button" class="c1e-btn xs" id="c1e-lsync-' + uid + '">☁️ 1C სინქრონიზაცია</button>') +
            '  </div>' +
            '  <div class="d-flex flex-wrap gap-1">' +
                 (!isModal ? '<button type="button" class="c1e-btn xs" id="c1e-lfull-' + uid + '">ფანჯარაში გახსნა</button>' : '') +
            '    <button type="button" class="c1e-btn xs" id="c1e-lcopy-' + uid + '">კოპირება</button>' +
            '    <a class="c1e-btn primary xs" href="' + esc(d.print_url) + '" target="_blank" rel="noopener">🖨️ Печать ШМД (A4)</a>' +
            '  </div>' +
            '</div>' +
            '<div id="c1e-lmsg-' + uid + '" class="mb-2" hidden></div>' +
            renderCleanBlocks(d.clean_blocks || []) +
            (revsHtml ? '<details class="mt-3 small d-print-none"><summary class="fw-bold" style="cursor:pointer">ვერსიებისა და აუდიტის ისტორია (' + d.revisions.length + ')</summary><table class="c1e-dyn-table mt-2"><thead><tr><th>ვერსია</th><th>ქმედება</th><th>ავტორი</th><th>დრო</th><th>შენიშვნა</th></tr></thead><tbody>' + revsHtml + '</tbody></table>' +
            (syncHtml ? '<table class="c1e-dyn-table mt-2"><thead><tr><th>1C სინქრონიზაციის დრო</th><th>რეჟიმი</th><th>შედეგი</th></tr></thead><tbody>' + syncHtml + '</tbody></table>' : '') + '</details>' : '');

        if ($('c1e-lfull-' + uid)) $('c1e-lfull-' + uid).addEventListener('click', function () { loadDoc(d.ref_key, true); });
        if ($('c1e-lcopy-' + uid)) $('c1e-lcopy-' + uid).addEventListener('click', function () { navigator.clipboard.writeText(d.plain_text || ''); });
        if ($('c1e-ledit-' + uid)) $('c1e-ledit-' + uid).addEventListener('click', function () { if (window.C1EmrEditor) window.C1EmrEditor.openExisting(d); });
        if ($('c1e-lsign-' + uid)) $('c1e-lsign-' + uid).addEventListener('click', function () {
            if (window.C1EmrEditor) window.C1EmrEditor.signDoc(d.local_uuid, $('c1e-lmsg-' + uid), isModal);
        });
        if ($('c1e-lreopen-' + uid)) $('c1e-lreopen-' + uid).addEventListener('click', function () {
            if (window.C1EmrEditor) window.C1EmrEditor.reopenDoc(d.local_uuid);
        });
        if ($('c1e-lsync-' + uid)) $('c1e-lsync-' + uid).addEventListener('click', function () {
            if (window.C1EmrEditor) window.C1EmrEditor.syncDoc(d.local_uuid, $('c1e-lmsg-' + uid), isModal);
        });
    }

    /* ---------- Labs, Dopplers, Form 066/u & Hospitalization Tabs ---------- */
    function renderLabsTab(host) {
        host.innerHTML = '<div class="c1e-empty">იტვირთება ანალიზების დინამიკა 1C-დან...</div>';
        var cParam = (state.ckey && state.ckey !== 'all') ? '&card_key=' + encodeURIComponent(state.ckey) : '';
        apiGet('/api/1c/labs/?patient_key=' + encodeURIComponent(state.pkey) + cParam)
            .then(function (d) {
                var panels = d.panels || [];
                if (!panels.length) {
                    host.innerHTML = '<div class="c1e-empty">ამ ბარათზე ლაბორატორიული მაჩვენებლები არ მოიძებნა.</div>';
                    return;
                }
                var activeId = panels.some(function (p) { return p.id === state.labPanel; }) ? state.labPanel : panels[0].id;
                function drawPanel(pid) {
                    state.labPanel = pid;
                    var p = panels.find(function (x) { return x.id === pid; }) || panels[0];
                    var cols = p.columns || [];
                    var tabs = panels.map(function (x) {
                        return '<button type="button" class="c1e-seg-btn' + (x.id === p.id ? ' active' : '') + '" data-lp="' + esc(x.id) + '">' + esc(x.label) + '</button>';
                    }).join('');
                    var ths = cols.map(function (c) { return '<th title="' + esc(c.full_label) + '">' + esc(c.date_short) + (c.time_short ? '<div class="c1e-muted">' + esc(c.time_short) + '</div>' : '') + '</th>'; }).join('');
                    var trs = (p.rows || []).map(function (r) {
                        var tds = (r.cells || []).map(function (cell) {
                            if (!cell) return '<td class="text-muted">—</td>';
                            return '<td class="' + (cell.flag ? 'c1e-abn' : '') + '">' + esc(cell.value) + (cell.flag ? ' <small>(' + esc(cell.flag) + ')</small>' : '') + '</td>';
                        }).join('');
                        return '<tr><td><strong>' + esc(r.name) + '</strong> <span class="c1e-muted">' + esc(r.unit || '') + '</span></td><td class="c1e-muted">' + esc(r.norm || '—') + '</td>' + tds + '</tr>';
                    }).join('');
                    host.innerHTML = '<div class="c1e-folder-tabs mb-2" id="c1e-lp-tabs">' + tabs + '</div>' +
                        '<div class="table-responsive"><table class="c1e-dyn-table"><thead><tr><th>მაჩვენებელი</th><th>ნორმა</th>' + ths + '</tr></thead><tbody>' + trs + '</tbody></table></div>';
                    host.querySelectorAll('#c1e-lp-tabs .c1e-seg-btn').forEach(function (b) {
                        b.addEventListener('click', function () { drawPanel(b.getAttribute('data-lp')); });
                    });
                }
                drawPanel(activeId);
            })
            .catch(function (err) { host.innerHTML = '<div class="c1e-err">' + esc(err.message) + '</div>'; });
    }

    function renderDopplersTab(host) {
        host.innerHTML = '<div class="c1e-empty">იტვირთება დოპლერების ისტორია 1C-დან...</div>';
        apiGet('/api/1c/dopplers/?patient_key=' + encodeURIComponent(state.pkey))
            .then(function (d) {
                var panels = d.panels || [];
                var studies = d.studies || [];
                if (!panels.length && !studies.length) {
                    host.innerHTML = '<div class="c1e-empty">' + esc(d.diagnostic || 'დოპლერის კვლევები ამ პაციენტზე ვერ მოიძებნა.') + '</div>';
                    return;
                }
                var links = studies.map(function (s) {
                    var href = s.version_key ? fileHref(s.version_key) : docHref(s.doc_key, s.template || 'დოპლერი');
                    return '<a class="c1e-btn sm" href="' + esc(href) + '" target="_blank" rel="noopener">📄 ' + esc(s.date_short || '') + ' · ' + esc(s.template || 'დოპლერი') + '</a>';
                }).join('');
                var matrices = panels.map(function (p) {
                    var cols = p.columns || [];
                    var ths = cols.map(function (c) { return '<th>' + esc(c.date_short) + '</th>'; }).join('');
                    var trs = (p.rows || []).map(function (r) {
                        var tds = (r.cells || []).map(function (c) { return '<td>' + (c ? esc(c.value) : '—') + '</td>'; }).join('');
                        return '<tr><td><strong>' + esc(r.name) + '</strong></td>' + tds + '</tr>';
                    }).join('');
                    return '<div class="c1e-card"><h3 class="c1e-title mb-2">' + esc(p.label) + '</h3><div class="table-responsive"><table class="c1e-dyn-table"><thead><tr><th>პარამეტრი</th>' + ths + '</tr></thead><tbody>' + trs + '</tbody></table></div></div>';
                }).join('');
                host.innerHTML = (links ? '<div class="c1e-card d-flex flex-wrap gap-2">' + links + '</div>' : '') + matrices;
            })
            .catch(function (err) { host.innerHTML = '<div class="c1e-err">' + esc(err.message) + '</div>'; });
    }

    function renderForm066Tab(host, forms) {
        if (!forms.length) {
            host.innerHTML = '<div class="c1e-empty">ამ ბარათზე ფორმა 066/უ არ იძებნება.</div>';
            return;
        }
        host.innerHTML = '<div id="c1e-f066-pills" class="d-flex flex-wrap gap-2 mb-2"></div><div id="c1e-f066-box"></div>';
        if (forms.length > 1) {
            $('c1e-f066-pills').innerHTML = forms.map(function (f, idx) {
                return '<button type="button" class="c1e-card-pill' + (idx === 0 ? ' active' : '') + '" data-fk="' + esc(f.ref_key) + '">ფორმა 066/უ № ' + esc(f.number) + ' (' + fmtDate(f.date) + ')</button>';
            }).join('');
            $('c1e-f066-pills').querySelectorAll('.c1e-card-pill').forEach(function (b) {
                b.addEventListener('click', function () {
                    $('c1e-f066-pills').querySelectorAll('.c1e-card-pill').forEach(function (x) { x.classList.remove('active'); });
                    b.classList.add('active');
                    loadForm066(b.getAttribute('data-fk'));
                });
            });
        }
        loadForm066(forms[0].ref_key);
    }

    function loadForm066(fkey) {
        var box = $('c1e-f066-box');
        box.innerHTML = '<div class="c1e-empty">იტვირთება ფორმა 066/უ...</div>';
        apiGet('/api/1c/emr/form066/?doc_key=' + encodeURIComponent(fkey))
            .then(function (res) {
                var doc = res.document || {};
                var imap = res.icd_map || {};
                var surgs = res.surgeries || [];
                var procs = res.procedures || [];
                var diag = clean(imap[doc['бит_КлиническийДиагнозКод_Key']] || doc['бит_КлиническийДиагноз'] || doc['ДиагнозКлиническийЗаключительныйПроизвольно']) || '—';
                box.innerHTML =
                    '<div class="c1e-card">' +
                    '  <h3 class="c1e-title mb-2">ფორმა 066/უ № ' + esc(doc.Number || '') + '</h3>' +
                    '  <div class="mb-1"><strong>შემოსვლა:</strong> ' + fmtDate(doc['ДатаПоступления']) + ' · <strong>გაწერა:</strong> ' + fmtDate(doc['ДатаВыписки']) + '</div>' +
                    '  <div><strong>კლინიკური დიაგნოზი:</strong> ' + esc(diag) + '</div>' +
                    (clean(doc['бит_Жалобы']) ? '<div class="mt-2"><strong>ჩივილები:</strong> ' + esc(doc['бит_Жалобы']) + '</div>' : '') +
                    '</div>' +
                    (surgs.length ? '<div class="c1e-card"><h3 class="c1e-title mb-2">ქირურგიული ოპერაციები (' + surgs.length + ')</h3><table class="c1e-dyn-table"><thead><tr><th>თარიღი</th><th>ოპერაცია</th><th>ქირურგი</th><th>ანესთეზია</th></tr></thead><tbody>' +
                        surgs.map(function (s) { return '<tr><td>' + fmtDate(s.start) + '</td><td><strong>' + esc(s.name || '—') + '</strong></td><td>' + esc(s.surgeon || '—') + '</td><td>' + esc(s.anesthesia || '—') + '</td></tr>'; }).join('') +
                        '</tbody></table></div>' : '') +
                    (procs.length ? '<div class="c1e-card"><h3 class="c1e-title mb-2">პროცედურები და კვლევები (' + procs.length + ')</h3><table class="c1e-dyn-table"><thead><tr><th>თარიღი</th><th>დასახელება / NCSP</th><th>ექიმი</th></tr></thead><tbody>' +
                        procs.map(function (pr) {
                            var hasDoc = pr.meddoc_key && pr.meddoc_key.indexOf('00000000') !== 0;
                            return '<tr ' + (hasDoc ? 'class="js-066-doc" style="cursor:pointer" data-dk="' + esc(pr.meddoc_key) + '"' : '') + '><td>' + fmtDate(pr.start) + '</td><td><strong>' + esc(pr.name || pr.ncsp || '—') + '</strong></td><td>' + esc(pr.doctor || '—') + '</td></tr>';
                        }).join('') + '</tbody></table></div>' : '');
                box.querySelectorAll('.js-066-doc').forEach(function (tr) {
                    tr.addEventListener('click', function () { loadDoc(tr.getAttribute('data-dk'), true); });
                });
            })
            .catch(function (err) { box.innerHTML = '<div class="c1e-err">' + esc(err.message) + '</div>'; });
    }

    function renderHospTab(host, hs, ds) {
        host.innerHTML =
            '<div class="c1e-card"><h3 class="c1e-title mb-2">ჰოსპიტალიზაცია (' + hs.length + ')</h3>' +
            (hs.length ? hs.map(function (h) {
                return '<div class="p-2 mb-2 border" style="background:#fff"><strong>№ ' + esc(h.number) + ' · ' + fmtDate(h.date) + ' · ' + esc(h.department || '—') + '</strong>' +
                    '<div>დიაგნოზი: ' + esc(clean(h.diagnosis) || '—') + '</div>' +
                    (clean(h.complaints) ? '<div class="c1e-muted">ჩივილები: ' + esc(h.complaints) + '</div>' : '') + '</div>';
            }).join('') : '<div class="c1e-empty">ჩანაწერი არ არის.</div>') + '</div>' +
            '<div class="c1e-card"><h3 class="c1e-title mb-2">სტაციონარიდან გაწერა (' + ds.length + ')</h3>' +
            (ds.length ? ds.map(function (x) {
                return '<div class="p-2 mb-2 border" style="background:#fff"><strong>№ ' + esc(x.number) + ' · ' + fmtDate(x.date) + '</strong><div>დასკვნითი დიაგნოზი: ' + esc(clean(x.diagnosis) || '—') + '</div></div>';
            }).join('') : '<div class="c1e-empty">გაწერის დოკუმენტი არ არის.</div>') + '</div>';
    }

    /* ---------- Templates & ICD-10 ---------- */
    function loadTemplates() {
        var list = $('c1e-tpl-list');
        list.innerHTML = '<div class="c1e-empty">იტვირთება შაბლონები...</div>';
        apiGet('/api/1c/emr/templates/')
            .then(function (d) { state.templates = d.items || []; renderTemplates(); })
            .catch(function (err) { list.innerHTML = '<div class="c1e-err m-2">' + esc(err.message) + '</div>'; });
    }
    if ($('c1e-tpl-q')) $('c1e-tpl-q').addEventListener('input', renderTemplates);
    if ($('c1e-tpl-f100')) $('c1e-tpl-f100').addEventListener('change', renderTemplates);

    function renderTemplates() {
        var q = (($('c1e-tpl-q') && $('c1e-tpl-q').value) || '').trim().toLowerCase();
        var f100 = $('c1e-tpl-f100') && $('c1e-tpl-f100').checked;
        var rows = state.templates.filter(function (t) {
            if (f100 && !t.is_form100) return false;
            return !q || t.name.toLowerCase().indexOf(q) >= 0 || (t.folder || '').toLowerCase().indexOf(q) >= 0;
        });
        $('c1e-tpl-count').textContent = rows.length + ' შაბლონი';
        var list = $('c1e-tpl-list');
        list.innerHTML = rows.length ? ('<table class="c1e-table"><tbody>' + rows.map(function (t) {
            return '<tr class="js-tpl-row' + (t.ref_key === state.tplKey ? ' selected' : '') + '" data-tk="' + esc(t.ref_key) + '"><td><strong>' + esc(t.name) + '</strong>' +
                (t.is_form100 ? ' <span class="c1e-badge info">ფორმა 100</span>' : '') +
                '<div class="c1e-muted">' + esc(t.folder || '') + '</div></td></tr>';
        }).join('') + '</tbody></table>') : '<div class="c1e-empty">შაბლონი ვერ მოიძებნა.</div>';
        list.querySelectorAll('.js-tpl-row').forEach(function (tr) {
            tr.addEventListener('click', function () {
                var tk = tr.getAttribute('data-tk');
                state.tplKey = tk;
                renderTemplates();
                var pane = $('c1e-tpl-detail');
                pane.innerHTML = '<div class="c1e-empty">იტვირთება...</div>';
                apiGet('/api/1c/emr/template/?template_key=' + encodeURIComponent(tk)).then(function (t) {
                    var ph = (t.phrases || []).map(function (p) {
                        return '<div class="p-2 mb-2 border" style="background:#FFFDF7"><strong>' + esc(p.Description) + '</strong><div class="small" style="white-space:pre-wrap">' + esc(p.Тело || '') + '</div></div>';
                    }).join('');
                    pane.innerHTML = '<h3 class="c1e-title">' + esc(t.name) + '</h3><div class="c1e-muted mb-3">კოდი: ' + esc(t.code) + ' · ტიპი: ' + esc(t.type || '—') + ' · ფაილი: ' + esc(t.filename || '—') + '</div>' +
                        (ph ? '<h4>მზა ფრაზები (' + t.phrases.length + ')</h4>' + ph : '<div class="c1e-muted">მიბმული მზა ფრაზები არ არის.</div>');
                });
            });
        });
    }

    function runIcd() {
        var q = (($('c1e-icd-q') && $('c1e-icd-q').value) || '').trim();
        if (!q) return;
        var res = $('c1e-icd-res');
        res.innerHTML = '<div class="c1e-empty">იძებნება 1C-ში...</div>';
        apiGet('/api/1c/emr/icd10/?q=' + encodeURIComponent(q))
            .then(function (d) {
                var items = d.items || [];
                res.innerHTML = items.length ? ('<table class="c1e-table"><thead><tr><th style="width:110px">კოდი</th><th>დასახელება</th><th style="width:100px"></th></tr></thead><tbody>' +
                    items.map(function (it) {
                        var txt = it.code + ' — ' + it.name;
                        return '<tr><td><strong>' + esc(it.code) + '</strong></td><td>' + esc(it.name) + '</td><td><button type="button" class="c1e-btn xs js-cp-icd" data-t="' + esc(txt) + '">კოპირება</button></td></tr>';
                    }).join('') + '</tbody></table>') : '<div class="c1e-empty">ICD-10 კოდი ვერ მოიძებნა.</div>';
                res.querySelectorAll('.js-cp-icd').forEach(function (b) {
                    b.addEventListener('click', function () { navigator.clipboard.writeText(b.getAttribute('data-t')); });
                });
            })
            .catch(function (err) { res.innerHTML = '<div class="c1e-err m-2">' + esc(err.message) + '</div>'; });
    }
    if ($('c1e-icd-btn')) $('c1e-icd-btn').addEventListener('click', runIcd);
    if ($('c1e-icd-q')) $('c1e-icd-q').addEventListener('keydown', function (e) { if (e.key === 'Enter') runIcd(); });

    if ($('c1e-modal-close')) $('c1e-modal-close').addEventListener('click', function () { $('c1e-doc-modal').hidden = true; });
    if ($('c1e-doc-modal')) $('c1e-doc-modal').addEventListener('click', function (e) { if (e.target === $('c1e-doc-modal')) $('c1e-doc-modal').hidden = true; });

    window.C1EmrBridge = {
        getState: function () { return state; },
        getConnMode: function () { return state.connMode; },
        getCsrf: getCsrf,
        apiGet: apiGet,
        openPatient: openPatient,
        loadPost: loadPost,
        refreshAfterSave: function (localUuid) {
            var targetKey = localUuid ? ('local:' + localUuid) : '';
            if (!state.pkey) return Promise.resolve();
            var patUrl = (state.pkey.indexOf('local-pat:') === 0)
                ? ('/api/1c/emr/local-patient/' + encodeURIComponent(state.pkey.slice(10)) + '/')
                : ('/api/1c/emr/patient/?patient_key=' + encodeURIComponent(state.pkey) + (state.ckey ? '&card_key=' + encodeURIComponent(state.ckey) : ''));
            return apiGet(patUrl).then(function (d) {
                state.patData = d;
                state.patSub = 'docs';
                upsertPatientTab(state.pkey, state.ckey, d);
                renderPatientHeader();
                renderPatientBody();
                if (targetKey) loadDoc(targetKey, false);
            });
        },
        openLocalDoc: function (localUuid, asModal) {
            loadDoc('local:' + localUuid, Boolean(asModal));
        }
    };

    function bootConnection(forcePrompt) {
        fetch('/api/1c/ping/?probe=1', { credentials: 'same-origin', headers: { 'Accept': 'application/json' } })
            .then(function (r) { return r.json().catch(function () { return {}; }); })
            .then(function (sd) {
                if (sd && sd.enabled && sd.reachable !== false) {
                    state.connMode = 'server';
                    if (sd.authenticated && !forcePrompt) enterApp(sd.username || state.username);
                    else showLogin();
                    return;
                }
                var hdrs = { 'Accept': 'application/json' };
                var tok = getLanToken();
                if (tok) hdrs['X-Session-Token'] = tok;
                return fetch(LOCAL_BASE + '/api/bridge/ping', { method: 'GET', mode: 'cors', credentials: 'omit', targetAddressSpace: 'loopback', headers: hdrs })
                    .then(function (lr) { return lr.json().then(function (ld) { return { ok: lr.ok, ld: ld }; }); })
                    .then(function (lres) {
                        if (lres.ok && lres.ld && lres.ld.ok) {
                            state.connMode = 'lan';
                            if (lres.ld.view_key) setLanVk(lres.ld.view_key);
                            if (lres.ld.authenticated && !forcePrompt) {
                                enterApp(lres.ld.username || getSavedUser() || state.doctorName);
                            } else {
                                if (!lres.ld.authenticated && tok) { setLanToken(''); setLanVk(''); }
                                showLogin();
                            }
                            return;
                        }
                        throw new Error('lan_unavailable');
                    })
                    .catch(function () {
                        state.connMode = 'offline';
                        state.unreachableReason = (sd && sd.unreachable_reason) || '';
                        if (!forcePrompt && window.location.search.indexOf('local=1') >= 0) {
                            enterApp(state.doctorName || state.username || 'ლოკალური HIS');
                        } else {
                            showLogin();
                        }
                    });
            })
            .catch(function () {
                state.connMode = 'offline';
                showLogin();
            });
    }

    bootConnection(false);
})();
