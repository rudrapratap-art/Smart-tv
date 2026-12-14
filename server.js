const express = require("express");
const http = require("http");
const path = require("path");
const { Server } = require("socket.io");
const db = require("./lib/supabase");
const bot = require("./bot");
const gemini = require("./lib/gemini");
const { toDisplayState, broadcastClassroomState } = require("./lib/classroom-state");
const crypto = require("crypto");
const guestQuiz = require("./lib/guest-quiz");
const aiAssistant = require("./lib/ai-assistant");
const aiLearning = require("./lib/ai-learning");

const app = express();
app.set("trust proxy", 1);
const server = http.createServer(app);
const io = new Server(server, { cors: { origin: false } });
app.use(express.json({ limit: "10mb" }));
app.use(express.static(path.join(__dirname, "public")));
app.get("/quiz", (req, res) => res.sendFile(path.join(__dirname, "public", "quiz.html")));

const DEFAULT_ROOM = String(process.env.CLASSROOM_ROOM || "CLASS10").toUpperCase();
const ADMIN_KEY = process.env.CLASSROOM_ADMIN_KEY || "";
const WEBHOOK_SECRET = process.env.TELEGRAM_WEBHOOK_SECRET || "";

function safeEqual(left, right) {
  const a = Buffer.from(String(left || ""));
  const b = Buffer.from(String(right || ""));
  return a.length === b.length && a.length > 0 && crypto.timingSafeEqual(a, b);
}

function requireAdmin(req, res, next) {
  if (!safeEqual(req.get("x-admin-key"), ADMIN_KEY)) {
    return res.status(401).json({ error: "Unauthorized. Configure the classroom admin key." });
  }
  next();
}

async function broadcastQuestionBank() {
  const questions = await db.getQuestions();
  const sockets = await io.fetchSockets();
  for (const socket of sockets) {
    if (socket.data?.isAdmin) socket.emit("question-bank", questions);
  }
}

io.use((socket, next) => {
  socket.data.isAdmin = safeEqual(socket.handshake.auth?.adminKey, ADMIN_KEY);
  next();
});

app.get("/health", (req, res) => res.json({
  ok: true,
  app: "Smart Classroom",
  databaseConfigured: db.isConfigured(),
  telegramConfigured: Boolean(process.env.TELEGRAM_BOT_TOKEN)
}));

// Public Guest Self-Practice API. Answers are never included in question-list responses.
const guestRateLimits = new Map();
function guestRateLimit(scope, limit, windowMs) {
  return (req, res, next) => {
    const now = Date.now();
    const key = scope + ":" + req.ip;
    let entry = guestRateLimits.get(key);
    if (!entry || entry.resetAt <= now) entry = { count: 0, resetAt: now + windowMs };
    entry.count += 1;
    guestRateLimits.set(key, entry);
    if (guestRateLimits.size > 5000) {
      for (const [storedKey, stored] of guestRateLimits) if (stored.resetAt <= now) guestRateLimits.delete(storedKey);
    }
    if (entry.count > limit) {
      res.set("Retry-After", String(Math.max(1, Math.ceil((entry.resetAt - now) / 1000))));
      return res.status(429).json({ error: "बहुत अधिक requests हुई हैं। कृपया थोड़ी देर बाद प्रयास करें।" });
    }
    next();
  };
}
const guestReadLimit = guestRateLimit("read", 40, 60 * 1000);
const guestCheckLimit = guestRateLimit("check", 60, 60 * 1000);
const guestSubmitLimit = guestRateLimit("submit", 12, 10 * 60 * 1000);

