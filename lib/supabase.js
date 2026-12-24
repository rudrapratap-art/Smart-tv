const SUPABASE_URL = (process.env.SUPABASE_URL || "").replace(/\/$/, "");
const SUPABASE_KEY = process.env.SUPABASE_SERVICE_ROLE_KEY || process.env.SUPABASE_SECRET_KEY || "";

function isConfigured() {
  return Boolean(SUPABASE_URL && SUPABASE_KEY);
}

const QUESTIONS_CACHE_TTL_MS = 2500;
let questionsCache = null;
let questionsCacheAt = 0;
let questionsCacheVersion = 0;
let questionsInFlight = null;

function invalidateQuestionsCache() {
  questionsCache = null;
  questionsCacheAt = 0;
  questionsCacheVersion += 1;
  questionsInFlight = null;
}

async function dbRequest(path, options = {}) {
  if (!isConfigured()) throw new Error("Supabase is not configured. Set SUPABASE_URL and SUPABASE_SERVICE_ROLE_KEY.");
  const { returnMeta = false, ...fetchOptions } = options;
  const response = await fetch(`${SUPABASE_URL}/rest/v1/${path}`, {
    ...fetchOptions,
    headers: {
      apikey: SUPABASE_KEY,
      Authorization: `Bearer ${SUPABASE_KEY}`,
      "Content-Type": "application/json",
      ...(fetchOptions.headers || {})
    }
  });
  const body = await response.text();
  if (!response.ok) throw new Error(`Supabase ${response.status}: ${body.slice(0, 500)}`);
  const data = body ? JSON.parse(body) : null;
  return returnMeta ? { data, headers: response.headers } : data;
}

async function getAllRows(path, pageSize = 500) {
  const all = [];
  let offset = 0;
  for (let page = 0; page < 10000; page += 1) {
    const result = await dbRequest(path, {
      returnMeta: true,
      headers: {
        Range: `${offset}-${offset + pageSize - 1}`,
        "Range-Unit": "items",
        Prefer: "count=exact"
      }
    });
    const rows = Array.isArray(result.data) ? result.data : [];
    if (!rows.length) break;
    all.push(...rows);
    const range = result.headers.get("content-range") || "";
    const match = range.match(/\/(\d+|\*)$/);
    if (!match) throw new Error("Supabase pagination response omitted Content-Range; refusing to load an incomplete Question Bank.");
    const total = match[1] !== "*" ? Number(match[1]) : null;
    if (total !== null && offset + rows.length >= total) break;
    // When the API does not report a total, continue until an empty page rather
    // than assuming a short page means the end (Max Rows may clamp each page).
    offset += rows.length;
  }
  return all;
}

function fromRow(row) {
  return {
    id: row.id,
    cls: row.cls || "",
    subject: row.subject || "",
    chapter: row.chapter || "",
    hi: row.hi || "",
    en: row.en || "",
    opts: Array.isArray(row.opts) ? row.opts : [],
    answer: Number(row.answer || 0),
    explain: row.explain || "",
    created_at: row.created_at || null,
    updated_at: row.updated_at || null
  };
}

function toRow(question) {
  return {
    id: String(question.id),
    cls: String(question.cls || ""),
    subject: String(question.subject || ""),
    chapter: String(question.chapter || ""),
    hi: String(question.hi || ""),
    en: String(question.en || ""),
    opts: Array.isArray(question.opts) ? question.opts : Array.isArray(question.options) ? question.options : [question.A, question.B, question.C, question.D].filter(v => v != null),
    answer: Math.max(0, Math.min(3, Number(question.answer) || 0)),
    explain: String(question.explain || question.explanation || "")
  };
}

async function getSyllabusChapters(className = "", subject = "") {
  let query = "syllabus_chapters?select=id,class_name,subject,chapter,chapter_hi,chapter_number,curriculum_version&order=class_name.asc,subject.asc,chapter_number.asc";
  if (className) query += "&class_name=eq." + encodeURIComponent(className);
  if (subject) query += "&subject=eq." + encodeURIComponent(subject);
  return getAllRows(query);
}

async function getQuestions() {
  if (questionsCache && Date.now() - questionsCacheAt < QUESTIONS_CACHE_TTL_MS) return questionsCache;
  if (questionsInFlight) return questionsInFlight;
  const version = questionsCacheVersion;
  const request = (async () => {
    const rows = await getAllRows("questions?select=*&order=created_at.asc");
    const questions = rows.map(fromRow);
    if (version === questionsCacheVersion) {
      questionsCache = questions;
      questionsCacheAt = Date.now();
    }
    return questions;
  })();
  questionsInFlight = request;
  try {
    return await request;
  } finally {
    if (questionsInFlight === request) questionsInFlight = null;
  }
}

