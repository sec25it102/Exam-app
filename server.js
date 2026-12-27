require('dotenv').config();
const express = require('express');
const mysql = require('mysql2/promise');
const bcrypt = require('bcryptjs');
const jwt = require('jsonwebtoken');
const rateLimit = require('express-rate-limit');

const app = express();
app.set('trust proxy', 1);
app.use(express.json());
app.use(express.static('public'));

// Limit repeated login and register requests
app.use(['/api/login', '/api/register'], rateLimit({
  windowMs: 15 * 60 * 1000,
  limit: 100,
  message: { message: 'Too many attempts. Try again in 15 minutes.' }
}));

const db = mysql.createPool({
  host: process.env.DB_HOST,
  port: Number(process.env.DB_PORT) || 3306,
  user: process.env.DB_USER,
  password: process.env.DB_PASSWORD,
  database: process.env.DB_NAME,
  allowPublicKeyRetrieval: true
});

app.post('/api/register', async (req, res) => {
  const { name, email, password } = req.body;
  if (!name || !email || !password || password.length < 8)
    return res.status(400).json({ message: 'Enter name, email and a password of 8+ characters' });
  try {
    const hash = await bcrypt.hash(password, 10);
    // Everyone who registers is a student
    await db.execute('INSERT INTO users (name, email, password_hash) VALUES (?, ?, ?)', [name, email, hash]);
    res.json({ message: 'Registered. You can log in now.' });
  } catch (err) {
    if (err.code === 'ER_DUP_ENTRY') return res.status(409).json({ message: 'Email already registered' });
    console.error(err);
    res.status(500).json({ message: 'Server error' });
  }
});

app.post('/api/login', async (req, res) => {
  const { email, password } = req.body;
  if (!email || !password) return res.status(400).json({ message: 'Enter email and password' });
  try {
    const [rows] = await db.execute('SELECT * FROM users WHERE email = ?', [email]);
    const user = rows[0];
    if (!user || !(await bcrypt.compare(password, user.password_hash)))
      return res.status(401).json({ message: 'Wrong email or password' });
    const token = jwt.sign({ id: user.id, role: user.role }, process.env.JWT_SECRET, { expiresIn: '3h' });
    res.json({ token, id: user.id, name: user.name, role: user.role, message: `Welcome ${user.name} (${user.role})` });
  } catch (err) {
    console.error(err);
    res.status(500).json({ message: 'Server error' });
  }
});

function allow(...roles) {
  return (req, res, next) => {
    try {
      req.user = jwt.verify((req.headers.authorization || '').slice(7), process.env.JWT_SECRET);
    } catch { return res.status(401).json({ message: 'Please log in again' }); }
    if (!roles.includes(req.user.role)) return res.status(403).json({ message: 'Access denied' });
    next();
  };
}
const student = allow('student');
const teacher = allow('teacher');
const admin = allow('admin');
const staff = allow('teacher', 'admin');
const run = fn => (req, res) => fn(req, res).catch(e => { console.error(e); res.status(500).json({ message: 'Server error' }); });
const LEFT = 'e.duration_min*60 - TIMESTAMPDIFF(SECOND, a.started_at, NOW())';

async function finish(id, reason) {
  await db.execute(`UPDATE attempts SET submitted_at = NOW(), ended_reason = ?,
    score = (SELECT COALESCE(SUM(q.marks),0) FROM answers n JOIN questions q ON q.id = n.question_id
             WHERE n.attempt_id = attempts.id AND n.chosen_option = q.correct_option)
    WHERE id = ? AND submitted_at IS NULL`, [reason, id]);
}
async function openAttempt(examId, userId) {
  const [r] = await db.execute(`SELECT a.id, a.submitted_at, ${LEFT} AS secs FROM attempts a
    JOIN exams e ON e.id = a.exam_id WHERE a.exam_id = ? AND a.student_id = ?`, [examId, userId]);
  return r[0];
}

app.get('/api/dashboard', student, run(async (req, res) => {
  const [late] = await db.execute(`SELECT a.id FROM attempts a JOIN exams e ON e.id = a.exam_id
    WHERE a.student_id = ? AND a.submitted_at IS NULL AND ${LEFT} <= 0`, [req.user.id]);
  for (const a of late) await finish(a.id, 'timeout');
  const [exams] = await db.execute(`SELECT e.id, e.subject, e.title, e.duration_min,
    COUNT(q.id) AS questions, SUM(q.marks) AS total, a.id AS attempt, a.submitted_at, a.score, a.ended_reason
    FROM exams e JOIN questions q ON q.exam_id = e.id
    LEFT JOIN attempts a ON a.exam_id = e.id AND a.student_id = ?
    GROUP BY e.id, a.id ORDER BY e.subject`, [req.user.id]);
  res.json(exams);
}));