const learningDoubtLimit = guestRateLimit("learning-doubt", 8, 10 * 60 * 1000);
app.post("/api/learning/doubt", learningDoubtLimit, async (req, res) => {
  try {
    const input = aiLearning.validateDoubtInput(req.body || {});
    const context = [
      input.cls && "Class: " + input.cls,
      input.subject && "Subject: " + input.subject,
      input.chapter && "Chapter: " + input.chapter
    ].filter(Boolean).join("\n");
    const prompt = (context ? context + "\n" : "") +
      "Student language preference: " + input.language + "\\nStudent doubt: " + input.question +
      "\\nExplain step by step at school level. Include a simple example and a short recap.";
    const answer = await aiAssistant.answerStudyQuestion({ text: prompt, history: [] });
    res.set("Cache-Control", "no-store");
    res.json({ ok: true, answer });
  } catch (error) {
    console.error("AI doubt solver:", error.message);
    res.status(/अपना सवाल/.test(error.message || "") ? 400 : 502).json({ error: error.message || "AI doubt solve नहीं हो सका।" });
  }
});

app.get("/api/learning/revision", guestReadLimit, async (req, res) => {
  try {
    if (!db.isConfigured()) return res.status(503).json({ error: "Student performance database अभी उपलब्ध नहीं है।" });
    const studentName = String(req.query.studentName || "").trim().slice(0, 60);
    const cls = String(req.query.cls || "").trim().slice(0, 40);
    if (!studentName || !cls) return res.status(400).json({ error: "विद्यार्थी का नाम और कक्षा जरूरी है।" });
    const attempts = await db.getStudentQuizAttempts({ student_name: studentName, class_name: cls });
    const chapters = aiLearning.buildRevisionPlan(attempts);
    res.set("Cache-Control", "no-store");
    res.json({
      ok: true,
      totalTests: attempts.length,
      weakChapters: chapters.filter(item => item.needs_revision),
      chapters,
      nextStep: chapters.some(item => item.needs_revision)
        ? "सबसे कम accuracy वाले chapter से Smart Practice शुरू करें।"
        : attempts.length ? "बहुत अच्छा! अभी कोई कमजोर chapter नहीं मिला।" : "पहले एक Guest Practice Test दें, फिर revision plan बनेगा।"
    });
  } catch (error) {
    console.error("AI revision plan:", error.message);
    res.status(500).json({ error: "Revision plan load नहीं हो सका।" });
  }
});


app.get("/api/guest/catalog", guestReadLimit, async (req, res) => {
  try {
    if (!db.isConfigured()) return res.status(503).json({ error: "Question Bank अभी उपलब्ध नहीं है।" });
    const questions = await db.getQuestions();
    res.set("Cache-Control", "no-store");
    res.json({ catalog: guestQuiz.buildCatalog(questions) });
  } catch (error) {
    console.error("Guest quiz catalog:", error.message);
    res.status(500).json({ error: "Quiz subjects load नहीं हो सके।" });
  }
});

app.get("/api/guest/questions", guestReadLimit, async (req, res) => {
  try {
    if (!db.isConfigured()) return res.status(503).json({ error: "Question Bank अभी उपलब्ध नहीं है।" });
    const filters = {
      cls: String(req.query.cls || "").trim(),
      subject: String(req.query.subject || "").trim(),
      chapter: String(req.query.chapter || "").trim()
    };
    if (Object.values(filters).some(value => !value)) {
      return res.status(400).json({ error: "Class, Subject और Chapter चुनना जरूरी है।" });
    }
    const count = Math.max(1, Math.min(50, Number.parseInt(req.query.count, 10) || 10));
    const mode = String(req.query.mode || "practice").toLowerCase();
    if (!["practice", "exam"].includes(mode)) return res.status(400).json({ error: "Quiz mode मान्य नहीं है।" });
    const allQuestions = await db.getQuestions();
    const selected = guestQuiz.selectQuestions(allQuestions, filters, count);
    if (!selected.availableCount) return res.status(404).json({ error: "इस चयन में अभी कोई उपयोगी MCQ उपलब्ध नहीं है।" });
    const attemptId = guestQuiz.createAttempt(selected.questions, filters, mode);
    res.set("Cache-Control", "no-store");
    res.json({
      attemptId,
      mode,
      questions: selected.questions.map(guestQuiz.toPublicQuestion),
      availableCount: selected.availableCount,
      selectedCount: selected.questions.length
    });
  } catch (error) {
    console.error("Guest quiz questions:", error.message);
    res.status(500).json({ error: "Questions load नहीं हो सके।" });
  }
});

