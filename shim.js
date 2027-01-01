// 플래너를 Claude 밖에서 돌리기 위한 연결부.
// 플래너 코드는 claude.use("db"|"mcp"|"downloads"|...)만 부르므로, 같은 모양의 window.claude를 여기서 만들어 줌.
//  - db: Firebase Firestore (users/{로그인한 사람}/planner, users/{...}/pomo)
//  - mcp: TickTick·구글 캘린더·노션은 프로그램 본체(main.js)가 대신 호출
//  - sample: 회고 'Claude 정리'는 Claude API 열쇠가 있을 때만
//  - downloads: 저장 위치를 고르는 창
//  - documentPictureInPicture: 프로그램 안에서는 '항상 위' 작은 창으로 대신 열림 (포모 미니 모드)
(function () {
  'use strict';
  var D = window.plannerDesktop || null;
  try { document.documentElement.setAttribute('data-theme', 'dark') } catch (_) { } // 늘 다크 모드
  var APPV = (String(navigator.userAgent).match(/\/(0\.\d+\.\d+)(?=\s|$)/) || [])[1] || ''; // 프로그램 버전(Electron이 화면 정보에 붙여 줌)
  // 예전 프로그램(0.2.3 전)에서도 설치 없이 AI 정리를 쓰도록: 화면 쪽에서 구글 Gemini를 바로 부름(열쇠는 이 PC 안에만 저장)
  var OLDAPP = !APPV || APPV < '0.2.3';
  var LK = 'pd-ai-key';
  function localKey() { try { return localStorage.getItem(LK) || '' } catch (_) { return '' } }
  function pickJson(t) {
    t = String(t || '').replace(/^\s*```(?:json)?\s*/i, '').replace(/\s*```\s*$/, '');
    try { return JSON.parse(t) } catch (_) { }
    var a = t.indexOf('{'), b = t.lastIndexOf('}');
    if (a >= 0 && b > a) { try { return JSON.parse(t.slice(a, b + 1)) } catch (_) { } }
    return null;
  }
  // 구글이 모델을 자주 바꿔서(2.5-flash는 새 사용자에게 막힘) 순서대로 시도하고, 되는 모델은 기억해 둠
  var GEM_MODELS = ['gemini-3.5-flash', 'gemini-3.5-flash-lite', 'gemini-3.1-flash-lite', 'gemini-2.5-flash'];
  function geminiWeb(key, prompt, wantJson) {
    var saved = ''; try { saved = localStorage.getItem('pd-ai-model') || '' } catch (_) { }
    var list = saved ? [saved].concat(GEM_MODELS.filter(function (m) { return m !== saved })) : GEM_MODELS.slice();
    var lastErr = null;
    function attempt(i, plain) {
      if (i >= list.length) return Promise.reject(lastErr || new Error('쓸 수 있는 Gemini 모델을 찾지 못했어요'));
      var m = list[i];
      var url = (location.hostname === '127.0.0.1' && window.__PD_GEM_URL) || ('https://generativelanguage.googleapis.com/v1beta/models/' + m + ':generateContent');
      var gc = { maxOutputTokens: 8192 };
      if (!plain) { if (wantJson) gc.responseMimeType = 'application/json'; if (/^gemini-2\.5/.test(m)) gc.thinkingConfig = { thinkingBudget: 0 } }
      return fetch(url, { method: 'POST', headers: { 'content-type': 'application/json', 'x-goog-api-key': key }, body: JSON.stringify({ contents: [{ role: 'user', parts: [{ text: String(prompt) }] }], generationConfig: gc }) })
        .then(function (r) {
          return r.json().catch(function () { return {} }).then(function (j) {
            var msg = (j.error && j.error.message) || '';
            if (!r.ok) {
              var why = ((j.error && j.error.details) || []).map(function (d) { return d.reason }).filter(Boolean).join(',');
              if (r.status === 404 || /no longer available|not found|is not supported/i.test(msg)) { lastErr = new Error('Gemini 모델 오류: ' + msg); return attempt(i + 1, false) }
              if (r.status === 400 && !plain && !/API_KEY|API key/i.test(msg + why)) { lastErr = new Error('Gemini 오류 400: ' + msg); return attempt(i, true) }
              if (r.status === 429) throw new Error('무료 사용량을 잠깐 넘었어요. 1분쯤 뒤에 다시 눌러 주세요');
              if (r.status === 400 || r.status === 401 || r.status === 403) throw new Error('구글이 열쇠를 받지 않았어요(' + (why || r.status) + '). AI Studio에서 열쇠를 다시 복사해 연결 설정에 붙여넣어 주세요');
              throw new Error('Gemini 오류 ' + r.status + ': ' + msg);
            }
            try { localStorage.setItem('pd-ai-model', m) } catch (_) { }
            var c = (j.candidates || [])[0] || {};
            var text = ((c.content && c.content.parts) || []).filter(function (x) { return !x.thought }).map(function (x) { return x.text || '' }).join('');
            if (!wantJson) return text;
            var o = pickJson(text); if (!o) throw new Error('Gemini 답을 읽지 못했어요'); return o;
          });
        });
    }
    return attempt(0, false);
  }
  var sleep = function (ms) { return new Promise(function (r) { setTimeout(r, ms) }) };
  var cleanErr = function (e) { return new Error(String(e && e.message || e).replace(/^Error invoking remote method '[^']+': (Error: )?/, '')) };

  // ---------- 설정 ----------
  var cfgP = null;
  function getCfg(refresh) {
    if (!cfgP || refresh) cfgP = D ? D.getConfig() : Promise.resolve({ firebase: lsJSON('pd-firebase-config'), hasTickToken: false });
    return cfgP;
  }
  function lsJSON(k) { try { return JSON.parse(localStorage.getItem(k) || 'null') } catch (_) { return null } }

  // ---------- 작은 창(로그인·설정) ----------
  var CSS = '.pd-ov{position:fixed;inset:0;z-index:2147483000;background:#0009;display:flex;align-items:center;justify-content:center;font:14px/1.5 "Noto Sans KR",system-ui,sans-serif;color:#ececec}' +
    '.pd-bx{background:#1e1e1e;border:1px solid #2f2f2f;border-radius:14px;padding:20px 22px;width:min(440px,92vw);box-shadow:0 16px 40px #000a;display:grid;gap:10px}' +
    '.pd-bx h3{margin:0 0 4px;font-size:16px;font-weight:600}.pd-bx p{margin:0;color:#9a9a9a;font-size:12.5px}' +
    '.pd-bx label{display:grid;gap:4px;font-size:12.5px;color:#b5b5b5}.pd-bx input,.pd-bx textarea{background:#141414;border:1px solid #333;border-radius:8px;color:#ececec;padding:8px 10px;font:inherit;font-size:13px}' +
    '.pd-bx textarea{min-height:96px;font-family:ui-monospace,Consolas,monospace;font-size:12px}.pd-row{display:flex;gap:8px;justify-content:flex-end;align-items:center;flex-wrap:wrap}' +
    '.pd-bx button{background:#2a2a2a;border:1px solid #3a3a3a;color:#ececec;border-radius:8px;padding:7px 14px;font:inherit;font-size:13px;cursor:pointer}.pd-bx button.pri{background:#5a5a5a;border-color:#5a5a5a}' +
    '.pd-msg{font-size:12.5px;color:#c9a14a;min-height:1em;margin-right:auto}';
  function box(html) {
    if (!document.getElementById('pd-css')) { var s = document.createElement('style'); s.id = 'pd-css'; s.textContent = CSS; (document.head || document.documentElement).appendChild(s) }
    var ov = document.createElement('div'); ov.className = 'pd-ov'; ov.innerHTML = '<div class="pd-bx">' + html + '</div>';
    (document.body || document.documentElement).appendChild(ov); return ov;
  }
  function whenBody() { return document.body ? Promise.resolve() : new Promise(function (r) { document.addEventListener('DOMContentLoaded', function () { r() }, { once: true }) }) }

  function loginBox() {
    return whenBody().then(function () {
      return new Promise(function (resolve) {
        var ov = box('<h3>플래너 로그인</h3><p>Firebase에 만들어 둔 계정으로 로그인해요. 한 번 하면 이 PC에선 계속 로그인돼 있어요.</p>' +
          '<label>이메일<input id="pd-em" type="email" autocomplete="username"></label>' +
          '<label>비밀번호<input id="pd-pw" type="password" autocomplete="current-password"></label>' +
          '<div class="pd-row"><span class="pd-msg" id="pd-lm"></span><button id="pd-skip">이 PC에만 저장</button><button class="pri" id="pd-go">로그인</button></div>');
        var q = function (id) { return ov.querySelector('#' + id) };
        q('pd-skip').onclick = function () { ov.remove(); resolve(null) };
        var go = function () {
          q('pd-lm').textContent = '로그인 중…';
          firebase.auth().signInWithEmailAndPassword(q('pd-em').value.trim(), q('pd-pw').value)
            .then(function (c) { ov.remove(); resolve(c.user) })
            .catch(function (e) {
              var c = e && e.code || '';
              q('pd-lm').textContent = /invalid-credential|wrong-password|user-not-found|invalid-email/.test(c) ? '이메일이나 비밀번호가 맞지 않아요'
                : /too-many-requests/.test(c) ? '여러 번 틀려서 잠시 막혔어요. 조금 뒤에 다시 해 주세요'
                : /network/.test(c) ? '인터넷 연결을 확인해 주세요' : '로그인하지 못했어요 (' + c + ')';
            });
        };
        q('pd-go').onclick = go; q('pd-pw').onkeydown = function (e) { if (e.key === 'Enter') go() };
        setTimeout(function () { q('pd-em').focus() }, 0);
      });
    });
  }

  function parseFirebase(txt) {
    var o = {}, re = /(apiKey|authDomain|projectId|storageBucket|messagingSenderId|appId)\s*["']?\s*:\s*["']([^"']+)["']/g, m;
    while ((m = re.exec(String(txt || '')))) o[m[1]] = m[2];
    return o.apiKey && o.projectId && o.appId ? o : null;
  }
  function settingsBox() {
    if (!D) return;
    return getCfg(true).then(function (c) {
      return whenBody().then(function () {
        var pw = function (id, has, ph) { return '<input id="' + id + '" type="password" autocomplete="off" placeholder="' + (has ? '저장돼 있어요 (바꿀 때만 입력)' : ph) + '">' };
        var ov = box('<h3>연결 설정' + (APPV ? ' <small style="color:#8a8a8a;font-weight:400">프로그램 ' + APPV + '</small>' : '') + '</h3>' +
          '<label>TickTick API 토큰' + pw('pd-tk', c.hasTickToken, 'TickTick 설정에서 만든 토큰') + '</label>' +
          '<div class="pd-row"><span class="pd-msg" id="pd-tm"></span><button id="pd-tt">TickTick 시험</button></div>' +
          '<label>구글 클라이언트 ID<input id="pd-gid" autocomplete="off" value="' + String(c.gClientId || '').replace(/"/g, '&quot;') + '" placeholder="….apps.googleusercontent.com"></label>' +
          '<label>구글 클라이언트 보안 비밀' + pw('pd-gs', c.hasGSecret, 'GOCSPX-로 시작하는 값') + '</label>' +
          '<div class="pd-row"><span class="pd-msg" id="pd-gm">' + (c.hasGoogle ? '구글 캘린더 연결돼 있어요' : '') + '</span><button id="pd-gc">' + (c.hasGoogle ? '구글 다시 연결' : '구글 연결') + '</button></div>' +
          '<label>노션 연결 열쇠' + pw('pd-nt', c.hasNotion, 'ntn_로 시작하는 값') + '</label>' +
          '<label>AI 정리 열쇠 (구글 AI Studio 무료 열쇠, 또는 Claude API sk-ant-…)' + pw('pd-ak', c.hasAiKey, 'AI Studio에서 복사한 값') + '</label>' +
          '<details><summary style="cursor:pointer;color:#9a9a9a;font-size:12.5px">Firebase 설정</summary><label style="margin-top:6px">Firebase 화면에서 복사한 firebaseConfig 덩어리<textarea id="pd-fb">' + (c.firebase ? JSON.stringify(c.firebase, null, 1).replace(/</g, '&lt;') : '') + '</textarea></label></details>' +
          '<div class="pd-row"><span class="pd-msg" id="pd-sm"></span><button id="pd-x">닫기</button><button class="pri" id="pd-sv">저장</button></div>');
        var q = function (id) { return ov.querySelector('#' + id) }, msg = function (t, id) { q(id || 'pd-sm').textContent = t };
        var collect = function () {
          var p = { setupSeen: true }, fbt = q('pd-fb').value.trim();
          if (fbt) { var fb = parseFirebase(fbt); if (!fb) throw new Error('Firebase 설정을 읽지 못했어요. 덩어리 전체를 붙여넣어 주세요'); p.firebase = fb }
          else p.firebase = null;
          var v = function (id) { return q(id).value.trim() };
          if (v('pd-tk')) p.tickToken = v('pd-tk');
          p.gClientId = v('pd-gid');
          if (v('pd-gs')) p.gSecret = v('pd-gs');
          if (v('pd-nt')) p.notionToken = v('pd-nt');
          if (v('pd-ak')) { p.aiKey = v('pd-ak'); if (OLDAPP && !/^sk-ant-/.test(p.aiKey)) { try { localStorage.setItem(LK, p.aiKey) } catch (_) { } } }
          return p;
        };
        var save = function () {
          var p; try { p = collect() } catch (e) { return Promise.reject(e) }
          return D.setConfig(p).then(function (r) { ['pd-tk', 'pd-gs', 'pd-nt', 'pd-ak'].forEach(function (id) { if (q(id).value) { q(id).value = ''; q(id).placeholder = '저장돼 있어요 (바꿀 때만 입력)' } }); cfgP = Promise.resolve(r); return r });
        };
        q('pd-x').onclick = function () { ov.remove(); D.setConfig({ setupSeen: true }) };
        q('pd-sv').onclick = function () { save().then(function () { msg('저장했어요. F5를 누르면 적용돼요') }).catch(function (e) { msg(cleanErr(e).message) }) };
        q('pd-tt').onclick = function () {
          save().then(function () {
            msg('TickTick에 연결해 보는 중…', 'pd-tm');
            return D.mcpCall('TickTick', 'list_projects', {}).then(function (r) {
              var t = r && r.content ? r.content.map(function (x) { return x.text || '' }).join('') : '';
              var n = null; try { var j = JSON.parse(t); n = Array.isArray(j) ? j.length : (j && Array.isArray(j.result) ? j.result.length : null) } catch (_) { }
              msg(r && r.isError ? '연결은 됐지만 오류: ' + t.slice(0, 120) : '연결됐어요' + (n !== null ? ' · 목록 ' + n + '개' : ''), 'pd-tm');
            });
          }).catch(function (e) { msg(cleanErr(e).message.slice(0, 160), 'pd-tm') });
        };
        q('pd-gc').onclick = function () {
          save().then(function () {
            msg('브라우저에 구글 화면이 열려요. 허용을 누르고 돌아와 주세요', 'pd-gm');
            return D.googleConnect();
          }).then(function () {
            return D.mcpCall('Google Calendar', 'list_calendars', {}).then(function (r) {
              var t = r && r.content ? r.content.map(function (x) { return x.text || '' }).join('') : '';
              var n = null; try { n = (JSON.parse(t).calendars || []).length } catch (_) { }
              msg(r && r.isError ? '연결은 됐지만 오류: ' + t.slice(0, 120) : '구글 캘린더 연결됐어요' + (n !== null ? ' · 캘린더 ' + n + '개' : '') + '. F5를 누르면 보여요', 'pd-gm');
            });
          }).catch(function (e) { msg(cleanErr(e).message.slice(0, 160), 'pd-gm') });
        };
      });
    });
  }
  if (D) {
    D.onOpenSettings(settingsBox);
    getCfg().then(function (c) { if (!c.firebase && !c.setupSeen) settingsBox() });
  }

  // ---------- Firebase ----------
  var rootP = null;
  function fbRoot() {
    if (rootP) return rootP;
    rootP = (async function () {
      var c = await getCfg();
      if (!c || !c.firebase || !window.firebase) return null;
      if (!firebase.apps.length) firebase.initializeApp(c.firebase);
      var fs = firebase.firestore();
      if (c.emu) { firebase.auth().useEmulator('http://127.0.0.1:9099'); fs.useEmulator('127.0.0.1', 8085) } // 자동 시험 때만
      try { await fs.enablePersistence({ synchronizeTabs: true }) } catch (_) { }
      var user = await new Promise(function (r) { var off = firebase.auth().onAuthStateChanged(function (u) { off(); r(u) }) });
      if (!user && /^#memowin=/.test(location.hash || "")) return null; // 메모 창은 로그인 창을 따로 띄우지 않음(플래너 창에서 로그인)
      if (!user) user = await loginBox();
      if (!user) return null;
      if (!/^#memowin=/.test(location.hash || "")) { try { inboxStart(fs, user) } catch (_) { } } // 메모 창(0.2.10)에선 받은 편지함 띠 안 띄움
      return fs.collection('users').doc(user.uid);
    })().catch(function (e) { console.error('[플래너] Firebase 연결 실패', e); return null });
    return rootP;
  }

  // ---------- 받은 편지함(Dec 29): Claude가 넣은 가계부 자료 → 띠에서 [넣기]로 적용 ----------
  var IBX = { docs: [], el: null, t: 0, un: null, fs: null };
  /* Dec 31: 연결이 끊겨도 다시 붙게 — 오류 나면 20초 뒤 다시(5번 뒤엔 5분마다), 창을 볼 때·3분마다 서버에서 한 번 더 확인 */
  function inboxStart(fs, user) {
    var tries = 0; IBX.fs = fs;
    function go() {
      var own = fs.collection('owner').doc('me');
      own.get().then(function (d) { if (!d.exists) return own.set({ uid: user.uid }) }).then(function () {
        if (IBX.un) { try { IBX.un() } catch (_) { } }
        IBX.un = fs.collection('inbox').onSnapshot(function (q) { tries = 0; IBX.docs = q.docs; inboxShow() }, function (e) { console.warn('[플래너] 받은 편지함 연결 끊김', e && e.code); IBX.un = null; retry() });
      }).catch(function (e) { console.warn('[플래너] 받은 편지함 준비 실패', e && e.code); retry() });
    }
    function retry() { if (++tries < 300) setTimeout(go, tries <= 5 ? 20000 : 5 * 60 * 1000) }
    function poll() { if (document.hidden) return; fs.collection('inbox').get({ source: 'server' }).then(function (q) { IBX.docs = q.docs; inboxShow(); if (!IBX.un) go() }).catch(function () { }) }
    window.addEventListener('focus', poll); document.addEventListener('visibilitychange', function () { if (!document.hidden) poll() }); setInterval(poll, 3 * 60 * 1000);
    go();
  }
  function inboxLabel(o) {
    if (o.fixFrom === 'multi') { var m0 = (o.fixB || [])[0] || {}; return m0.lab || ('가계부 정리 ' + ((m0.m || []).length) + '가지'); }
    if (o.fixFrom === 'notion-inc') return '노션 수입 ' + (o.fixB || []).reduce(function (a, x) { return a + (x && x.r ? x.r.length : 1) }, 0) + '개';
    if (o.fixFrom === 'notion-fix' && o.ren) return '고정지출 이름 맞추기 ' + (o.fixB || []).reduce(function (a, x) { return a + (x && x.r ? x.r.length : 1) }, 0) + '개';
    if (o.fixFrom === 'notion-fix') return '노션 고정지출 ' + (o.fixB || []).reduce(function (a, x) { return a + (x && x.r ? x.r.length : 1) }, 0) + '개';
    if (o.fixFrom === 'debt-upd') { var dn = (o.debt || []).length, xn = (o.fixDel || []).length + (o.acctSet || []).length; return (xn ? '가계부 고치기 ' : '부채 고치기 ') + (dn + xn) + '개'; }
    if (o.kind === 'planner-gagye-balance' && !(o.acct || []).length && (o.debt || []).length) return '부채 증감내역 · 신속여부 ' + o.debt.length + '개';
    if (o.kind === 'planner-gagye-balance') return '가계부 잔고 ' + ((o.acct || []).length) + '개';
    if (o.kind === 'planner-gagye-import') return '가계부 자료(계좌 ' + ((o.acct || []).length) + ' · 부채 ' + ((o.debt || []).length) + ' · 고정지출 ' + ((o.fixB || []).length) + ')';
    return '자료';
  }
  function inboxShow(msg) {
    var d = IBX.docs[0];
    if (!d && !msg) { if (IBX.el) { IBX.el.remove(); IBX.el = null } return }
    if (!IBX.el) {
      IBX.el = document.createElement('div'); IBX.el.id = 'pd-inbox';
      var st = document.createElement('style');
      st.textContent = '#pd-inbox{position:fixed;top:12px;left:50%;transform:translateX(-50%);z-index:3000;display:flex;align-items:center;gap:10px;padding:8px 10px 8px 14px;border-radius:10px;background:var(--card,#252525);border:1px solid var(--line,#333);box-shadow:0 10px 30px #0007;font-size:13px;color:var(--t2,#a4a4a4);white-space:nowrap}#pd-inbox b{color:var(--t1,#e6e6e6);font-weight:500}#pd-inbox button{border:1px solid var(--line,#333);background:none;color:var(--t1,#e6e6e6);border-radius:7px;padding:4px 11px;font:inherit;font-size:12px;cursor:pointer}#pd-inbox button.pr{background:var(--soft,#2e2e2e)}#pd-inbox button:hover{background:var(--soft,#2e2e2e)}#pd-inbox small{color:var(--t3,#6d6d6d);font-size:11px}#pd-ibxpv{position:absolute;top:calc(100% + 6px);left:50%;transform:translateX(-50%);width:min(560px,92vw);max-height:min(56vh,460px);overflow:auto;padding:10px 14px 12px;border-radius:10px;background:var(--card,#252525);border:1px solid var(--line,#333);box-shadow:0 10px 30px #0007;white-space:normal;font-size:12.5px;line-height:1.55}#pd-ibxpv b{display:block;margin:8px 0 3px;font-size:12.5px}#pd-ibxpv b:first-child{margin-top:0}#pd-ibxpv ul{margin:0;padding:0 0 0 16px;color:var(--t2,#a4a4a4)}#pd-ibxpv li{overflow-wrap:anywhere}';
      IBX.el.appendChild(st); document.body.appendChild(IBX.el);
      IBX.el.addEventListener('click', function (e) {
        var b = e.target.closest('button'); if (!b) return; var cur = IBX.docs[0]; if (!cur) return inboxShow();
        b.disabled = true;
        if (b.dataset.a === 'go') {
          var lb = ''; try { lb = inboxLabel(cur.data() || {}) } catch (_) { }
          var ev = new CustomEvent('pd-inbox', { detail: { data: cur.data(), res: '', id: cur.id, lab: lb } });
          window.dispatchEvent(ev);
          var res = ev.detail.res || '넣었어요';
          cur.ref.delete().catch(function () { }).then(function () { inboxShow(res) });
        } else { try { var lb2 = ''; try { lb2 = inboxLabel(cur.data() || {}) } catch (_) { } window.dispatchEvent(new CustomEvent('pd-inbox-drop', { detail: { id: cur.id, lab: lb2 } })) } catch (_) { } cur.ref.delete().catch(function () { }).then(function () { inboxShow('버렸어요') }); }
      });
    }
    var box = IBX.el; [].slice.call(box.childNodes).forEach(function (n) { if (n.tagName !== 'STYLE') n.remove() });
    var sp = document.createElement('span');
    if (msg && !d) {
      sp.innerHTML = '<b></b>'; sp.firstChild.textContent = msg; box.appendChild(sp);
      clearTimeout(IBX.t); IBX.t = setTimeout(function () { if (!IBX.docs[0] && IBX.el) { IBX.el.remove(); IBX.el = null } }, 4000); return;
    }
    var o = d.data() || {}, lab = '자료'; try { lab = inboxLabel(o) } catch (_) { }
    sp.innerHTML = 'Claude가 보낸 자료 · <b></b> <small></small>'; sp.querySelector('b').textContent = lab; sp.querySelector('small').textContent = String(o.from || '').slice(0, 60) + (IBX.docs.length > 1 ? ' · 남은 ' + (IBX.docs.length - 1) + '개' : '');
    box.appendChild(sp);
    /* 미리보기(Jan 2): 화면이 주는 목록(옮길 줄 등)을 띠 아래에 보여 줌 */
    var pv = null; try { pv = window.pdInboxPreview && window.pdInboxPreview(o) } catch (_) { pv = null }
    var old = document.getElementById('pd-ibxpv'); if (old) old.remove();
    if (pv && pv.length) {
      var P = document.createElement('div'); P.id = 'pd-ibxpv';
      pv.forEach(function (sec) { var h = document.createElement('b'); h.textContent = sec.h; P.appendChild(h); var u = document.createElement('ul'); (sec.l || []).forEach(function (t) { var li = document.createElement('li'); li.textContent = t; li.title = t; u.appendChild(li) }); if (!(sec.l || []).length) { var li0 = document.createElement('li'); li0.textContent = '없음'; u.appendChild(li0) } P.appendChild(u) });
      box.appendChild(P);
    }
    var g = document.createElement('button'); g.className = 'pr'; g.dataset.a = 'go'; g.textContent = '넣기'; box.appendChild(g);
    var x = document.createElement('button'); x.dataset.a = 'no'; x.textContent = '버리기'; box.appendChild(x);
  }

  // ---------- window.claude ----------
  function browserDownload(filename, data) {
    var a = document.createElement('a'); a.href = URL.createObjectURL(new Blob([data], { type: 'application/json' })); a.download = filename; a.click();
    setTimeout(function () { URL.revokeObjectURL(a.href) }, 5000);
  }
  var claude = {
    use: async function (name) {
      if (name === 'db') {
        var root = await fbRoot();
        return root ? { collection: function (n) { return root.collection(String(n)) } } : null;
      }
      if (name === 'mcp') {
        if (!D) return null;
        return { callTool: function (sv, tool, input) { return D.mcpCall(sv, tool, input).catch(function (e) { throw cleanErr(e) }) } };
      }
      if (name === 'downloads') {
        return { save: function (o) { return D ? D.saveFile(o.filename, o.data) : Promise.resolve(browserDownload(o.filename, o.data)) } };
      }
      if (name === 'sample') { // 회고 'Claude 정리' — AI 열쇠가 있을 때만
        if (!D || !D.sample) return null;
        var c = await getCfg(true);
        var lk = OLDAPP ? localKey() : '';
        if (!c.hasAiKey && !lk) return null;
        var call = function (p, j) {
          if (lk) return geminiWeb(lk, p, j);
          return D.sample(String(p), j).catch(function (e) {
            var m = cleanErr(e).message;
            if (OLDAPP && /^Claude 오류 401/.test(m)) m = '이 프로그램 버전에선 AI 열쇠를 한 번 더 넣어야 해요. 연결 설정의 AI 정리 열쇠 칸에 붙여넣고 저장해 주세요';
            throw new Error(m);
          });
        };
        return { json: function (p) { return call(p, true) }, text: function (p) { return call(p, false) }, complete: function (p) { return call(p, false) } };
      }
      // desktop: 창·작업표시줄 아이콘만 바꿀 수 있게(0.2.5부터). 나머지 기능은 없음
      if (name === 'desktop' && D && typeof D.setIcon === 'function') return { app: { dock: { setIcon: function (u) { return D.setIcon(u) } } } };
      return null;
    }
  };
  try { Object.defineProperty(window, 'claude', { value: claude, configurable: false, writable: false }) } catch (_) { window.claude = claude }

  // ---------- 화면 배율 ----------
  // 프로그램 화면이 예전 플래너(Claude 앱 안)보다 약 1.16배 커서 0.86으로 맞춤(세린 님 캡처 비교, Dec 29).
  // 0.2.4부터는 프로그램 본체가 배율을 맞추므로 여기선 그 전 버전에서만 적용.
  // CSS zoom은 좌표 기준이 섞여 팝업 위치가 틀어지므로, 위치 계산에 쓰이는 값들을 확대된 기준으로 통일함.
  if (D && OLDAPP && !(APPV && APPV >= '0.2.4')) (function () {
    var Z = 0.86;
    try { var zz = parseFloat(localStorage.getItem('pd-zoom')); if (zz >= 0.5 && zz <= 1.5) Z = zz } catch (_) { }
    if (Z === 1) return;
    document.documentElement.style.zoom = String(Z);
    var EP = Element.prototype;
    var gbr = EP.getBoundingClientRect, gcr = EP.getClientRects;
    var sc = function (r) { return new DOMRect(r.x / Z, r.y / Z, r.width / Z, r.height / Z) };
    EP.getBoundingClientRect = function () { return sc(gbr.call(this)) };
    EP.getClientRects = function () { var l = gcr.call(this), a = []; for (var i = 0; i < l.length; i++) a.push(sc(l[i])); a.item = function (i) { return a[i] }; return a };
    if (window.Range) { var rbr = Range.prototype.getBoundingClientRect, rcr = Range.prototype.getClientRects; Range.prototype.getBoundingClientRect = function () { return sc(rbr.call(this)) }; Range.prototype.getClientRects = function () { var l = rcr.call(this), a = []; for (var i = 0; i < l.length; i++) a.push(sc(l[i])); a.item = function (i) { return a[i] }; return a } }
    ['clientX', 'clientY', 'pageX', 'pageY', 'x', 'y'].forEach(function (k) {
      var d = Object.getOwnPropertyDescriptor(MouseEvent.prototype, k); if (!d || !d.get) return;
      Object.defineProperty(MouseEvent.prototype, k, { configurable: true, get: function () { return d.get.call(this) / Z } });
    });
    if (window.Touch) ['clientX', 'clientY', 'pageX', 'pageY'].forEach(function (k) {
      var d = Object.getOwnPropertyDescriptor(Touch.prototype, k); if (!d || !d.get) return;
      Object.defineProperty(Touch.prototype, k, { configurable: true, get: function () { return d.get.call(this) / Z } });
    });
    ['innerWidth', 'innerHeight'].forEach(function (k) {
      var d = Object.getOwnPropertyDescriptor(window, k) || Object.getOwnPropertyDescriptor(Window.prototype, k); if (!d || !d.get) return;
      Object.defineProperty(window, k, { configurable: true, get: function () { return d.get.call(window) / Z } });
    });
    var efp = Document.prototype.elementFromPoint, efps = Document.prototype.elementsFromPoint, crp = Document.prototype.caretRangeFromPoint;
    Document.prototype.elementFromPoint = function (x, y) { return efp.call(this, x * Z, y * Z) };
    if (efps) Document.prototype.elementsFromPoint = function (x, y) { return efps.call(this, x * Z, y * Z) };
    if (crp) Document.prototype.caretRangeFromPoint = function (x, y) { return crp.call(this, x * Z, y * Z) };
  })();

  // ---------- 포모 미니창 ----------
  // 플래너는 '화면 속 문서 창(documentPictureInPicture)'으로 미니창을 열게 돼 있음.
  // 프로그램 안에서는 같은 요청을 작은 창(window.open)으로 대신 열고, main.js가 그 창을 테두리 없이 항상 위로 띄움.
  // (Electron에도 같은 이름의 기능이 있지만 'no window' 오류로 열리지 않아서 무조건 바꿔 끼움 — 2026-12-28 시험)
  // ---------- 미니창 가장자리 접기(0.2.9~) ----------
  // 화면 왼쪽·오른쪽 끝에 끌어다 놓으면 얇은 띠로 접히고, 띠 안 세로 바가 아래에서 차오름. 띠에 마우스 올리면 펼침, 벗어나면 다시 접힘 (TickTick처럼, Dec 29)
  // 바 색: 진행 #cfcfcf, 멈춤 #b63039(부업 색), 휴식 #137d41(건강 색)
  var DOCK = { h: null };
  if (D && D.onMiniMoved) D.onMiniMoved(function (info) { if (DOCK.h) DOCK.h(info) });
  function dockSetup(w, d, R) {
    // TickTick 접힌 띠 캡처(125%) 실측: 띠 12x70, 오른쪽(왼쪽) 모서리 6, 바탕 #242424, 안쪽 홈 폭 4·#2e2e2e·위 4.5/아래 1.5, 아래로 옅은 그림자
    // 창 왼쪽(오른쪽) 끝은 화면 끝에 고정, 폭만 바꾸고 카드는 CSS로 미끄러져 나오고 들어감(창을 휙 옮기지 않음)
    var SW = 12, SH = 71, PT = 4, PB = 12, PS = 8, CW = 194, CM = 10, WH = PT + 73 + PB, NW = 214, NH = 93, NML = 10, NMT = 8;
    var st = d.createElement('style');
    st.textContent =
      'html.pddock body{padding:' + PT + 'px 0 ' + PB + 'px 0!important;transition:transform .24s cubic-bezier(.2,.8,.2,1),opacity .2s ease}' +
      'html.pddock.pdR body{justify-content:flex-end}' +
      'html.pddock:not(.pdopen) body{opacity:0;pointer-events:none}html.pddock.pdL:not(.pdopen) body{transform:translateX(-100%)}html.pddock.pdR:not(.pdopen) body{transform:translateX(100%)}' +
      '#pdstrip{display:none}html.pddock #pdstrip{display:block;position:fixed;top:' + (PT + 1) + 'px;width:' + SW + 'px;height:' + SH + 'px;background:#242424;box-shadow:0 3px 9px rgba(0,0,0,.22);opacity:1;transition:opacity .16s ease;-webkit-app-region:no-drag;app-region:no-drag;cursor:default}' +
      'html.pddock.pdL #pdstrip{left:0;border-radius:0 7px 7px 0}html.pddock.pdR #pdstrip{right:0;border-radius:7px 0 0 7px}' +
      'html.pddock.pdopen #pdstrip{opacity:0;pointer-events:none}html.pdhide #pdstrip,html.pdhide body{visibility:hidden}' +
      '#pdstrip>b{position:absolute;left:4px;width:4px;top:4.5px;bottom:1.5px;border-radius:2px;background:#2e2e2e;overflow:hidden}' +
      '#pdstrip>b>i{position:absolute;left:0;right:0;bottom:0;border-radius:2px;background:#cfcfcf;height:0;transition:height .4s linear,background-color .2s}';
    d.head.appendChild(st);
    var sp = d.createElement('div'); sp.id = 'pdstrip'; sp.innerHTML = '<b><i></i></b>'; d.documentElement.appendChild(sp);
    var fill = sp.firstChild.firstChild;
    var S = { side: null, open: false, wa: null, y: 0, tm: 0, hov: 0, busy: 0 };
    function paint() {
      var c = d.querySelectorAll('.fmring circle'), p = 0, brk = false;
      if (c[1]) { var a = parseFloat(c[1].getAttribute('stroke-dasharray')) || 1, o = parseFloat(c[1].getAttribute('stroke-dashoffset')) || 0; p = Math.max(0, Math.min(1, 1 - o / a)); brk = /8a8a8a/i.test(c[1].getAttribute('stroke') || '') }
      var bt = d.querySelector('.fmbt button'), fa = bt && bt.getAttribute('data-fa'), run = !!(bt && bt.querySelector('rect'));
      var col = fa === 'go' ? '#5e5e5e' : fa === 'go3' ? '#cfcfcf' : !run ? '#b63039' : brk ? '#137d41' : '#cfcfcf';
      if (fa === 'go3') p = 1;
      fill.style.height = (p * 100).toFixed(2) + '%'; fill.style.backgroundColor = col;
    }
    paint(); new w.MutationObserver(paint).observe(d.body, { childList: true, subtree: true, attributes: true });
    var frame = function () { return new Promise(function (r) { w.requestAnimationFrame(function () { w.requestAnimationFrame(r) }) }) };
    var later = function (ms) { return new Promise(function (r) { setTimeout(r, ms) }) };
    function box(open) {
      var ww = open ? CW + CM : SW + PS;
      return { x: S.side === 'L' ? S.wa.x : S.wa.x + S.wa.width - ww, y: S.y, width: ww, height: WH };
    }
    function resize(open) { // 오른쪽은 창 왼쪽 끝이 움직여서, 바뀌는 한 순간만 내용 숨김(엉뚱한 곳에 번쩍이는 것 막기)
      var hide = S.side === 'R'; if (hide) R.classList.add('pdhide');
      return D.miniBounds(box(open)).catch(function () { }).then(frame).then(function () { R.classList.remove('pdhide') });
    }
    function poll() {
      clearInterval(S.tm); var out = 0, pb = box(true);
      S.tm = setInterval(function () {
        if (w.closed) { clearInterval(S.tm); return }
        D.miniInfo().then(function (I) {
          if (!I || !S.open || S.busy) return;
          var b = I.b; if (Math.abs(b.x - pb.x) > 2 || Math.abs(b.y - pb.y) > 2) { clearInterval(S.tm); S.tm = 0; return } // 끄는 중 → 놓을 때 판단
          var inside = I.cur.x >= b.x && I.cur.x < b.x + b.width && I.cur.y >= b.y && I.cur.y < b.y + b.height - PB + 2;
          out = inside ? 0 : out + 1; if (out >= 3) collapse();
        });
      }, 150);
    }
    function expand() {
      if (!S.side || S.open || S.busy) return; S.busy = 1;
      resize(true).then(function () { S.open = true; R.classList.add('pdopen'); return later(260) }).then(function () { S.busy = 0; poll() });
    }
    function collapse() {
      if (!S.side || !S.open || S.busy) return; S.busy = 1; clearInterval(S.tm); S.tm = 0;
      S.open = false; R.classList.remove('pdopen');
      later(250).then(function () { return resize(false) }).then(function () { S.busy = 0 });
    }
    function undock(b) {
      clearInterval(S.tm); S.tm = 0; S.side = null; S.open = false; S.busy = 0;
      R.classList.remove('pddock', 'pdopen', 'pdL', 'pdR', 'pdhide');
      D.miniBounds({ x: b.x, y: b.y, width: NW, height: NH }).catch(function () { }).then(function () { w.dispatchEvent(new w.Event('resize')) });
    }
    function judge(I) {
      if (!I || !I.b) return; var b = I.b, wa = I.wa;
      var side = b.x <= wa.x + 2 ? 'L' : b.x + b.width >= wa.x + wa.width - 2 ? 'R' : null;
      if (!side) { if (S.side) undock(b); return }
      var cardTop = S.side ? b.y + PT : b.y + NMT;
      S.side = side; S.wa = wa; S.y = Math.round(Math.min(Math.max(cardTop - PT, wa.y), wa.y + wa.height - WH));
      R.classList.add('pddock'); R.classList.toggle('pdL', side === 'L'); R.classList.toggle('pdR', side === 'R'); R.classList.add('pdopen'); S.open = true;
      R.style.setProperty('--s', '1'); S.busy = 1;
      resize(true).then(function () { return later(120) }).then(function () { S.busy = 0; collapse() });
    }
    sp.addEventListener('mouseenter', function () { clearTimeout(S.hov); S.hov = setTimeout(expand, 70) });
    sp.addEventListener('mouseleave', function () { clearTimeout(S.hov) });
    DOCK.h = function (I) { if (!w.closed && !S.busy) judge(I) };
    setTimeout(function () { D.miniInfo().then(judge).catch(function () { }) }, 400);
  }


  if (D) {
    var api = {
      window: null,
      requestWindow: async function (o) {
        o = o || {};
        if (api.window && !api.window.closed) { api.window.focus(); return api.window }
        var w = window.open('about:blank', 'planner-pomo-mini', 'popup=yes,width=' + (o.width || 260) + ',height=' + (o.height || 96));
        if (!w) throw new Error('미니창을 열지 못했어요');
        for (var i = 0; i < 50 && !(w.document && w.document.body && w.document.head); i++) await sleep(20);
        var d = w.document; d.title = '포커스';
        var st = d.createElement('style');
        st.textContent = 'html,body{-webkit-app-region:drag;app-region:drag;user-select:none;-webkit-user-select:none}button,input,select,[data-fa],[data-fp],[data-fm]{-webkit-app-region:no-drag;app-region:no-drag}';
        d.head.appendChild(st);
        // 0.2.7부터: 창이 투명이라 TickTick 포커스 미니창처럼 둥근 반투명 카드로 그림(색은 플래너 흰색·회색). 0.2.6 이하는 예전 그대로
        if (APPV && APPV >= '0.2.7') {
          // TickTick 포커스 미니창 캡처(125% 화면)를 재서 맞춘 값: 카드 194x73, 모서리 10, 원 바깥 지름 48·두께 3, 라벨 12px, 숫자 19.5px 보통 굵기 (Dec 29)
          // 창이 작으면(0.2.7 = 200x62) 같은 비율로 줄여 그림, 0.2.8부터는 창이 커서 원래 크기 + 그림자
          var R = d.documentElement; R.classList.add('pdg');
          var g = d.createElement('style');
          g.textContent = 'html.pdg,html.pdg body{background:transparent!important;height:100%;margin:0;overflow:hidden}' +
            'html.pdg body{display:flex;align-items:flex-start;justify-content:flex-start;box-sizing:border-box}html.pdsh body{padding:8px 10px 12px}' +
            'html.pdg .fpip{flex:none;width:194px;height:73px;zoom:var(--s,1);box-sizing:border-box;gap:0;padding:0 0 0 14px;border:0;border-radius:10px;box-shadow:none;' +
            'background:linear-gradient(rgba(255,255,255,.03),rgba(255,255,255,0) 14px),rgba(30,30,30,.9);color:#fff;font-family:"Segoe UI Variable Text","Segoe UI","Malgun Gothic",system-ui,sans-serif}' +
            'html.pdsh .fpip{box-shadow:0 3px 10px rgba(0,0,0,.24),0 0 0 .5px rgba(0,0,0,.1)}' +
            'html.pdg .fpip .fmring,html.pdg .fpip .fmring>svg{width:51px;height:51px}html.pdg .fpip .fmring{transform:translateY(-1px)}' +
            'html.pdg .fpip .fmring circle{stroke-width:3.5}html.pdg .fpip .fmring circle:first-child{stroke:rgba(255,255,255,.1)}' +
            'html.pdg .fpip .fmbt{gap:0}html.pdg .fpip .fmbt button{width:30px;height:30px;color:#cfcfcf}html.pdg .fpip .fmbt button:first-child svg{width:17px;height:17px}html.pdg .fpip .fmbt button:hover{background:rgba(255,255,255,.08)}' +
            'html.pdg .fpip .fmbt button+button{position:absolute;left:161px;top:-5px;width:16px;height:16px;border-radius:5px;color:#8a8a8a;opacity:0;transition:opacity .12s}' +
            'html.pdg .fpip .fmbt .pdstop{position:absolute;left:142px;top:-5px;width:16px;height:16px;border-radius:5px;color:#8a8a8a;opacity:0;transition:opacity .12s}html.pdg .fpip:hover .fmbt .pdstop{opacity:1}html.pdg .fpip .fmbt .pdstop:hover{color:#ececec;background:rgba(255,255,255,.08)}' +
            'html.pdg .fpip:hover .fmbt button+button{opacity:1}html.pdg .fpip .fmbt button+button:hover{color:#ececec;background:rgba(255,255,255,.08)}' +
            'html.pdg .fpip .fmtx{display:block;margin-left:9px}html.pdg .fpip .fmhd{display:block}' +
            'html.pdg .fpip .fmlab{display:block;font-size:12px;line-height:14px;padding-top:1px;color:rgba(255,255,255,.75);cursor:pointer;-webkit-app-region:no-drag;app-region:no-drag}html.pdg .fpip .fmlab::after{content:" \\203A";color:rgba(255,255,255,.55)}html.pdg .fpip .fmlab:hover{color:#fff}' +
            'html.pdg .fpip .fmt{display:block;font-size:19.5px;font-weight:400;line-height:22px;margin-top:4px;letter-spacing:0;color:#fff}';
          d.head.appendChild(g);
          var fit = function () { if (R.classList.contains('pddock')) { R.style.setProperty('--s', '1'); return } var W = w.innerWidth, H = w.innerHeight, big = W >= 210 && H >= 88; R.classList.toggle('pdsh', big); R.style.setProperty('--s', big ? '1' : String(Math.min(W / 194, H / 73).toFixed(4))) };
          fit(); w.addEventListener('resize', fit);
          if (D.miniSize) D.miniSize(214, 93).catch(function () { });
          d.addEventListener('click', function (e) { if (e.target.closest && e.target.closest('.fmlab') && D.showMain) D.showMain() });
          // 오른쪽 위 작은 버튼 = 미니창만 바로 닫기(타이머는 그대로). 원래는 진행 중이면 '끝내기'라 두 번 눌러야 꺼졌음 (Dec 29)
          var byp = false;
          d.addEventListener('click', function (e) {
            var s = e.target.closest && e.target.closest('.pdstop');
            if (s) { e.stopPropagation(); e.preventDefault(); var o = d.querySelector('.fmbt button[data-fa="stop"]'); if (o) { byp = true; try { o.click() } finally { byp = false } } return }
            if (byp) return;
            var b = e.target.closest && e.target.closest('.fmbt button+button'); if (!b) return; e.stopPropagation(); e.preventDefault(); w.close()
          }, true);
          // 포커스 그만두기(■): 마우스 올리면 × 왼쪽에 작게. 진행 중일 때만(휴식 중엔 휴식 건너뛰기) (Dec 29)
          var addStop = function () {
            var bt = d.querySelector('.fmbt'), o = d.querySelector('.fmbt button[data-fa="stop"]');
            if (!bt || !o || bt.querySelector('.pdstop')) return;
            var s = d.createElement('button'); s.type = 'button'; s.className = 'pdstop'; s.title = o.title || '끝내기'; s.setAttribute('aria-label', s.title);
            s.innerHTML = '<svg width="8" height="8" viewBox="0 0 10 10"><rect x="1.5" y="1.5" width="7" height="7" rx="1.2" fill="currentColor"/></svg>'; bt.appendChild(s);
          };
          addStop(); new w.MutationObserver(addStop).observe(d.body, { childList: true });

          d.addEventListener('mouseover', function (e) { var b = e.target.closest && e.target.closest('.fmbt button+button:not(.pdstop)'); if (b) { b.title = '미니창 닫기'; b.setAttribute('aria-label', '미니창 닫기') } });
          var cx = d.createElement('style'); cx.textContent = 'html.pdg .fpip .fmbt button+button:not(.pdstop) svg{display:none}html.pdg .fpip .fmbt button+button:not(.pdstop)::before{content:"";width:8px;height:8px;background:linear-gradient(45deg,transparent 43%,currentColor 43%,currentColor 57%,transparent 57%),linear-gradient(-45deg,transparent 43%,currentColor 43%,currentColor 57%,transparent 57%)}'; d.head.appendChild(cx);
          if (D.onMiniMoved && D.miniBounds && D.miniInfo) dockSetup(w, d, R);
        }
        document.querySelectorAll('link[rel="stylesheet"][href*="fonts.googleapis"]').forEach(function (l) { var n = d.createElement('link'); n.rel = 'stylesheet'; n.href = l.href; d.head.appendChild(n) });
        var hides = [], add = w.addEventListener.bind(w);
        try { w.addEventListener = function (t, f, opt) { if (t === 'pagehide') hides.push(f); return add(t, f, opt) } } catch (_) { }
        var iv = setInterval(function () {
          if (!w.closed) return; clearInterval(iv); if (api.window === w) api.window = null;
          hides.splice(0).forEach(function (f) { try { f({ type: 'pagehide' }) } catch (_) { } });
        }, 400);
        api.window = w; return w;
      }
    };
    try { Object.defineProperty(window, 'documentPictureInPicture', { value: api, configurable: true, writable: true }) } catch (_) { window.documentPictureInPicture = api }
  }
})();