app.post('/api/exams/:id/start', student, run(async (req, res) => {
  const examId = req.params.id;
  await db.execute('INSERT IGNORE INTO attempts (exam_id, student_id) VALUES (?, ?)', [examId, req.user.id]);
  const a = await openAttempt(examId, req.user.id);
  if (!a || a.submitted_at || a.secs <= 0) return res.status(409).json({ message: 'This exam is already closed' });
  const [questions] = await db.execute(`SELECT q.id, q.question_text, q.option_a, q.option_b, q.option_c, q.option_d,
    n.chosen_option FROM questions q LEFT JOIN answers n ON n.question_id = q.id AND n.attempt_id = ?
    WHERE q.exam_id = ? ORDER BY q.id`, [a.id, examId]);
  res.json({ secs: Number(a.secs), questions });
}));

app.post('/api/exams/:id/answer', student, run(async (req, res) => {
  const { question, option } = req.body;
  const a = await openAttempt(req.params.id, req.user.id);
  if (!a || a.submitted_at || a.secs <= 0 || !['A','B','C','D'].includes(option))
    return res.status(409).json({ message: 'Answer not accepted' });
  await db.execute(`REPLACE INTO answers (attempt_id, question_id, chosen_option)
    SELECT ?, id, ? FROM questions WHERE id = ? AND exam_id = ?`, [a.id, option, question, req.params.id]);
  res.json({ ok: true });
}));

app.post('/api/exams/:id/submit', student, run(async (req, res) => {
  const a = await openAttempt(req.params.id, req.user.id);
  if (!a) return res.status(404).json({ message: 'No attempt found' });
  const reason = ['tab_switch','timeout'].includes(req.body.reason) ? req.body.reason : 'submitted';
  await finish(a.id, reason);
  res.json({ ok: true });
}));

async function findTeacherExam(examId, userId) {
  const [r] = await db.execute(
    `SELECT id, subject, title, duration_min, created_by FROM exams
     WHERE id = ? AND (created_by = ? OR created_by IS NULL)`,
    [examId, userId]
  );
  return r[0];
}

app.get('/api/teacher/exams', teacher, run(async (req, res) => {
  const [exams] = await db.execute(
    `SELECT e.id, e.subject, e.title, e.duration_min, e.created_by,
       COUNT(q.id) AS questions, COALESCE(SUM(q.marks), 0) AS total
     FROM exams e LEFT JOIN questions q ON q.exam_id = e.id
     WHERE e.created_by = ? OR e.created_by IS NULL
     GROUP BY e.id ORDER BY e.id DESC`,
    [req.user.id]
  );
  res.json(exams);
}));

app.post('/api/teacher/exams', teacher, run(async (req, res) => {
  const subject = String(req.body.subject || '').trim();
  const title = String(req.body.title || '').trim();
  const duration_min = Number(req.body.duration_min);
  if (!subject || !title || !Number.isInteger(duration_min) || duration_min < 1 || duration_min > 600)
    return res.status(400).json({ message: 'Enter subject, title and duration (1-600 minutes)' });
  if (subject.length > 100 || title.length > 200)
    return res.status(400).json({ message: 'Subject (max 100) or title (max 200) is too long' });
  const [r] = await db.execute(
    'INSERT INTO exams (subject, title, duration_min, created_by) VALUES (?, ?, ?, ?)',
    [subject, title, duration_min, req.user.id]
  );
  res.json({ id: r.insertId, message: 'Exam created. Add at least one question so students can see it.' });
}));

app.get('/api/teacher/exams/:id/questions', teacher, run(async (req, res) => {
  const exam = await findTeacherExam(req.params.id, req.user.id);
  if (!exam) return res.status(404).json({ message: 'Exam not found' });
  const [questions] = await db.execute(
    `SELECT id, question_text, option_a, option_b, option_c, option_d, correct_option, marks
     FROM questions WHERE exam_id = ? ORDER BY id`,
    [exam.id]
  );
  res.json({ exam, questions });
}));