app.post("/api/guest/check", guestCheckLimit, async (req, res) => {
  try {
    const input = req.body || {};
    const questionId = String(input.questionId || "").slice(0, 100);
    const attemptId = String(input.attemptId || "");
    const selectedOption = Number(input.selectedOption);
    if (!questionId || !Number.isInteger(selectedOption) || selectedOption < 0 || selectedOption > 3) {
      return res.status(400).json({ error: "Question या selected answer मान्य नहीं है।" });
    }
    const result = guestQuiz.checkAttemptAnswer(attemptId, questionId, selectedOption);
    res.set("Cache-Control", "no-store");
    res.json(result);
  } catch (error) {
    const status = /session expired|Exam Mode|इस quiz session/.test(error.message) ? 403 : 400;
    res.status(status).json({ error: error.message });
  }
});

app.post("/api/guest/submit", guestSubmitLimit, async (req, res) => {
  try {
    const input = req.body || {};
    const attemptId = String(input.attemptId || "");
    if (!Array.isArray(input.answers) || input.answers.length < 1 || input.answers.length > 50) {
      return res.status(400).json({ error: "Test submission मान्य नहीं है।" });
    }
    const studentName = String(input.studentName || "").trim().slice(0, 60);
    if (!studentName) return res.status(400).json({ error: "विद्यार्थी का नाम जरूरी है।" });
    const result = guestQuiz.gradeAttempt(attemptId, input.answers);
    const mode = input.mode === "exam" ? "exam" : "practice";
    const first = result.review[0] || {};
    const attempt = {
      attempt_id: attemptId,
      student_name: studentName,
      class_name: first.cls || "",
      subject: first.subject || "",
      chapter: first.chapter || "",
      mode,
      total: result.total,
      correct: result.correct,
      wrong: result.wrong,
      skipped: result.skipped,
      percentage: result.percentage,
      answers: result.review.map(item => ({
        question_id: item.id, question_text: item.question,
        selected_option: item.selectedOption, correct_option: item.answer,
        is_correct: item.isCorrect
      }))
    };
    if (db.isConfigured()) await db.saveStudentQuizAttempt(attempt);
    res.set("Cache-Control", "no-store");
    res.json({ ok: true, result, cloudSaved: db.isConfigured() });
  } catch (error) {
    console.error("Guest quiz submission:", error.message);
    const clientError = /answer|question|duplicate|option|invalid|session|submit|submission/i.test(error.message);
    res.status(clientError ? 400 : 500).json({ error: clientError ? error.message : "Test result calculate नहीं हो सका।" });
  }
});

app.get("/api/analytics", requireAdmin, async (req, res) => {
  try {
    if (!db.isConfigured()) return res.status(503).json({ error: "Database is not configured" });
    res.set("Cache-Control", "no-store");
    const [quizzes, responses, questions] = await Promise.all([
      db.getTelegramQuizHistory(),
      db.getAllTelegramQuizResponses(),
      db.getQuestions()
    ]);
    const questionById = new Map(questions.map(q => [String(q.id), q]));
    const quizById = new Map(quizzes.map(q => [String(q.id), q]));
    const students = new Map();
    const quizStats = new Map();
    for (const quiz of quizzes) quizStats.set(String(quiz.id), { id: quiz.id, room: quiz.room, question: quiz.question_text, created_at: quiz.created_at, attempts: 0, correct: 0 });
    for (const response of responses) {
      const quiz = quizById.get(String(response.quiz_id));
      if (!quiz) continue;
      const q = questionById.get(String(quiz.question_id));
      const name = String(response.display_name || "Student").slice(0, 80);
      const key = String(response.user_id);
      const student = students.get(key) || { user_id: key, name, attempts: 0, correct: 0, last_seen: response.created_at || null, subjects: {} };
      student.attempts += 1;
      if (response.is_correct) student.correct += 1;
      if (!student.last_seen || String(response.created_at || "") > String(student.last_seen)) student.last_seen = response.created_at;
      const subject = String(q?.subject || "Unknown");
      student.subjects[subject] ||= { attempts: 0, correct: 0 };
      student.subjects[subject].attempts += 1;
      if (response.is_correct) student.subjects[subject].correct += 1;
      students.set(key, student);
      const stat = quizStats.get(String(response.quiz_id));
      stat.attempts += 1;
      if (response.is_correct) stat.correct += 1;
    }
    const studentRows = [...students.values()].map(x => ({
      ...x, accuracy: Math.round(x.correct / Math.max(1, x.attempts) * 100)
    })).sort((a,b) => b.correct-a.correct || b.accuracy-a.accuracy || b.attempts-a.attempts);
    const quizRows = [...quizStats.values()].map(x => ({
      ...x, accuracy: Math.round(x.correct / Math.max(1, x.attempts) * 100)
    }));
    const totalAttempts = responses.length;
    const correct = responses.filter(x => x.is_correct).length;
    res.json({
      ok: true,
      summary: { students: studentRows.length, quizzes: quizzes.length, attempts: totalAttempts, correct, accuracy: Math.round(correct / Math.max(1, totalAttempts) * 100) },
      students: studentRows,
      quizzes: quizRows.slice(0, 100)
    });
  } catch (error) {
    console.error("Analytics API:", error.message);
    res.status(500).json({ error: "Unable to load quiz analytics" });
  }
});