async function saveQuestions(questions) {
  const rows = (questions || []).map(toRow);
  if (!rows.length) return [];
  // Postgres cannot upsert the same conflict key twice in one INSERT statement.
  // Collapse duplicate IDs from older browser/localStorage imports before sending.
  const uniqueRows = [...new Map(rows.map(row => [String(row.id), row])).values()];
  await dbRequest("questions?on_conflict=id", {
    method: "POST",
    headers: { Prefer: "resolution=merge-duplicates,return=minimal" },
    body: JSON.stringify(uniqueRows)
  });
  invalidateQuestionsCache();
  return uniqueRows;
}

async function deleteQuestions(ids) {
  const uniqueIds = [...new Set((ids || []).map(id => String(id || "").trim()).filter(Boolean))];
  let deletedCount = 0;
  for (let offset = 0; offset < uniqueIds.length; offset += 100) {
    const chunk = uniqueIds.slice(offset, offset + 100);
    const filter = chunk.map(id => `"${id.replace(/\\/g, "\\\\").replace(/"/g, '\\"')}"`).join(",");
    const deleted = await dbRequest("questions?id=in.(" + encodeURIComponent(filter) + ")", {
      method: "DELETE",
      headers: { Prefer: "return=representation" }
    });
    deletedCount += Array.isArray(deleted) ? deleted.length : 0;
  }
  if (uniqueIds.length) invalidateQuestionsCache();
  return deletedCount;
}

async function appendQuestions(questions) {
  const inputRows = (questions || []).map(toRow);
  if (!inputRows.length) return [];
  const rows = [...new Map(inputRows.map(row => [String(row.id), row])).values()];
  const saved = await dbRequest("questions?on_conflict=id", {
    method: "POST",
    headers: { Prefer: "resolution=merge-duplicates,return=representation" },
    body: JSON.stringify(rows)
  });
  const savedIds = new Set((saved || []).map(row => String(row.id)));
  const missing = rows.filter(row => !savedIds.has(String(row.id)));
  if (missing.length) {
    // Fallback verification uses individual equality filters to avoid long or
    // unsupported IN-filter parsing by intermediate PostgREST proxies.
    const verified = [];
    for (const row of missing) {
      const found = await dbRequest("questions?select=id&id=eq." + encodeURIComponent(row.id) + "&limit=1");
      if (found?.length) verified.push(String(found[0].id));
    }
    verified.forEach(id => savedIds.add(id));
  }
  const stillMissing = rows.filter(row => !savedIds.has(String(row.id)));
  if (stillMissing.length) {
    throw new Error("Supabase में " + stillMissing.length + "/" + rows.length + " प्रश्न save होने की पुष्टि नहीं हुई।");
  }
  invalidateQuestionsCache();
  return rows;
}

async function getClassroomState(room = "CLASS10") {
  const rows = await dbRequest(`classroom_state?select=state&room=eq.${encodeURIComponent(room)}&limit=1`);
  return rows?.[0]?.state || null;
}

async function saveClassroomState(room, state) {
  await dbRequest("classroom_state?on_conflict=room", {
    method: "POST",
    headers: { Prefer: "resolution=merge-duplicates,return=minimal" },
    body: JSON.stringify([{ room, state, updated_at: new Date().toISOString() }])
  });
  return state;
}


async function startTelegramQuiz(quiz) {
  await dbRequest(`telegram_quizzes?room=eq.${encodeURIComponent(quiz.room)}&active=eq.true`, {
    method: "PATCH", headers: { Prefer: "return=minimal" },
    body: JSON.stringify({ active: false })
  });
  const rows = await dbRequest("telegram_quizzes", {
    method: "POST", headers: { Prefer: "return=representation" },
    body: JSON.stringify([quiz])
  });
  return rows?.[0] || quiz;
}

async function getActiveTelegramQuiz(chatId) {
  const rows = await dbRequest(`telegram_quizzes?select=*&chat_id=eq.${encodeURIComponent(String(chatId))}&active=eq.true&order=created_at.desc&limit=1`);
  return rows?.[0] || null;
}