app.post('/api/teacher/exams/:id/questions', teacher, run(async (req, res) => {
  const exam = await findTeacherExam(req.params.id, req.user.id);
  if (!exam) return res.status(404).json({ message: 'Exam not found' });
  const question_text = String(req.body.question_text || '').trim();
  const option_a = String(req.body.option_a || '').trim();
  const option_b = String(req.body.option_b || '').trim();
  const option_c = String(req.body.option_c || '').trim();
  const option_d = String(req.body.option_d || '').trim();
  const correct_option = req.body.correct_option;
  const marks = req.body.marks === undefined || req.body.marks === '' ? 1 : Number(req.body.marks);
  if (!question_text || !option_a || !option_b || !option_c || !option_d || !['A','B','C','D'].includes(correct_option))
    return res.status(400).json({ message: 'Fill in the question, all 4 options and the correct answer' });
  if (!Number.isInteger(marks) || marks < 1 || marks > 100)
    return res.status(400).json({ message: 'Marks must be a whole number between 1 and 100' });
  if ([option_a, option_b, option_c, option_d].some(o => o.length > 255))
    return res.status(400).json({ message: 'Each option must be 255 characters or fewer' });
  const [r] = await db.execute(
    `INSERT INTO questions (exam_id, question_text, option_a, option_b, option_c, option_d, correct_option, marks)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
    [exam.id, question_text, option_a, option_b, option_c, option_d, correct_option, marks]
  );
  res.json({ id: r.insertId, message: 'Question added' });
}));

app.get('/api/admin/users', admin, run(async (req, res) => {
  const [users] = await db.execute(
    `SELECT u.id, u.name, u.email, u.role,
       (SELECT COUNT(*) FROM attempts a WHERE a.student_id = u.id AND a.submitted_at IS NOT NULL) AS attempts,
       (SELECT COUNT(*) FROM exams e WHERE e.created_by = u.id) AS exams_created
     FROM users u ORDER BY u.id`
  );
  res.json(users);
}));

app.post('/api/admin/users/:id/role', admin, run(async (req, res) => {
  const userId = Number(req.params.id);
  const role = req.body.role;
  if (!Number.isInteger(userId) || userId < 1 || !['admin', 'teacher', 'student'].includes(role))
    return res.status(400).json({ message: 'Invalid user or role' });
  if (userId === req.user.id && role !== 'admin')
    return res.status(400).json({ message: 'You cannot remove your own admin role' });
  const [r] = await db.execute('UPDATE users SET role = ? WHERE id = ?', [role, userId]);
  if (!r.affectedRows) return res.status(404).json({ message: 'User not found' });
  res.json({ message: 'Role updated' });
}));

app.get('/api/reports', staff, run(async (req, res) => {
  const [late] = await db.execute(
    `SELECT a.id FROM attempts a JOIN exams e ON e.id = a.exam_id
     WHERE a.submitted_at IS NULL AND ${LEFT} <= 0`
  );
  for (const a of late) await finish(a.id, 'timeout');

  const isTeacher = req.user.role === 'teacher';
  const params = isTeacher ? [req.user.id] : [];
  const scope = isTeacher ? 'WHERE e.created_by = ? OR e.created_by IS NULL' : '';
  const attemptScope = isTeacher ? 'AND (e.created_by = ? OR e.created_by IS NULL)' : '';

  const [exams] = await db.execute(
    `SELECT e.id, e.subject, e.title, e.duration_min,
       qt.questions, qt.total_marks,
       COUNT(a.id) AS attempts,
       ROUND(AVG(a.score), 2) AS avg_score,
       ROUND(AVG(a.score * 100.0 / NULLIF(qt.total_marks, 0)), 1) AS avg_pct,
       ROUND(MAX(a.score * 100.0 / NULLIF(qt.total_marks, 0)), 1) AS highest_pct,
       ROUND(MIN(a.score * 100.0 / NULLIF(qt.total_marks, 0)), 1) AS lowest_pct
     FROM exams e
     JOIN (
       SELECT exam_id, COUNT(*) AS questions, SUM(marks) AS total_marks
       FROM questions GROUP BY exam_id
     ) qt ON qt.exam_id = e.id
     LEFT JOIN attempts a ON a.exam_id = e.id AND a.submitted_at IS NOT NULL
     ${scope}
     GROUP BY e.id, e.subject, e.title, e.duration_min, qt.questions, qt.total_marks
     ORDER BY e.subject, e.title`,
    params
  );

  const [attempts] = await db.execute(
    `SELECT a.id AS attempt_id, u.id AS student_id, u.name AS student_name, u.email AS student_email,
       e.id AS exam_id, e.subject, e.title,
       a.score, qt.total_marks,
       ROUND(a.score * 100.0 / NULLIF(qt.total_marks, 0), 1) AS pct,
       a.ended_reason, a.submitted_at
     FROM attempts a
     JOIN users u ON u.id = a.student_id
     JOIN exams e ON e.id = a.exam_id
     JOIN (
       SELECT exam_id, SUM(marks) AS total_marks
       FROM questions GROUP BY exam_id
     ) qt ON qt.exam_id = e.id
     WHERE a.submitted_at IS NOT NULL ${attemptScope}
     ORDER BY a.submitted_at DESC`,
    params
  );

  res.json({ exams, attempts });
}));

app.listen(process.env.PORT || 3000, () => console.log('Server started'));