app.get("/api/student-performance", requireAdmin, async (req, res) => {
  try {
    if (!db.isConfigured()) return res.status(503).json({ error: "Database is not configured" });
    const filters = {
      class_name: String(req.query.class || "").trim(),
      subject: String(req.query.subject || "").trim(),
      chapter: String(req.query.chapter || "").trim()
    };
    const attempts = await db.getStudentQuizAttempts(filters);
    const students = new Map(), chapters = new Map();
    for (const row of attempts) {
      const studentKey = [row.student_name, row.class_name].join("|");
      const student = students.get(studentKey) || {
        name: row.student_name, class_name: row.class_name, attempts: 0,
        total: 0, correct: 0, wrong: 0, skipped: 0, last_attempt: row.created_at
      };
      student.attempts += 1; student.total += Number(row.total || 0);
      student.correct += Number(row.correct || 0); student.wrong += Number(row.wrong || 0);
      student.skipped += Number(row.skipped || 0);
      if (String(row.created_at || "") > String(student.last_attempt || "")) student.last_attempt = row.created_at;
      students.set(studentKey, student);
      const chapterKey = [row.class_name, row.subject, row.chapter].join("|");
      const chapter = chapters.get(chapterKey) || {
        class_name: row.class_name, subject: row.subject, chapter: row.chapter,
        attempts: 0, total: 0, correct: 0
      };
      chapter.attempts += 1; chapter.total += Number(row.total || 0);
      chapter.correct += Number(row.correct || 0); chapters.set(chapterKey, chapter);
    }
    const studentRows = [...students.values()].map(x => ({
      ...x, accuracy: Math.round(x.correct / Math.max(1, x.total) * 100)
    })).sort((a,b) => a.accuracy-b.accuracy || b.attempts-a.attempts);
    const chapterRows = [...chapters.values()].map(x => ({
      ...x, accuracy: Math.round(x.correct / Math.max(1, x.total) * 100),
      needs_revision: x.attempts >= 1 && x.correct / Math.max(1, x.total) < 0.6
    })).sort((a,b) => a.accuracy-b.accuracy);
    const total = attempts.reduce((sum,x)=>sum+Number(x.total||0),0);
    const correct = attempts.reduce((sum,x)=>sum+Number(x.correct||0),0);
    res.set("Cache-Control", "no-store");
    res.json({
      ok: true,
      summary: {
        attempts: attempts.length, students: studentRows.length,
        questions: total, correct,
        accuracy: Math.round(correct / Math.max(1,total) * 100)
      },
      students: studentRows,
      chapters: chapterRows,
      recent: attempts.slice(0, 50)
    });
  } catch (error) {
    console.error("Student performance API:", error.message);
    res.status(500).json({ error: "Unable to load student performance" });
  }
});