async function addTelegramQuizResponse(response) {
  const rows = await dbRequest("telegram_quiz_responses?on_conflict=quiz_id,user_id", {
    method: "POST",
    headers: { Prefer: "resolution=ignore-duplicates,return=representation" },
    body: JSON.stringify([response])
  });
  return (rows || []).length > 0;
}

async function getTelegramQuizResponses(quizId) {
  return dbRequest(`telegram_quiz_responses?select=user_id,display_name,selected_option,is_correct&quiz_id=eq.${encodeURIComponent(quizId)}`);
}

async function getTelegramQuizHistory() {
  return getAllRows("telegram_quizzes?select=id,room,chat_id,question_id,question_text,class_name,subject,chapter,created_at,active&order=created_at.desc");
}
async function getAllTelegramQuizResponses() {
  return getAllRows("telegram_quiz_responses?select=quiz_id,user_id,display_name,selected_option,is_correct,created_at&order=created_at.desc");
}

async function saveStudentQuizAttempt(attempt) {
  const rows = await dbRequest("student_quiz_attempts?on_conflict=attempt_id", {
    method: "POST",
    headers: { Prefer: "resolution=ignore-duplicates,return=representation" },
    body: JSON.stringify([attempt])
  });
  return rows?.[0] || attempt;
}
async function getStudentQuizAttempts(filters = {}) {
  let query = "student_quiz_attempts?select=attempt_id,student_name,class_name,subject,chapter,mode,total,correct,wrong,skipped,percentage,answers,created_at&order=created_at.desc";
  for (const [key, value] of Object.entries(filters)) {
    if (value) query += "&" + key + "=eq." + encodeURIComponent(value);
  }
  return getAllRows(query);
}

async function saveClassroomStudentScore(score) {
  const rows = await dbRequest("classroom_student_scores?on_conflict=id", {
    method: "POST", headers: { Prefer: "resolution=merge-duplicates,return=representation" },
    body: JSON.stringify([score])
  });
  return rows?.[0] || score;
}
async function getClassroomStudentScores() {
  return getAllRows("classroom_student_scores?select=id,student_name,class_name,subject,chapter,question_text,is_correct,created_at&order=created_at.desc");
}
async function deleteAllClassroomStudentScores() {
  const rows = await dbRequest("classroom_student_scores?id=not.is.null", {
    method: "DELETE", headers: { Prefer: "return=representation" }
  });
  return Array.isArray(rows) ? rows.length : 0;
}

async function deleteOldPerformanceData(retentionMonths = 2) {
  const cutoff = new Date();
  cutoff.setUTCMonth(cutoff.getUTCMonth() - retentionMonths);
  const filter = "created_at=lt." + encodeURIComponent(cutoff.toISOString());
  const responses = await dbRequest("telegram_quiz_responses?" + filter, { method: "DELETE", headers: { Prefer: "return=representation" } });
  const quizzes = await dbRequest("telegram_quizzes?" + filter, { method: "DELETE", headers: { Prefer: "return=representation" } });
  const manualScores = await dbRequest("classroom_student_scores?" + filter, { method: "DELETE", headers: { Prefer: "return=representation" } });
  return { responses: responses?.length || 0, manualScores: manualScores?.length || 0, quizzes: quizzes?.length || 0 };
}


