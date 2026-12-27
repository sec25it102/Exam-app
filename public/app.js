const root = document.getElementById('app');
const $ = id => document.getElementById(id);
const esc = s => String(s).replace(/[&<>"]/g, c => ({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;'}[c]));
let exam = null;

async function api(path, body) {
  const res = await fetch('/api/' + path, {
    method: body ? 'POST' : 'GET', keepalive: true,
    headers: { 'Content-Type': 'application/json', Authorization: 'Bearer ' + localStorage.getItem('token') },
    body: body && JSON.stringify(body)
  });
  const data = await res.json();
  if (!res.ok) throw new Error(data.message);
  return data;
}

function loginPage(note = '') {
  root.innerHTML = `<div class="box login"><h1>Exam Portal login</h1>
    <input id="name" placeholder="Name (only to register)"><input id="email" type="email" placeholder="Email">
    <input id="password" type="password" placeholder="Password (8+ characters)">
    <button id="in">Log in</button> <button id="reg" class="alt">Register</button><p id="msg">${esc(note)}</p></div>`;
  const send = async action => {
    try {
      const d = await api(action, { name: $('name').value, email: $('email').value, password: $('password').value });
      if (action === 'register') return $('msg').textContent = d.message;
      if (!['student', 'teacher', 'admin'].includes(d.role)) return $('msg').textContent = 'Unsupported role';
      localStorage.setItem('token', d.token);
      localStorage.setItem('id', d.id);
      localStorage.setItem('name', d.name);
      localStorage.setItem('role', d.role);
      home();
    } catch (e) { $('msg').textContent = e.message; }
  };
  $('in').onclick = () => send('login');
  $('reg').onclick = () => send('register');
}

function home() {
  const role = localStorage.getItem('role') || 'student';
  if (role === 'admin') return adminDashboard();
  if (role === 'teacher') return teacherDashboard();
  if (role === 'student') return dashboard();
  loginPage();
}

function logout() { localStorage.clear(); loginPage(); }

function shell(body) {
  root.innerHTML = `<header><b>Welcome, ${esc(localStorage.getItem('name'))}</b><nav>
    <button id="home">Dashboard</button> <button id="res">My results</button> <button id="out">Log out</button></nav></header>
    <main>${body}</main>`;
  $('home').onclick = dashboard; $('res').onclick = results; $('out').onclick = logout;
}

async function dashboard() {
  try {
    const list = await api('dashboard');
    shell(`<h1>Available exams</h1><div class="grid">` + list.map(e => `<div class="box">
      <small>${esc(e.subject)}</small><h3>${esc(e.title)}</h3><p>${e.questions} questions, ${e.duration_min} minutes</p>
      ${e.submitted_at ? '<button disabled>Completed</button>'
        : `<button data-id="${e.id}">${e.attempt ? 'Resume exam' : 'Start exam'}</button>`}</div>`).join('') + '</div>');
    root.querySelectorAll('[data-id]').forEach(b => b.onclick = () => rules(list.find(e => e.id == b.dataset.id)));
  } catch (e) { loginPage(e.message); }
}

const WHY = { submitted: 'Submitted', timeout: 'Time over', tab_switch: 'Left the exam screen' };
const pctClass = p => p >= 40 ? 'pass' : 'fail';
const fmtDate = d => d ? new Date(d).toLocaleString() : '-';

async function results() {
  try {
    const all = await api('dashboard');
    const done = all.filter(e => e.submitted_at);
    const totalScore = done.reduce((s, e) => s + Number(e.score || 0), 0);
    const totalPossible = done.reduce((s, e) => s + Number(e.total || 0), 0);
    const pcts = done.map(e => e.total ? (e.score * 100 / e.total) : 0);
    const avgPct = pcts.length ? Math.round(pcts.reduce((s, p) => s + p, 0) / pcts.length) : 0;
    const bestPct = pcts.length ? Math.round(Math.max(...pcts)) : 0;
    shell(`<h1>My results &amp; report</h1>
      ${done.length ? `<div class="stats">
        <div class="stat"><small>Completed</small><b>${done.length} / ${all.length}</b></div>
        <div class="stat"><small>Average score</small><b>${avgPct}%</b></div>
        <div class="stat"><small>Best score</small><b>${bestPct}%</b></div>
        <div class="stat"><small>Total marks</small><b>${totalScore} / ${totalPossible}</b></div>
      </div>` : ''}
      <div class="box scroll">${done.length ? `<table><tr><th>Subject</th><th>Exam</th><th>Score</th><th>Percentage</th><th>Ended by</th></tr>` +
      done.map(e => {
        const p = e.total ? Math.round(e.score * 100 / e.total) : 0;
        return `<tr><td>${esc(e.subject)}</td><td>${esc(e.title)}</td><td>${e.score} / ${e.total}</td>
        <td>${p}%<div class="bar ${pctClass(p)}"><i style="width:${p}%"></i></div></td>
        <td>${WHY[e.ended_reason] || esc(e.ended_reason || '-')}</td></tr>`;
      }).join('') + '</table>'
      : 'No results yet. Take an exam from the dashboard.'}</div>`);
  } catch (e) { loginPage(e.message); }
}

function rules(e) {
  shell(`<div class="box"><h2>${esc(e.title)}</h2><p><b>Do not switch tabs, open another app or leave full screen.</b>
    Doing so, or refreshing the page, submits your exam immediately. You get one attempt.</p>
    <button id="go">Start exam</button> <button id="back" class="alt">Back to dashboard</button></div>`);
  $('back').onclick = dashboard;
  $('go').onclick = () => start(e);
}

async function start(e) {
  try { await document.documentElement.requestFullscreen?.(); } catch {}
  try {
    const d = await api(`exams/${e.id}/start`, {});
    exam = { ...e, list: d.questions, i: 0, end: Date.now() + d.secs * 1000, saving: Promise.resolve() };
    root.innerHTML = `<header><b>${esc(e.title)}</b><span id="timer"></span></header>
      <main><div class="box" id="q"></div><div class="box pal" id="pal"></div><p id="msg"></p></main>`;
    exam.tick = setInterval(tick, 500); tick(); show();
  } catch (err) { alert(err.message); dashboard(); }
}

function tick() {
  const s = Math.max(0, Math.ceil((exam.end - Date.now()) / 1000));
  $('timer').textContent = `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`;
  $('timer').className = s <= 60 ? 'low' : '';
  if (!s) submit('timeout');
}

function show() {
  const { list, i } = exam, q = list[i];
  $('q').innerHTML = `<p>Question ${i + 1} of ${list.length}</p><h2>${esc(q.question_text)}</h2>` +
    ['A','B','C','D'].map(k => `<label><input type="radio" name="o" value="${k}" ${q.chosen_option === k ? 'checked' : ''}>${esc(q['option_' + k.toLowerCase()])}</label>`).join('') +
    `<button id="prev" class="alt" ${i ? '' : 'disabled'}>Previous</button> <button id="next" class="alt" ${i < list.length - 1 ? '' : 'disabled'}>Next</button> <button id="sub">Submit exam</button>`;
  $('pal').innerHTML = list.map((x, n) => `<button class="${x.chosen_option ? 'done' : 'alt'} ${n === i ? 'now' : ''}" data-n="${n}">${n + 1}</button>`).join('');
  $('pal').querySelectorAll('button').forEach(b => b.onclick = () => { exam.i = +b.dataset.n; show(); });
  $('q').querySelectorAll('input').forEach(r => r.onchange = () => {
    q.chosen_option = r.value;
    const id = exam.id;
    exam.saving = exam.saving.then(() => api(`exams/${id}/answer`, { question: q.id, option: r.value }))
      .then(() => $('msg') && ($('msg').textContent = ''))
      .catch(() => $('msg') && ($('msg').textContent = 'Answer not saved. Check your connection and select it again.'));
    show();
  });
  $('prev').onclick = () => { exam.i--; show(); };
  $('next').onclick = () => { exam.i++; show(); };
  // Two clicks to submit: a confirm() popup would count as leaving the window
  $('sub').onclick = ev => { if (ev.target.dataset.sure) submit('submitted'); else { ev.target.dataset.sure = 1; ev.target.textContent = 'Click again to submit'; } };
}

async function submit(reason) {
  if (!exam) return;
  const done = exam; exam = null; clearInterval(done.tick);
  try {
    if (reason !== 'tab_switch') await done.saving;
    await api(`exams/${done.id}/submit`, { reason });
    if (document.fullscreenElement) document.exitFullscreen();
    await results();
    if (reason === 'tab_switch') alert('You left the exam screen, so your exam was submitted.');
  } catch {
    shell('<div class="box">The exam could not be submitted. Check your connection. Saved answers are scored when the time ends.</div>');
  }
}

function teacherShell(body) {
  root.innerHTML = `<header><b>Welcome, ${esc(localStorage.getItem('name'))} (teacher)</b><nav>
    <button id="thome">Exams</button> <button id="trep">Reports</button> <button id="out">Log out</button></nav></header>
    <main>${body}</main>`;
  $('thome').onclick = () => teacherDashboard();
  $('trep').onclick = () => reportsPage();
  $('out').onclick = logout;
}

function adminShell(body) {
  root.innerHTML = `<header><b>Welcome, ${esc(localStorage.getItem('name'))} (admin)</b><nav>
    <button id="ahome">Users &amp; roles</button> <button id="arep">Reports</button> <button id="out">Log out</button></nav></header>
    <main>${body}</main>`;
  $('ahome').onclick = () => adminDashboard();
  $('arep').onclick = () => reportsPage();
  $('out').onclick = logout;
}

function staffShell(body) {
  return localStorage.getItem('role') === 'admin' ? adminShell(body) : teacherShell(body);
}

async function adminDashboard(note = '', ok = false) {
  try {
    const users = await api('admin/users');
    const myId = Number(localStorage.getItem('id'));
    const count = role => users.filter(u => u.role === role).length;
    const renderRows = list => list.length ? list.map(u => `<tr>
      <td>${u.id}</td>
      <td>${esc(u.name)}${u.id === myId ? ' <small>(You)</small>' : ''}</td>
      <td>${esc(u.email)}</td>
      <td>${u.attempts}</td>
      <td>${u.exams_created}</td>
      <td>
        <select class="inline" id="role-${u.id}" ${u.id === myId ? 'disabled' : ''}>
          ${['student', 'teacher', 'admin'].map(r => `<option value="${r}" ${u.role === r ? 'selected' : ''}>${r}</option>`).join('')}
        </select>
        ${u.id === myId ? '<small>Locked</small>' : `<button class="alt" data-uid="${u.id}">Save</button>`}
      </td>
    </tr>`).join('') : '<tr><td colspan="6">No matching users.</td></tr>';

    adminShell(`<h1>Manage users &amp; roles</h1>
      <div class="stats">
        <div class="stat"><small>Total users</small><b>${users.length}</b></div>
        <div class="stat"><small>Students</small><b>${count('student')}</b></div>
        <div class="stat"><small>Teachers</small><b>${count('teacher')}</b></div>
        <div class="stat"><small>Admins</small><b>${count('admin')}</b></div>
      </div>
      <div class="box scroll">
        <div class="actions">
          <h2 style="margin:0">All accounts</h2>
          <input id="usearch" class="inline" placeholder="Search name, email or role">
        </div>
        <p id="msg" class="${ok ? 'ok' : ''}">${esc(note)}</p>
        <table><thead><tr><th>ID</th><th>Name</th><th>Email</th><th>Attempts</th><th>Exams created</th><th>Role</th></tr></thead>
        <tbody id="utbody">${renderRows(users)}</tbody></table>
      </div>`);

    const bindSaves = () => root.querySelectorAll('[data-uid]').forEach(b => b.onclick = async () => {
      const uid = b.dataset.uid;
      try {
        const d = await api(`admin/users/${uid}/role`, { role: $('role-' + uid).value });
        adminDashboard(d.message, true);
      } catch (e) {
        $('msg').className = '';
        $('msg').textContent = e.message;
      }
    });
    bindSaves();

    $('usearch').oninput = ev => {
      const q = ev.target.value.trim().toLowerCase();
      const filtered = users.filter(u =>
        u.name.toLowerCase().includes(q) ||
        u.email.toLowerCase().includes(q) ||
        u.role.toLowerCase().includes(q)
      );
      $('utbody').innerHTML = renderRows(filtered);
      bindSaves();
    };
  } catch (e) { loginPage(e.message); }
}

function downloadCsv(rows) {
  const cell = v => '"' + String(v ?? '').replace(/"/g, '""') + '"';
  const header = ['Student', 'Email', 'Subject', 'Exam', 'Score', 'Total Marks', 'Percentage', 'Ended By', 'Submitted At'];
  const lines = [header.map(cell).join(',')].concat(rows.map(r => [
    r.student_name, r.student_email, r.subject, r.title, r.score, r.total_marks,
    `${r.pct ?? 0}%`, WHY[r.ended_reason] || r.ended_reason || '', fmtDate(r.submitted_at)
  ].map(cell).join(',')));
  const blob = new Blob([lines.join('\n')], { type: 'text/csv;charset=utf-8;' });
  const a = document.createElement('a');
  a.href = URL.createObjectURL(blob);
  a.download = 'student-performance-report.csv';
  a.click();
  URL.revokeObjectURL(a.href);
}

async function reportsPage(examFilter = '') {
  try {
    const { exams, attempts } = await api('reports');
    const filtered = examFilter ? attempts.filter(a => String(a.exam_id) === String(examFilter)) : attempts;
    const pcts = filtered.map(a => Number(a.pct || 0));
    const avgPct = pcts.length ? (pcts.reduce((s, p) => s + p, 0) / pcts.length).toFixed(1) : '0.0';
    const highPct = pcts.length ? Math.max(...pcts).toFixed(1) : '0.0';
    const passCount = pcts.filter(p => p >= 40).length;
    const passRate = pcts.length ? Math.round(passCount * 100 / pcts.length) : 0;

    staffShell(`<h1>Student performance reports</h1>
      <div class="stats">
        <div class="stat"><small>Submitted attempts</small><b>${filtered.length}</b></div>
        <div class="stat"><small>Average score</small><b>${avgPct}%</b></div>
        <div class="stat"><small>Highest score</small><b>${highPct}%</b></div>
        <div class="stat"><small>Pass rate (&ge;40%)</small><b>${passRate}%</b></div>
      </div>
      <div class="box scroll">
        <h2>Exam summary</h2>
        ${exams.length ? `<table><tr><th>Subject</th><th>Exam</th><th>Questions</th><th>Attempts</th><th>Avg %</th><th>Highest %</th><th>Lowest %</th></tr>` +
          exams.map(e => `<tr><td>${esc(e.subject)}</td><td>${esc(e.title)}</td><td>${e.questions}</td>
            <td>${e.attempts}</td><td>${e.attempts ? e.avg_pct + '%' : '-'}</td>
            <td>${e.attempts ? e.highest_pct + '%' : '-'}</td><td>${e.attempts ? e.lowest_pct + '%' : '-'}</td></tr>`).join('') + `</table>`
          : 'No exams with questions yet.'}
      </div>
      <div class="box scroll">
        <div class="actions">
          <h2 style="margin:0">Student attempts (${filtered.length})</h2>
          <div>
            <select id="efilter" class="inline">
              <option value="">All exams</option>
              ${exams.map(e => `<option value="${e.id}" ${String(e.id) === String(examFilter) ? 'selected' : ''}>${esc(e.subject)} - ${esc(e.title)}</option>`).join('')}
            </select>
            <button id="csv" class="alt" ${filtered.length ? '' : 'disabled'}>Export CSV</button>
          </div>
        </div>
        ${filtered.length ? `<table><tr><th>Student</th><th>Email</th><th>Subject</th><th>Exam</th><th>Score</th><th>%</th><th>Ended by</th><th>Submitted</th></tr>` +
          filtered.map(a => {
            const p = Number(a.pct || 0);
            return `<tr><td>${esc(a.student_name)}</td><td>${esc(a.student_email)}</td>
              <td>${esc(a.subject)}</td><td>${esc(a.title)}</td>
              <td>${a.score} / ${a.total_marks}</td>
              <td>${p}%<div class="bar ${pctClass(p)}"><i style="width:${p}%"></i></div></td>
              <td>${WHY[a.ended_reason] || esc(a.ended_reason || '-')}</td>
              <td>${esc(fmtDate(a.submitted_at))}</td></tr>`;
          }).join('') + `</table>` : 'No submitted attempts found for this selection.'}
      </div>`);

    $('efilter').onchange = ev => reportsPage(ev.target.value);
    if (filtered.length) $('csv').onclick = () => downloadCsv(filtered);
  } catch (e) { loginPage(e.message); }
}

async function teacherDashboard(note = '', ok = false) {
  try {
    const list = await api('teacher/exams');
    teacherShell(`<h1>Manage exams</h1>
      <div class="box"><h2>Create new exam</h2>
        <div class="row">
          <input id="subj" placeholder="Subject (e.g. Python)">
          <input id="title" placeholder="Exam title (e.g. Loops Quiz)">
          <input id="dur" type="number" min="1" max="600" placeholder="Duration (minutes)">
        </div>
        <button id="create">Create exam</button>
        <p id="msg" class="${ok ? 'ok' : ''}">${esc(note)}</p>
      </div>
      <h2>Your &amp; pre-created exams</h2>
      <div class="grid">` + (list.length ? list.map(e => `<div class="box">
        <small>${esc(e.subject)}${e.created_by ? '' : ' • Pre-created'}</small>
        <h3>${esc(e.title)}</h3>
        <p>${e.questions} questions, ${e.total} marks, ${e.duration_min} minutes</p>
        <button data-tid="${e.id}">Add / view questions</button></div>`).join('')
        : '<div class="box">No exams yet. Create one above.</div>') + `</div>`);
    root.querySelectorAll('[data-tid]').forEach(b => b.onclick = () => teacherQuestions(b.dataset.tid));
    $('create').onclick = async () => {
      try {
        const d = await api('teacher/exams', {
          subject: $('subj').value,
          title: $('title').value,
          duration_min: Number($('dur').value)
        });
        teacherDashboard(d.message, true);
      } catch (e) {
        $('msg').className = '';
        $('msg').textContent = e.message;
      }
    };
  } catch (e) { loginPage(e.message); }
}

async function teacherQuestions(examId, note = '', ok = false) {
  try {
    const { exam: ex, questions } = await api(`teacher/exams/${examId}/questions`);
    const total = questions.reduce((sum, q) => sum + Number(q.marks), 0);
    teacherShell(`<button id="back" class="alt">Back to exams</button>
      <h1>${esc(ex.title)}</h1>
      <p><small>${esc(ex.subject)} • ${ex.duration_min} minutes • ${questions.length} questions • ${total} marks</small></p>
      <div class="box"><h2>Add question</h2>
        <textarea id="qt" placeholder="Question text"></textarea>
        <div class="row">
          <input id="oa" placeholder="Option A">
          <input id="ob" placeholder="Option B">
          <input id="oc" placeholder="Option C">
          <input id="od" placeholder="Option D">
        </div>
        <div class="row">
          <select id="ans">
            <option value="A">Correct option: A</option>
            <option value="B">Correct option: B</option>
            <option value="C">Correct option: C</option>
            <option value="D">Correct option: D</option>
          </select>
          <input id="marks" type="number" min="1" max="100" value="1" placeholder="Marks">
        </div>
        <button id="addq">Add question</button>
        <p id="msg" class="${ok ? 'ok' : ''}">${esc(note)}</p>
      </div>
      <div class="box scroll"><h2>Questions (${questions.length})</h2>` + (questions.length
        ? `<table><tr><th>#</th><th>Question</th><th>Options</th><th>Answer</th><th>Marks</th></tr>` +
          questions.map((q, n) => `<tr><td>${n + 1}</td><td>${esc(q.question_text)}</td>
            <td>A) ${esc(q.option_a)}<br>B) ${esc(q.option_b)}<br>C) ${esc(q.option_c)}<br>D) ${esc(q.option_d)}</td>
            <td><b>${esc(q.correct_option)}</b></td><td>${q.marks}</td></tr>`).join('') + `</table>`
        : 'No questions yet. Add the first question above so students can see this exam.') + `</div>`);
    $('back').onclick = () => teacherDashboard();
    $('addq').onclick = async () => {
      try {
        const d = await api(`teacher/exams/${examId}/questions`, {
          question_text: $('qt').value,
          option_a: $('oa').value,
          option_b: $('ob').value,
          option_c: $('oc').value,
          option_d: $('od').value,
          correct_option: $('ans').value,
          marks: Number($('marks').value)
        });
        teacherQuestions(examId, d.message, true);
      } catch (e) {
        $('msg').className = '';
        $('msg').textContent = e.message;
      }
    };
  } catch (e) {
    if (e.message === 'Please log in again' || e.message === 'Access denied') return loginPage(e.message);
    teacherDashboard(e.message);
  }
}

document.addEventListener('visibilitychange', () => document.hidden && submit('tab_switch'));
window.addEventListener('blur', () => submit('tab_switch'));
document.addEventListener('fullscreenchange', () => !document.fullscreenElement && submit('tab_switch'));

localStorage.getItem('token') ? home() : loginPage();