app.get("/api/teacher/students", requireAdmin, async (req, res) => {
  try {
    if (!db.isConfigured()) return res.status(503).json({ error: "Database is not configured" });
    const className = String(req.query.class || "").trim().slice(0, 40);
    res.set("Cache-Control", "no-store");
    res.json({ students: await db.getTeacherStudents(className) });
  } catch (error) {
    console.error("Teacher students:", error.message);
    res.status(500).json({ error: "विद्यार्थियों की सूची लोड नहीं हो सकी।" });
  }
});

app.post("/api/teacher/students", requireAdmin, async (req, res) => {
  try {
    if (!db.isConfigured()) return res.status(503).json({ error: "Database is not configured" });
    const full_name = String(req.body?.full_name || "").trim().replace(/\s+/g, " ").slice(0, 100);
    const class_name = String(req.body?.class_name || "").trim().slice(0, 40);
    const roll_number = String(req.body?.roll_number || "").trim().slice(0, 30) || null;
    if (full_name.length < 2 || !class_name) return res.status(400).json({ error: "विद्यार्थी का नाम और कक्षा जरूरी है।" });
    const student = await db.saveTeacherStudent({ full_name, class_name, roll_number, active: true });
    res.status(201).json({ ok: true, student });
  } catch (error) {
    console.error("Add teacher student:", error.message);
    res.status(500).json({ error: "विद्यार्थी सेव नहीं हो सका।" });
  }
});

app.put("/api/teacher/students/:id", requireAdmin, async (req, res) => {
  try {
    if (!db.isConfigured()) return res.status(503).json({ error: "Database is not configured" });
    const full_name = String(req.body?.full_name || "").trim().replace(/\s+/g, " ").slice(0, 100);
    const class_name = String(req.body?.class_name || "").trim().slice(0, 40);
    const roll_number = String(req.body?.roll_number || "").trim().slice(0, 30) || null;
    if (full_name.length < 2 || !class_name) return res.status(400).json({ error: "विद्यार्थी का नाम और कक्षा जरूरी है।" });
    const student = await db.updateTeacherStudent(String(req.params.id).slice(0, 50), { full_name, class_name, roll_number });
    if (!student) return res.status(404).json({ error: "विद्यार्थी नहीं मिला।" });
    res.json({ ok: true, student });
  } catch (error) {
    console.error("Update teacher student:", error.message);
    res.status(500).json({ error: "विद्यार्थी अपडेट नहीं हो सका।" });
  }
});

app.delete("/api/teacher/students/:id", requireAdmin, async (req, res) => {
  try {
    if (!db.isConfigured()) return res.status(503).json({ error: "Database is not configured" });
    const deleted = await db.deleteTeacherStudent(String(req.params.id).slice(0, 50));
    res.json({ ok: true, deleted });
  } catch (error) {
    console.error("Delete teacher student:", error.message);
    res.status(500).json({ error: "विद्यार्थी हटाया नहीं जा सका।" });
  }
});

app.get("/api/teacher/attendance", requireAdmin, async (req, res) => {
  try {
    if (!db.isConfigured()) return res.status(503).json({ error: "Database is not configured" });
    const className = String(req.query.class || "").trim().slice(0, 40);
    const date = String(req.query.date || "").trim();
    if (!/^\d{4}-\d{2}-\d{2}$/.test(date) || Number.isNaN(Date.parse(date + "T00:00:00Z"))) {
      return res.status(400).json({ error: "Attendance की सही तारीख चुनें।" });
    }
    res.set("Cache-Control", "no-store");
    res.json({ date, students: await db.getAttendance(className, date) });
  } catch (error) {
    console.error("Teacher attendance:", error.message);
    res.status(500).json({ error: "Attendance लोड नहीं हो सकी।" });
  }
});