async function getTeacherStudents(className = "") {
  let query = "teacher_students?select=id,full_name,class_name,roll_number,active,created_at,updated_at&active=eq.true&order=class_name.asc,full_name.asc";
  if (className) query += "&class_name=eq." + encodeURIComponent(className);
  return getAllRows(query);
}
async function saveTeacherStudent(student) {
  const rows = await dbRequest("teacher_students?on_conflict=class_name,full_name", {
    method: "POST",
    headers: { Prefer: "resolution=merge-duplicates,return=representation" },
    body: JSON.stringify([{ ...student, updated_at: new Date().toISOString() }])
  });
  return rows?.[0] || student;
}
async function saveTeacherStudents(students) {
  if (!students.length) return [];
  return dbRequest("teacher_students?on_conflict=class_name,full_name", {
    method: "POST", headers: { Prefer: "resolution=merge-duplicates,return=representation" },
    body: JSON.stringify(students.map(student => ({ ...student, updated_at: new Date().toISOString() })))
  });
}
async function updateTeacherStudent(id, changes) {
  const rows = await dbRequest("teacher_students?id=eq." + encodeURIComponent(id), {
    method: "PATCH", headers: { Prefer: "return=representation" },
    body: JSON.stringify({ ...changes, updated_at: new Date().toISOString() })
  });
  return rows?.[0] || null;
}
async function deleteTeacherStudent(id) {
  const rows = await dbRequest("teacher_students?id=eq." + encodeURIComponent(id), {
    method: "DELETE", headers: { Prefer: "return=representation" }
  });
  return Array.isArray(rows) ? rows.length : 0;
}
async function getAttendance(className, attendanceDate) {
  const students = await getTeacherStudents(className);
  if (!students.length) return [];
  const ids = students.map(student => student.id);
  const rows = await getAllRows("student_attendance?select=id,student_id,attendance_date,status,note,marked_at&attendance_date=eq." +
    encodeURIComponent(attendanceDate) + "&student_id=in.(" + ids.map(encodeURIComponent).join(",") + ")");
  const byStudent = new Map(rows.map(row => [row.student_id, row]));
  return students.map(student => ({ ...student, attendance: byStudent.get(student.id) || null }));
}
async function saveAttendance(records) {
  if (!records.length) return [];
  return dbRequest("student_attendance?on_conflict=student_id,attendance_date", {
    method: "POST",
    headers: { Prefer: "resolution=merge-duplicates,return=representation" },
    body: JSON.stringify(records.map(row => ({ ...row, marked_at: new Date().toISOString() })))
  });
}
async function getAttendanceReport(className, fromDate, toDate) {
  let query = "student_attendance?select=id,student_id,attendance_date,status,teacher_students!inner(full_name,class_name,roll_number)&attendance_date=gte." +
    encodeURIComponent(fromDate) + "&attendance_date=lte." + encodeURIComponent(toDate) + "&order=attendance_date.desc";
  if (className) query += "&teacher_students.class_name=eq." + encodeURIComponent(className);
  return getAllRows(query);
}
async function getRecentTelegramQuizResponses(limit = 25) {
  const count = Math.max(1, Math.min(100, Number(limit) || 25));
  return dbRequest("telegram_quiz_responses?select=quiz_id,user_id,display_name,selected_option,is_correct,created_at&order=created_at.desc&limit=" + count);
}

async function saveTelegramQuizSession(session) {
  await dbRequest("telegram_quiz_sessions?on_conflict=chat_id", {
    method: "POST", headers: { Prefer: "resolution=merge-duplicates,return=minimal" },
    body: JSON.stringify([{ ...session, updated_at: new Date().toISOString() }])
  });
}
async function getActiveTelegramQuizSessions() {
  return dbRequest("telegram_quiz_sessions?select=*&active=eq.true&order=updated_at.asc");
}
async function stopTelegramQuizSession(chatId) {
  await dbRequest("telegram_quiz_sessions?chat_id=eq." + encodeURIComponent(String(chatId)) + "&active=eq.true", {
    method: "PATCH", headers: { Prefer: "return=minimal" },
    body: JSON.stringify({ active: false, status: "stopped", updated_at: new Date().toISOString() })
  });
}
async function closeTelegramQuiz(quizId) {
  await dbRequest("telegram_quizzes?id=eq." + encodeURIComponent(String(quizId)) + "&active=eq.true", {
    method: "PATCH", headers: { Prefer: "return=minimal" },
    body: JSON.stringify({ active: false })
  });
}

async function stopTelegramQuiz(room) {
  await dbRequest(`telegram_quizzes?room=eq.${encodeURIComponent(room)}&active=eq.true`, {
    method: "PATCH", headers: { Prefer: "return=minimal" },
    body: JSON.stringify({ active: false })
  });
}

