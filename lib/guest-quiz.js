const crypto = require("crypto");

function isUsableQuestion(question) {
  return Boolean(
    question &&
    question.id !== undefined &&
    question.id !== null &&
    (String(question.hi || "").trim() || String(question.en || "").trim()) &&
    Array.isArray(question.opts) &&
    question.opts.length === 4 &&
    question.opts.every(option => String(option ?? "").trim()) &&
    Number.isInteger(Number(question.answer)) &&
    Number(question.answer) >= 0 &&
    Number(question.answer) <= 3
  );
}

function toPublicQuestion(question) {
  return {
    id: String(question.id),
    cls: String(question.cls || ""),
    subject: String(question.subject || ""),
    chapter: String(question.chapter || ""),
    hi: String(question.hi || ""),
    en: String(question.en || ""),
    opts: question.opts.map(option => String(option))
  };
}

function filterQuestions(questions, filters = {}) {
  return (Array.isArray(questions) ? questions : []).filter(question =>
    isUsableQuestion(question) &&
    String(question.cls || "") === String(filters.cls || "") &&
    String(question.subject || "") === String(filters.subject || "") &&
    String(question.chapter || "") === String(filters.chapter || "")
  );
}

function sortText(a, b) {
  return String(a).localeCompare(String(b), undefined, { numeric: true, sensitivity: "base" });
}

function buildCatalog(questions) {
  const classes = new Map();
  for (const question of (Array.isArray(questions) ? questions : [])) {
    if (!isUsableQuestion(question)) continue;
    const cls = String(question.cls || "").trim();
    const subject = String(question.subject || "").trim();
    const chapter = String(question.chapter || "").trim();
    if (!cls || !subject || !chapter) continue;
    if (!classes.has(cls)) classes.set(cls, new Map());
    const subjects = classes.get(cls);
    if (!subjects.has(subject)) subjects.set(subject, new Map());
    const chapters = subjects.get(subject);
    chapters.set(chapter, (chapters.get(chapter) || 0) + 1);
  }
  return [...classes.entries()].sort((a,b)=>sortText(a[0],b[0])).map(([name, subjects]) => ({
    name,
    subjects: [...subjects.entries()].sort((a,b)=>sortText(a[0],b[0])).map(([subject, chapters]) => ({
      name: subject,
      chapters: [...chapters.entries()].sort((a,b)=>sortText(a[0],b[0])).map(([chapter, count]) => ({ name: chapter, count }))
    }))
  }));
}

function shuffle(items) {
  const output = [...items];
  for (let i = output.length - 1; i > 0; i -= 1) {
    const j = crypto.randomInt(i + 1);
    [output[i], output[j]] = [output[j], output[i]];
  }
  return output;
}

function selectQuestions(questions, filters, count = 10) {
  const filtered = filterQuestions(questions, filters);
  const requested = Math.max(1, Math.min(50, Number.parseInt(count, 10) || 10));
  return {
    availableCount: filtered.length,
    questions: shuffle(filtered).slice(0, requested)
  };
}

function gradeQuiz(questions, answers) {
  if (!Array.isArray(answers) || answers.length < 1 || answers.length > 50) {
    throw new Error("Invalid answer list.");
  }
  const byId = new Map(filterQuestions(questions, {
    cls: questions[0]?.cls, subject: questions[0]?.subject, chapter: questions[0]?.chapter
  }).map(question => [String(question.id), question]));
  const seen = new Set();
  const review = answers.map(item => {
    const id = String(item?.id || "");
    if (!id || seen.has(id)) throw new Error("Duplicate or invalid question ID.");
    seen.add(id);
    const question = byId.get(id);
    if (!question) throw new Error("Question does not belong to this quiz.");
    const selected = item.selectedOption === null || item.selectedOption === undefined || item.selectedOption === ""
      ? null : Number(item.selectedOption);
    if (selected !== null && (!Number.isInteger(selected) || selected < 0 || selected > 3)) {
      throw new Error("Invalid selected option.");
    }
    const answer = Number(question.answer);
    const isCorrect = selected !== null && selected === answer;
    return {
      id,
      question: String(question.hi || question.en || ""),
      questionHi: String(question.hi || ""),
      questionEn: String(question.en || ""),
      opts: question.opts.map(String),
      selectedOption: selected,
      answer,
      isCorrect,
      explain: String(question.explain || ""),
      cls: String(question.cls || ""),
      subject: String(question.subject || ""),
      chapter: String(question.chapter || "")
    };
  });
  const correct = review.filter(item => item.isCorrect).length;
  const skipped = review.filter(item => item.selectedOption === null).length;
  const total = review.length;
  return {
    total,
    correct,
    wrong: total - correct - skipped,
    skipped,
    percentage: Math.round((correct / Math.max(1, total)) * 100),
    review
  };
}