app.post("/api/teacher/attendance", requireAdmin, async (req, res) => {
  try {
    if (!db.isConfigured()) return res.status(503).json({ error: "Database is not configured" });
    const date = String(req.body?.date || "").trim();
    const records = req.body?.records;
    if (!/^\d{4}-\d{2}-\d{2}$/.test(date) || Number.isNaN(Date.parse(date + "T00:00:00Z")) ||
        !Array.isArray(records) || records.length > 300) {
      return res.status(400).json({ error: "Attendance date या records मान्य नहीं हैं।" });
    }
    const allowed = new Set(["present", "absent", "late", "leave"]);
    const clean = records.map(row => ({
      student_id: String(row.student_id || "").slice(0, 50),
      attendance_date: date,
      status: String(row.status || ""),
      note: String(row.note || "").trim().slice(0, 160) || null
    }));
    if (clean.some(row => !/^[0-9a-f-]{36}$/i.test(row.student_id) || !allowed.has(row.status))) {
      return res.status(400).json({ error: "हर विद्यार्थी के लिए मान्य attendance status चुनें।" });
    }
    const saved = await db.saveAttendance(clean);
    res.json({ ok: true, saved: saved.length });
  } catch (error) {
    console.error("Save attendance:", error.message);
    res.status(500).json({ error: "Attendance सेव नहीं हो सकी।" });
  }
});

app.get("/api/teacher/attendance/report", requireAdmin, async (req, res) => {
  try {
    if (!db.isConfigured()) return res.status(503).json({ error: "Database is not configured" });
    const month = String(req.query.month || "").trim();
    const className = String(req.query.class || "").trim().slice(0, 40);
    if (!/^\d{4}-\d{2}$/.test(month)) return res.status(400).json({ error: "महीना YYYY-MM format में चुनें।" });
    const fromDate = month + "-01";
    const toDate = new Date(Date.UTC(Number(month.slice(0,4)), Number(month.slice(5,7)), 0)).toISOString().slice(0,10);
    const records = await db.getAttendanceReport(className, fromDate, toDate);
    const students = new Map();
    for (const row of records) {
      const person = row.teacher_students || {};
      const key = row.student_id;
      const item = students.get(key) || { student_id:key, name:person.full_name || "Student", class_name:person.class_name || "", present:0, absent:0, late:0, leave:0, marked:0 };
      item[row.status] = (item[row.status] || 0) + 1;
      item.marked += 1;
      students.set(key, item);
    }
    res.set("Cache-Control", "no-store");
    res.json({ month, records: records.length, students: [...students.values()] });
  } catch (error) {
    console.error("Attendance report:", error.message);
    res.status(500).json({ error: "Attendance report नहीं बन सकी।" });
  }
});

app.get("/api/teacher/live", requireAdmin, async (req, res) => {
  try {
    if (!db.isConfigured()) return res.status(503).json({ error: "Database is not configured" });
    const room = String(req.query.room || DEFAULT_ROOM).toUpperCase().slice(0, 24);
    const sockets = await io.fetchSockets();
    const displays = sockets.filter(item => item.data?.room === room && item.data?.role === "display").length;
    const state = await db.getClassroomState(room);
    const [activeSessions, activeQuizzes, responses] = await Promise.all([
      db.getActiveTelegramQuizSessions(),
      db.getTelegramQuizHistory(),
      db.getRecentTelegramQuizResponses(25)
    ]);
    const active = activeQuizzes.filter(item => item.active);
    const activeIds = new Set(active.map(item => String(item.id)));
    const recentResponses = responses.filter(item => activeIds.has(String(item.quiz_id))).slice(0, 12);
    res.set("Cache-Control", "no-store");
    res.json({
      room, connectedDisplays: displays,
      tv: state ? { connected: displays > 0, question: Number(state.index || 0) + 1, total: Array.isArray(state.questions) ? state.questions.length : 0, showAnswer: Boolean(state.showAnswer), updatedAt: state.updated_at || null } : { connected: displays > 0, question: 0, total: 0, showAnswer: false },
      activeTelegramSessions: activeSessions.length,
      activeTelegramQuizzes: active.length,
      recentTelegramResponses: recentResponses.map(item => ({ name: item.display_name || "Student", correct: Boolean(item.is_correct), time: item.created_at }))
    });
  } catch (error) {
    console.error("Teacher live monitor:", error.message);
    res.status(500).json({ error: "Live monitoring डेटा लोड नहीं हो सका।" });
  }
});