async function addGamificationPoints(event) {
  const rows = await dbRequest("gamification_points?on_conflict=attempt_id", {
    method: "POST", headers: { Prefer: "resolution=ignore-duplicates,return=representation" },
    body: JSON.stringify([event])
  });
  return rows?.[0] || null;
}
async function getGamificationPoints(className = "") {
  let query = "gamification_points?select=student_name,class_name,points,correct,total,percentage,created_at&order=created_at.desc";
  if (className) query += "&class_name=eq." + encodeURIComponent(className);
  return getAllRows(query);
}
async function addGamificationBadge(badge) {
  const rows = await dbRequest("gamification_badges?on_conflict=student_name,class_name,badge_code", {
    method: "POST", headers: { Prefer: "resolution=ignore-duplicates,return=representation" },
    body: JSON.stringify([badge])
  });
  return rows?.[0] || null;
}
async function getGamificationBadges(studentName = "", className = "") {
  let query = "gamification_badges?select=student_name,class_name,badge_code,badge_name,earned_at&order=earned_at.desc";
  if (studentName) query += "&student_name=eq." + encodeURIComponent(studentName);
  if (className) query += "&class_name=eq." + encodeURIComponent(className);
  return getAllRows(query);
}
async function createTeamBattle(battle) {
  const rows = await dbRequest("team_battles", {
    method: "POST", headers: { Prefer: "return=representation" },
    body: JSON.stringify([battle])
  });
  return rows?.[0] || null;
}
async function getTeamBattle(id) {
  const rows = await dbRequest("team_battles?select=*&id=eq." + encodeURIComponent(id) + "&limit=1");
  return rows?.[0] || null;
}
async function listTeamBattles(className = "") {
  let query = "team_battles?select=*&order=created_at.desc&limit=30";
  if (className) query += "&class_name=eq." + encodeURIComponent(className);
  return dbRequest(query);
}
async function updateTeamBattle(id, changes) {
  const rows = await dbRequest("team_battles?id=eq." + encodeURIComponent(id), {
    method: "PATCH", headers: { Prefer: "return=representation" }, body: JSON.stringify(changes)
  });
  return rows?.[0] || null;
}
async function saveTeamBattleMemberCodes(codes) {
  if (!codes.length) return [];
  return dbRequest("team_battle_member_codes?on_conflict=battle_id,student_name", {
    method: "POST", headers: { Prefer: "resolution=merge-duplicates,return=representation" },
    body: JSON.stringify(codes)
  });
}
async function getTeamBattleMemberCode(battleId, studentName) {
  const rows = await dbRequest("team_battle_member_codes?select=battle_id,student_name,team_name,code_hash&battle_id=eq." +
    encodeURIComponent(battleId) + "&student_name=eq." + encodeURIComponent(studentName) + "&limit=1");
  return rows?.[0] || null;
}
async function getTeamBattleMembers(battleId) {
  return getAllRows("team_battle_member_codes?select=battle_id,student_name,team_name&battle_id=eq." + encodeURIComponent(battleId) + "&order=student_name.asc");
}
async function addTeamBattleAnswer(answer) {
  const rows = await dbRequest("team_battle_answers?on_conflict=battle_id,question_id,student_name", {
    method: "POST", headers: { Prefer: "resolution=ignore-duplicates,return=representation" },
    body: JSON.stringify([answer])
  });
  return rows?.[0] || null;
}
async function getTeamBattleAnswer(battleId, questionId, studentName) {
  const rows = await dbRequest("team_battle_answers?select=battle_id,question_id,student_name,team_name,is_correct,points&battle_id=eq." +
    encodeURIComponent(battleId) + "&question_id=eq." + encodeURIComponent(questionId) +
    "&student_name=eq." + encodeURIComponent(studentName) + "&limit=1");
  return rows?.[0] || null;
}
async function getTeamBattleAnswers(battleId) {
  return getAllRows("team_battle_answers?select=question_id,student_name,team_name,is_correct,points,created_at&battle_id=eq." + encodeURIComponent(battleId));
}

module.exports = { addGamificationPoints, getGamificationPoints, addGamificationBadge, getGamificationBadges, createTeamBattle, getTeamBattle, listTeamBattles, updateTeamBattle, saveTeamBattleMemberCodes, getTeamBattleMemberCode, getTeamBattleMembers, addTeamBattleAnswer, getTeamBattleAnswer, getTeamBattleAnswers, isConfigured, getQuestions, invalidateQuestionsCache, getSyllabusChapters, saveQuestions, deleteQuestions, appendQuestions, getClassroomState, saveClassroomState, startTelegramQuiz, getActiveTelegramQuiz, addTelegramQuizResponse, getTelegramQuizResponses, getTelegramQuizHistory, getAllTelegramQuizResponses, saveStudentQuizAttempt, getStudentQuizAttempts, getTeacherStudents, saveTeacherStudent, saveTeacherStudents, updateTeacherStudent, deleteTeacherStudent, getAttendance, saveAttendance, getAttendanceReport, getRecentTelegramQuizResponses, saveClassroomStudentScore, getClassroomStudentScores, deleteAllClassroomStudentScores, deleteOldPerformanceData, closeTelegramQuiz, stopTelegramQuiz, saveTelegramQuizSession, getActiveTelegramQuizSessions, stopTelegramQuizSession };