const attemptSessions = new Map();
const ATTEMPT_TTL_MS = 2 * 60 * 60 * 1000;

function purgeExpiredAttempts(now = Date.now()) {
  for (const [token, session] of attemptSessions) {
    if (session.expiresAt <= now || session.completed) attemptSessions.delete(token);
  }
}

function createAttempt(questions, filters, mode = "practice") {
  if (!["practice", "exam"].includes(mode)) throw new Error("Invalid quiz mode.");
  if (!Array.isArray(questions) || questions.length < 1 || questions.length > 50) {
    throw new Error("Invalid quiz question list.");
  }
  purgeExpiredAttempts();
  const token = crypto.randomUUID();
  const snapshot = questions.map(question => ({ ...question, opts: [...question.opts] }));
  const normalizedFilters = {
    cls: String(filters?.cls || ""),
    subject: String(filters?.subject || ""),
    chapter: String(filters?.chapter || "")
  };
  attemptSessions.set(token, {
    mode,
    filters: normalizedFilters,
    questions: snapshot,
    createdAt: Date.now(),
    expiresAt: Date.now() + ATTEMPT_TTL_MS,
    completed: false
  });
  return token;
}

function getAttempt(token) {
  if (typeof token !== "string" || !/^[0-9a-f-]{36}$/i.test(token)) return null;
  const session = attemptSessions.get(token);
  if (!session || session.expiresAt <= Date.now() || session.completed) {
    attemptSessions.delete(token);
    return null;
  }
  return session;
}

function checkAttemptAnswer(token, questionId, selectedOption) {
  const session = getAttempt(token);
  if (!session) throw new Error("Quiz session expired. नया टेस्ट शुरू करें।");
  if (session.mode !== "practice") throw new Error("Exam Mode में टेस्ट submit होने से पहले answer check उपलब्ध नहीं है।");
  const question = session.questions.find(item => String(item.id) === String(questionId));
  if (!question) throw new Error("Question इस quiz session का हिस्सा नहीं है।");
  const selected = Number(selectedOption);
  if (!Number.isInteger(selected) || selected < 0 || selected > 3) throw new Error("Invalid selected option.");
  return {
    correct: selected === Number(question.answer),
    answer: Number(question.answer),
    explain: String(question.explain || "")
  };
}

function gradeAttempt(token, answers) {
  const session = getAttempt(token);
  if (!session) throw new Error("Quiz session expired या पहले submit हो चुका है। नया टेस्ट शुरू करें।");
  const result = gradeQuiz(session.questions, answers);
  if (result.total !== session.questions.length) throw new Error("सभी quiz questions का submission जरूरी है।");
  // Keep the attempt alive until the caller has persisted the result. If the
  // database is temporarily unavailable, the student can safely retry submit.
  return result;
}

function completeAttempt(token) {
  const session = getAttempt(token);
  if (!session) return false;
  session.completed = true;
  attemptSessions.delete(token);
  return true;
}

module.exports = { isUsableQuestion, toPublicQuestion, filterQuestions, buildCatalog, selectQuestions, gradeQuiz, createAttempt, getAttempt, checkAttemptAnswer, gradeAttempt, completeAttempt, purgeExpiredAttempts };