app.get("/api/student-scores", requireAdmin, async (req, res) => {
  try {
    if (!db.isConfigured()) return res.status(503).json({ error: "Database is not configured" });
    res.set("Cache-Control", "no-store");
    res.json({ scores: await db.getClassroomStudentScores() });
  } catch (error) {
    console.error("Student scores API:", error.message);
    res.status(500).json({ error: "Unable to load student scores" });
  }
});
app.delete("/api/student-scores", requireAdmin, async (req, res) => {
  try {
    if (!db.isConfigured()) return res.status(503).json({ error: "Database is not configured" });
    res.json({ ok: true, deleted: await db.deleteAllClassroomStudentScores() });
  } catch (error) {
    console.error("Clear student scores API:", error.message);
    res.status(500).json({ error: "Unable to clear student scores" });
  }
});

app.post("/api/student-scores", requireAdmin, async (req, res) => {
  try {
    if (!db.isConfigured()) return res.status(503).json({ error: "Database is not configured" });
    const input = req.body || {};
    if (["student_name","class_name","subject","chapter"].some(k => !String(input[k] || "").trim())) {
      return res.status(400).json({ error: "Student, Class, Subject और Chapter जरूरी हैं।" });
    }
    const score = {
      id: String(input.id || crypto.randomUUID()).slice(0, 80),
      student_name: String(input.student_name).trim().slice(0, 100),
      class_name: String(input.class_name).trim().slice(0, 40),
      subject: String(input.subject).trim().slice(0, 80),
      chapter: String(input.chapter).trim().slice(0, 120),
      question_text: String(input.question_text || "").slice(0, 2000),
      is_correct: input.is_correct === true,
      created_at: input.created_at && Number.isFinite(Date.parse(input.created_at)) ? new Date(input.created_at).toISOString() : new Date().toISOString()
    };
    res.status(201).json({ ok: true, score: await db.saveClassroomStudentScore(score) });
  } catch (error) {
    console.error("Save student score API:", error.message);
    res.status(500).json({ error: "Unable to save student score" });
  }
});

app.get("/api/questions", requireAdmin, async (req, res) => {
  try {
    if (!db.isConfigured()) return res.status(503).json({ error: "Database is not configured" });
    res.set("Cache-Control", "no-store");
    res.json({ questions: await db.getQuestions() });
  } catch (error) {
    console.error("Questions API:", error.message);
    res.status(500).json({ error: "Unable to load questions" });
  }
});

app.post("/api/ai/generate", requireAdmin, async (req, res) => {
  try {
    const { cls, subject, chapter, count, difficulty, language } = req.body || {};
    if (!String(cls || "").trim() || !String(subject || "").trim() || !String(chapter || "").trim()) {
      return res.status(400).json({ error: "Class, Subject और Chapter जरूरी हैं।" });
    }
    const questions = await gemini.generateQuestions({ cls: String(cls).slice(0,40), subject: String(subject).slice(0,60), chapter: String(chapter).slice(0,100), count, difficulty, language });
    res.set("Cache-Control", "no-store");
    res.json({ ok: true, questions });
  } catch (error) {
    console.error("Gemini generation:", error.message);
    res.status(502).json({ error: error.message || "Question generation failed" });
  }
});

app.put("/api/questions", requireAdmin, async (req, res) => {
  try {
    if (!db.isConfigured()) return res.status(503).json({ error: "Database is not configured" });
    if (!Array.isArray(req.body?.questions)) return res.status(400).json({ error: "questions must be an array" });
    if (req.body.questions.length > 5000) return res.status(413).json({ error: "Question limit exceeded" });
    const questions = await db.saveQuestions(req.body.questions);
    await broadcastQuestionBank();
    res.json({ ok: true, count: questions.length });
  } catch (error) {
    console.error("Save questions API:", error.message);
    res.status(500).json({ error: "Unable to save questions" });
  }
});

app.delete("/api/questions", requireAdmin, async (req, res) => {
  try {
    if (!db.isConfigured()) return res.status(503).json({ error: "Database is not configured" });
    const ids = req.body?.ids;
    if (!Array.isArray(ids) || ids.length < 1 || ids.length > 5000) {
      return res.status(400).json({ error: "ids must be an array containing 1–5000 question IDs" });
    }
    const count = await db.deleteQuestions(ids);
    await broadcastQuestionBank();
    res.json({ ok: true, count });
  } catch (error) {
    console.error("Delete questions API:", error.message);
    res.status(500).json({ error: "Unable to delete questions" });
  }
});

app.post("/telegram/webhook", async (req, res) => {
  if (!WEBHOOK_SECRET || req.get("x-telegram-bot-api-secret-token") !== WEBHOOK_SECRET) {
    return res.sendStatus(401);
  }
  res.sendStatus(200);
  try {
    await bot.handleUpdate(req.body, io);
  } catch (error) {
    console.error("Telegram update failed:", error.message);
  }
});

io.on("connection", socket => {
  socket.on("join-room", async roomValue => {
    const room = String(roomValue || DEFAULT_ROOM).toUpperCase().slice(0, 24);
    for (const joinedRoom of socket.rooms) {
      if (joinedRoom !== socket.id) socket.leave(joinedRoom);
    }
    socket.join(room);
    socket.data.room = room;
    socket.data.role = socket.data.isAdmin ? "teacher" : "display";
    socket.emit("joined", room);
    try {
      const questions = db.isConfigured() ? await db.getQuestions() : [];
      const saved = db.isConfigured() ? await db.getClassroomState(room) : null;
      let state;
      if (saved) {
        const filter = saved.filter || {};
        state = {
          ...saved,
          room,
          questions: questions.filter(q =>
            (!filter.cls || filter.cls === "all" || String(q.cls) === String(filter.cls)) &&
            (!filter.subject || String(q.subject) === String(filter.subject)) &&
            (!filter.chapter || String(q.chapter) === String(filter.chapter)) &&
            (!Array.isArray(filter.subjects) || !filter.subjects.length || filter.subjects.includes(String(q.subject))) &&
            (!Array.isArray(filter.chapters) || !filter.chapters.length || filter.chapters.includes(String(q.chapter)))
          )
        };
        if (!Number.isInteger(state.index) || state.index < 0 || state.index >= state.questions.length) state.index = 0;
      } else {
        state = { questions, index: 0, showAnswer: false, room, language: "both", progress: true };
      }
      socket.emit("class-state", toDisplayState(state));
      if (socket.data.isAdmin) socket.emit("admin-class-state", state);
    } catch (error) {
      console.error("Room initialization:", error.message);
    }
  });

  socket.on("class-state", async payload => {
    if (!socket.data.isAdmin) {
      socket.emit("write-denied", { error: "Teacher admin key required for classroom controls." });
      return;
    }
    if (!payload || typeof payload !== "object" || !payload.state || typeof payload.state !== "object") return;
    const room = String(payload.room || payload.state.room || DEFAULT_ROOM).toUpperCase().slice(0, 24);
    if (!socket.rooms.has(room)) return;
    const state = { ...payload.state, room };
    if (!Array.isArray(state.questions)) return;
    state.index = Math.max(0, Math.min(Number(state.index) || 0, Math.max(0, state.questions.length - 1)));
    try {
      if (db.isConfigured()) await db.saveClassroomState(room, state);
      await broadcastClassroomState(io, room, state);
    } catch (error) {
      console.error("Class state sync:", error.message);
      socket.emit("sync-error", { error: "Classroom state could not be saved." });
    }
  });
});

const port = process.env.PORT || 3000;
server.listen(port, "0.0.0.0", async () => {
  console.log(`Smart Classroom running on ${port}`);
  if (!db.isConfigured()) console.warn("Supabase is not configured; set SUPABASE_URL and SUPABASE_SERVICE_ROLE_KEY.");
  try { await bot.configureWebhook(); }
  catch (error) { console.error("Telegram webhook setup failed:", error.message); }
  try { await bot.recoverActiveQuizRuns(); }
  catch (error) { console.error("Telegram quiz recovery failed:", error.message); }
});
