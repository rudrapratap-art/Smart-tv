const db = require("./lib/supabase");
const gemini = require("./lib/gemini");
const { broadcastClassroomState } = require("./lib/classroom-state");

const BOT_TOKEN = process.env.TELEGRAM_BOT_TOKEN || "";
let webhookConfigured = false;
const ADMIN_IDS = new Set([...(process.env.TELEGRAM_ADMIN_IDS || "").split(","), process.env.TELEGRAM_ADMIN_ID || ""] .map(id => id.trim()).filter(Boolean));
function isAuthorizedAdmin(userId) { return ADMIN_IDS.has(String(userId || "")); }
const DEFAULT_ROOM = String(process.env.CLASSROOM_ROOM || "CLASS10").toUpperCase();

async function telegram(method, payload = {}) {
  if (!BOT_TOKEN) throw new Error("TELEGRAM_BOT_TOKEN is not configured");
  const response = await fetch(`https://api.telegram.org/bot${BOT_TOKEN}/${method}`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(payload)
  });
  const result = await response.json();
  if (!result.ok) throw new Error(result.description || "Telegram API request failed");
  return result.result;
}

function escapeHtml(value) {
  return String(value ?? "").replace(/[&<>"']/g, ch => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[ch]));
}

const mainKeyboard = {
  // TV classroom controls
  keyboard: [
    [{ text: "🏠 Home" }, { text: "📂 Tools Menu" }],
    [{ text: "🎓 Select Questions" }],
    [{ text: "▶️ Next" }, { text: "◀️ Previous" }],
    [{ text: "👁 Show Answer" }, { text: "🙈 Hide Answer" }]
  ],
  resize_keyboard: true,
  is_persistent: true,
  input_field_placeholder: "TV classroom controls…"
};

const secondKeyboard = {
  // Telegram group quiz and question-bank tools only.
  keyboard: [
    [{ text: "📲 Start Group Quiz" }],
    [{ text: "📊 Download Reports" }],
    [{ text: "✨ Generate Questions" }],
    [{ text: "🤖 AI Assistant – Chat" }],
    [{ text: "💾 Backup" }, { text: "♻️ Restore" }],
    [{ text: "📄 CSV Help" }, { text: "📥 CSV Template" }],
    [{ text: "⬅️ Main Menu" }]
  ],
  resize_keyboard: true,
  is_persistent: true,
  input_field_placeholder: "Quiz and question bank tools…"
};

async function reply(chatId, text, keyboard = mainKeyboard) {
  return telegram("sendMessage", {
    chat_id: chatId, text, parse_mode: "HTML",
    disable_web_page_preview: true,
    reply_markup: keyboard
  });
}

const selectionSessions = new Map();
const pendingCsvImports = new Map();
const pendingRestores = new Map();
const pendingAiGenerations = new Map();
const aiGenerationFlows = new Map();
const aiChatSessions = new Map();
const aiAssistant = require("./lib/ai-assistant");
const aiFormat = require("./public/ai-format");
const aiIntents = require("./lib/ai-intents");
const { createActionEngine } = require("./lib/action-engine");
const practiceSessions = new Map();
const activePracticeTokens = new Map();
const pendingAiGroupQuizzes = new Map();

function aiSessionKey(chatId, userId) {
  return String(chatId) + ":" + String(userId);
}

function practiceSessionKey(chatId, userId) {
  return String(chatId) + ":" + String(userId);
}

async function sendRandomPracticeQuestion(chatId, senderId, filters = {}) {
  const bank = await db.getQuestions();
  let candidates = bank.filter(q =>
    Array.isArray(q.opts) && q.opts.length === 4 &&
    q.opts.every(option => String(option ?? "").trim()) &&
    Number.isInteger(Number(q.answer)) && Number(q.answer) >= 0 && Number(q.answer) <= 3 &&
    (String(q.hi || "").trim() || String(q.en || "").trim())
  );
  if (filters.cls) candidates = candidates.filter(q =>
    normalizeAiClass(q.cls).toLowerCase() === normalizeAiClass(filters.cls).toLowerCase()
  );
  if (filters.subject) candidates = candidates.filter(q =>
    String(q.subject || "").trim().toLowerCase() === filters.subject.toLowerCase()
  );
  if (filters.chapter) candidates = candidates.filter(q =>
    normalizeAiChapter(q.chapter) === normalizeAiChapter(filters.chapter)
  );
  if (!candidates.length) {
    const scope = [filters.cls, filters.subject, filters.chapter].filter(Boolean).join(" / ");
    await reply(chatId, "इस selection में Question Bank का कोई valid MCQ नहीं मिला" +
      (scope ? ": " + escapeHtml(scope) : "") +
      "। किसी दूसरे Class/Subject का नाम बताएं या Question Bank में सवाल जोड़ें।", secondKeyboard);
    return false;
  }

  const key = practiceSessionKey(chatId, senderId);
  for (const [oldToken, oldPractice] of activePracticeTokens) {
    if (oldPractice.ownerKey === key || Date.now() - oldPractice.createdAt > 2 * 60 * 60 * 1000) {
      activePracticeTokens.delete(oldToken);
    }
  }
  const session = practiceSessions.get(key) || { filters, seenIds: [] };
  session.filters = filters;
  const seen = new Set(session.seenIds.map(String));
  let available = candidates.filter(q => !seen.has(String(q.id)));
  if (!available.length) {
    session.seenIds = [];
    available = candidates;
  }
  const question = available[Math.floor(Math.random() * available.length)];
  session.seenIds.push(String(question.id));
  session.seenIds = session.seenIds.slice(-Math.min(30, candidates.length));
  practiceSessions.set(key, session);

  const token = Date.now().toString(36) + Math.random().toString(36).slice(2, 10);
  const questionText = [question.hi, question.en]
    .map(value => String(value || "").trim())
    .filter((value, index, all) => value && all.indexOf(value) === index)
    .join("\n\n");
  const options = question.opts.map((option, index) => ({
    text: String.fromCharCode(65 + index),
    callback_data: "practice_answer:" + token + ":" + index
  }));
  const inlineKeyboard = [];
  for (let i = 0; i < options.length; i += 2) inlineKeyboard.push(options.slice(i, i + 2));
  const scope = [question.cls, question.subject, question.chapter].filter(Boolean).join(" • ");
  const messageText = "🎯 <b>Random MCQ Practice</b>\n" +
    "📚 " + escapeHtml(scope) + "\n\n" +
    "<b>" + escapeHtml(questionText) + "</b>\n\n" +
    question.opts.map((option, index) =>
      "<b>" + String.fromCharCode(65 + index) + ".</b> " + escapeHtml(option)
    ).join("\n");
  activePracticeTokens.set(token, {
    ownerKey: key, chatId: String(chatId), userId: String(senderId),
    question, messageText, filters, createdAt: Date.now(), answered: false
  });
  await telegram("sendMessage", {
    chat_id: chatId, text: messageText, parse_mode: "HTML",
    reply_markup: { inline_keyboard: inlineKeyboard }
  });
  return true;
}

async function sendAiChatAnswer(chatId, answer) {
  const maxLength = 3500;
  const chunks = [];
  let current = "";
  for (const line of String(answer || "").split("\n")) {
    if (line.length > maxLength) {
      if (current) { chunks.push(current); current = ""; }
      const tokens = line.match(/&(?:amp|lt|gt|quot|#39);|<[^>]*>|[\s\S]/g) || [];
      let part = "";
      for (const token of tokens) {
        if (part.length + token.length > maxLength && part) { chunks.push(part); part = ""; }
        part += token;
      }
      if (part) chunks.push(part);
      continue;
    }
    if (current && current.length + line.length + 1 > maxLength) {
      chunks.push(current);
      current = line;
    } else {
      current += (current ? "\n" : "") + line;
    }
  }
  if (current) chunks.push(current);
  if (!chunks.length) return;
  await reply(chatId, chunks[0], secondKeyboard);
  for (const chunk of chunks.slice(1)) {
    await telegram("sendMessage", {
      chat_id: chatId, text: chunk, parse_mode: "HTML",
      disable_web_page_preview: true
    });
  }
}

async function showAiGroupQuizConfirmation(chatId, senderId, language, options = {}) {
  const bank = await db.getQuestions();
  const saved = await getState(DEFAULT_ROOM, bank);
  const candidates = filterQuestionBank(bank, options.filter || {});
  if (!candidates.length) throw new Error("चुने गए Class/Subject/Chapter में Question Bank का कोई सवाल नहीं मिला।");
  const count = Number(options.count ?? saved.telegramQuizQuestionCount ?? candidates.length);
  const timePerQuestion = Number(options.timePerQuestion ?? saved.telegramQuizTimePerQuestion ?? QUIZ_QUESTION_SECONDS);
  const durationMinutes = Number(options.durationMinutes ?? saved.telegramQuizDurationMinutes ?? 0);
  if (!Number.isInteger(count) || count < 1 || count > candidates.length) {
    throw new Error("इस selection में केवल " + candidates.length + " सवाल उपलब्ध हैं। प्रश्नों की संख्या कम करें।");
  }
  if (!Number.isInteger(timePerQuestion) || timePerQuestion < 5 || timePerQuestion > 300) {
    throw new Error("हर प्रश्न का समय 5 से 300 सेकंड के बीच होना चाहिए।");
  }
  if (!Number.isInteger(durationMinutes) || durationMinutes < 0 || durationMinutes > 480) {
    throw new Error("Quiz की कुल अवधि 0 से 480 मिनट के बीच होनी चाहिए।");
  }
  const filter = options.filter || {};
  const pending = {
    userId: String(senderId), stage: "confirm", createdAt: Date.now(),
    language, filter, count, timePerQuestion, durationMinutes
  };
  pendingAiGroupQuizzes.set(String(chatId), pending);
  const languageLabel = ({ hi: "हिन्दी", en: "English", both: "हिन्दी + English" }[language] || "हिन्दी + English");
  const details = [
    "🧾 <b>Telegram Group Quiz — Confirmation</b>",
    "🎓 Class: <b>" + escapeHtml(filter.cls || "All") + "</b>",
    "📘 Subject: <b>" + escapeHtml(filter.subject || "All") + "</b>",
    "📖 Chapter: <b>" + escapeHtml(filter.chapter || "All") + "</b>",
    "📚 कुल प्रश्न: <b>" + count + "</b>",
    "🌐 भाषा: <b>" + languageLabel + "</b>",
    "⏱️ प्रति प्रश्न: <b>" + timePerQuestion + " सेकंड</b>",
    "⌛ कुल अवधि: <b>" + (durationMinutes > 0 ? durationMinutes + " मिनट" : "कोई समय सीमा नहीं") + "</b>",
    "",
    "Quiz शुरू करने से पहले सेटिंग जाँच लें।"
  ].join("\n");
  await telegram("sendMessage", {
    chat_id: chatId, text: details, parse_mode: "HTML",
    reply_markup: { inline_keyboard: [[
      { text: "✅ Confirm & Start", callback_data: "aiq:confirm" },
      { text: "❌ Cancel", callback_data: "aiq:cancel" }
    ]] }
  });
}

async function handleAiChatMessage(chatId, senderId, rawText, chatType = "private", io) {
  const key = aiSessionKey(chatId, senderId);
  const session = aiChatSessions.get(key) || { history: [], startedAt: Date.now() };
  aiChatSessions.set(key, session);
  await telegram("sendChatAction", { chat_id: chatId, action: "typing" });

  const quizAction = aiIntents.detectGroupQuizCommand(rawText);
  if (quizAction) {
    if (!isAuthorizedAdmin(senderId)) {
      await reply(chatId, "🔒 Group Quiz को AI से शुरू या बंद करने का अधिकार केवल authorized admin के पास है।", secondKeyboard);
      return;
    }
    const targetChatId = ["group", "supergroup"].includes(chatType)
      ? String(chatId)
      : String(process.env.TELEGRAM_GROUP_CHAT_ID || "").trim();
    if (!targetChatId) {
      await reply(chatId, "📲 AI से Group Quiz चलाने के लिए Group में Bot खोलकर /ai भेजें, फिर लिखें: <code>Group Quiz Start</code>।\nPrivate Chat से चलाना हो तो Render में TELEGRAM_GROUP_CHAT_ID सेट करें।", secondKeyboard);
      return;
    }
    if (quizAction === "start") {
      if (!["group", "supergroup"].includes(chatType)) {
        await reply(chatId, "कृपया Telegram Group में /ai खोलकर वहीं Quiz शुरू करें।", secondKeyboard);
        return;
      }
      const direct = aiIntents.parseDirectGroupQuizRequest(rawText);
      const bank = await db.getQuestions();
      if (direct && direct.cls && direct.subject && direct.chapter) {
        const canonicalChapter = await resolveCanonicalAiChapter(direct.cls, direct.subject, direct.chapter);
        const syllabus = await getAiSyllabusChapters(direct.cls, direct.subject);
        const syllabusMatch = syllabus.find(row => normalizeAiChapter(row.chapter) === normalizeAiChapter(canonicalChapter));
        const chapterName = syllabusMatch ? String(syllabusMatch.chapter).trim() : canonicalChapter;
        const matched = bank.filter(q =>
          normalizeAiClass(q.cls).toLowerCase() === normalizeAiClass(direct.cls).toLowerCase() &&
          String(q.subject || "").trim().toLowerCase() === direct.subject.toLowerCase() &&
          normalizeAiChapter(q.chapter) === normalizeAiChapter(chapterName)
        );
        if (!matched.length) {
          await reply(chatId, "⚠️ <b>इस chapter में saved questions नहीं मिले।</b>\n" +
            escapeHtml(direct.cls + " / " + direct.subject + " / " + chapterName) +
            "\nपहले Question Bank में इस chapter के questions जोड़ें। Quiz के लिए कोई नया question generate या save नहीं किया गया।", secondKeyboard);
          return;
        }
        const actualClass = String(matched[0].cls);
        const actualSubject = String(matched[0].subject);
        const actualChapter = String(matched[0].chapter);
        const quizOverrides = {};
        if (direct.count !== null) {
          if (!Number.isInteger(direct.count) || direct.count < 1 || direct.count > 500) throw new Error("प्रश्नों की संख्या 1 से 500 के बीच रखें।");
          quizOverrides.count = direct.count;
        }
        if (direct.timePerQuestion !== null) {
          if (!Number.isInteger(direct.timePerQuestion) || direct.timePerQuestion < 5 || direct.timePerQuestion > 300) throw new Error("हर प्रश्न का समय 5 से 300 सेकंड के बीच रखें।");
          quizOverrides.timePerQuestion = direct.timePerQuestion;
        }
        if (direct.durationMinutes !== null) {
          if (!Number.isInteger(direct.durationMinutes) || direct.durationMinutes < 1 || direct.durationMinutes > 480) throw new Error("Quiz की कुल अवधि 1 से 480 मिनट के बीच रखें।");
          quizOverrides.durationMinutes = direct.durationMinutes;
        }
        await showAiGroupQuizConfirmation(chatId, senderId, direct.language, {
          filter: { cls: actualClass, subject: actualSubject, chapter: actualChapter },
          ...quizOverrides
        });
        return;
      }
      const classes = [...new Set(bank.map(q => String(q.cls || "").trim()).filter(Boolean))].sort();
      if (!classes.length) throw new Error("Question Bank खाली है। पहले questions जोड़ें।");
      pendingAiGroupQuizzes.set(String(chatId), { userId: String(senderId), stage: "class", classes, createdAt: Date.now() });
      await telegram("sendMessage", {
        chat_id: chatId, text: "🎓 <b>AI Group Quiz — Class चुनें</b>\nकिस Class का saved Question Bank चलाना है?",
        parse_mode: "HTML",
        reply_markup: { inline_keyboard: classes.map((v, i) => [{ text: v, callback_data: "aiq:class:" + i }]).concat([[{ text: "❌ Cancel", callback_data: "aiq:cancel" }]]) }
      });
    } else {
      const result = await assistantActionEngine.execute("telegram_group_quiz.stop", { senderId, targetChatId });
      if (!result.ok) {
        await reply(chatId, "⚠️ Group Quiz stop नहीं हुआ: " + escapeHtml(result.message), secondKeyboard);
      } else if (result.data.alreadyStopped) {
        await reply(chatId, "अभी उस Telegram Group में कोई active Quiz नहीं है।", secondKeyboard);
      } else if (targetChatId !== String(chatId)) {
        await reply(chatId, "⏹ Group Quiz रोक दिया गया और स्थिति verify हो गई।", secondKeyboard);
      }
    }
    return;
  }

  if (aiIntents.isPracticeNextRequest(rawText)) {
    const result = await assistantActionEngine.execute("practice.next", { chatId, senderId });
    if (!result.ok && result.code !== "EXECUTION_FAILED") {
      await reply(chatId, escapeHtml(result.message), secondKeyboard);
    } else if (!result.ok) {
      await reply(chatId, "⚠️ Practice का अगला सवाल नहीं भेजा जा सका: " + escapeHtml(result.message), secondKeyboard);
    }
    return;
  }
  const activePractice = practiceSessions.get(practiceSessionKey(chatId, senderId));
  const practiceContextUpdate = aiIntents.parsePracticeContextUpdate(rawText);
  if (activePractice && practiceContextUpdate) {
    const result = await assistantActionEngine.execute("practice.change_class", {
      chatId, senderId, cls: practiceContextUpdate.cls
    });
    if (result.ok) {
      session.history.push({ role: "user", content: rawText });
      session.history.push({ role: "assistant", content: result.data.cls + " के लिए Practice जारी रखी गई।" });
      session.history = session.history.slice(-12);
      aiChatSessions.set(key, session);
    } else {
      await reply(chatId, "⚠️ Class बदलने पर नया प्रश्न नहीं भेजा जा सका: " + escapeHtml(result.message), secondKeyboard);
    }
    return;
  }

  const practiceRequest = aiIntents.parseRandomPracticeRequest(rawText, session.history);
  if (practiceRequest?.changeChapter) {
    const result = await assistantActionEngine.execute("practice.change_chapter", { chatId, senderId });
    if (!result.ok) {
      await reply(chatId, "⚠️ " + escapeHtml(result.message), secondKeyboard);
      return;
    }
    session.history.push({ role: "user", content: rawText });
    session.history.push({ role: "assistant", content: "दूसरे chapter " + result.data.chapter + " से नया MCQ पूछा गया।" });
    session.history = session.history.slice(-12);
    aiChatSessions.set(key, session);
    return;
  }
  if (practiceRequest) {
    const current = practiceSessions.get(practiceSessionKey(chatId, senderId));
    const filters = {
      ...practiceRequest,
      cls: practiceRequest.cls || current?.filters?.cls || "",
      subject: practiceRequest.subject || current?.filters?.subject || "",
      chapter: practiceRequest.chapter || current?.filters?.chapter || ""
    };
    const result = await assistantActionEngine.execute("practice.ask_random", { chatId, senderId, filters });
    if (!result.ok) {
      await reply(chatId, "⚠️ Practice शुरू नहीं हो सकी: " + escapeHtml(result.message), secondKeyboard);
      return;
    }
    session.history.push({ role: "user", content: rawText });
    session.history.push({ role: "assistant", content: "Question Bank से random MCQ practice शुरू की गई।" });
    session.history = session.history.slice(-12);
    aiChatSessions.set(key, session);
    return;
  }

  // Handle "I don't know the chapter name" locally, using conversation context.
  // This avoids an unnecessary LLM router call and opens the chapter picker directly.
  if (isUnknownChapterRequest(rawText)) {
    const contextText = [...session.history.map(item => String(item.content || "")), rawText].join("\n");
    const classMatch = contextText.match(/\bclass\s*(\d{1,2})\b/i) || contextText.match(/कक्षा\s*(\d{1,2})/i);
    const subject = /science|विज्ञान/i.test(contextText) ? "Science" : "";
    if (classMatch && subject) {
      const cls = normalizeAiClass(classMatch[1]);
      const flow = { stage: "subject", cls, subject, createdAt: Date.now() };
      await showAiChapterSelection(chatId, null, flow);
      session.history.push({ role: "user", content: rawText });
      session.history.push({ role: "assistant", content: "Class " + cls + " Science के chapters दिखाए गए हैं। किसी chapter को चुनें।" });
      session.history = session.history.slice(-12);
      aiChatSessions.set(key, session);
      return;
    }
  }


  if (/^(tum\s+kon\s+ho|tum\s+kaun\s+ho|aap\s+kaun\s+ho|who\s+are\s+you|what\s+are\s+you|आप\s+कौन\s+हो|तुम\s+कौन\s+हो)\??$/i.test(String(rawText || "").trim())) {
    await reply(chatId,
      "मैं <b>Smart Classroom AI Study Assistant</b> हूँ। 😊\n" +
      "मैं पढ़ाई के सवालों के जवाब दे सकता हूँ और authorized admin के लिए Question Bank से saved questions, counts और chapters भी खोज सकता हूँ।\n" +
      "आप Hindi, Hinglish या English में पूछ सकते हैं।",
      secondKeyboard
    );
    return;
  }

  const questionLookup = aiIntents.parseQuestionLookupRequest(rawText, session.history);

  const route = questionLookup || await aiAssistant.classify({ text: rawText, history: session.history });
  let answer = "";

  if (route.intent === "general") {
    answer = aiFormat.toTelegramHtml(await aiAssistant.answerStudyQuestion({ text: rawText, history: session.history }));
  } else if (!isAuthorizedAdmin(senderId)) {
    answer = "🔒 Question Bank की जानकारी और बदलाव केवल authorized classroom admin के लिए उपलब्ध हैं। सामान्य पढ़ाई के सवाल पूछ सकते हैं।";
  } else if (route.intent === "database_stats") {
    const result = await assistantActionEngine.execute("question_bank.count", { senderId, scope: "all" });
    if (!result.ok) throw new Error(result.message);
    const lines = result.data.byClass.map(item =>
      "• " + escapeHtml(item.cls) + ": <b>" + item.count + "</b>"
    );
    answer = "📊 <b>Smart Classroom Question Bank</b>\nकुल प्रश्न: <b>" + result.data.total + "</b>\n" +
      (lines.length ? lines.join("\n") : "अभी कोई प्रश्न सेव नहीं है।");
  } else if (route.intent === "subject_stats") {
    if (!route.subject) {
      answer = "किस Subject के प्रश्नों की संख्या चाहिए? उदाहरण: <code>Science के कुल कितने questions हैं?</code>";
    } else {
      const result = await assistantActionEngine.execute("question_bank.count", { senderId, scope: "subject", subject: route.subject });
      if (!result.ok) throw new Error(result.message);
      const grouped = new Map();
      for (const item of result.data.byClass) {
        const count = result.data.count && item.count ? item.count : 0;
        grouped.set(item.cls, count);
      }
      const subjectRows = result.data.count;
      answer = "📊 <b>" + escapeHtml(route.subject) + " Question Count</b>\nकुल प्रश्न: <b>" + subjectRows + "</b>\n" +
        ([...grouped.entries()].filter(([,count]) => count > 0).sort((a,b) => a[0].localeCompare(b[0])).map(([cls,count]) =>
          "• " + escapeHtml(cls) + ": <b>" + count + "</b>").join("\n") || "इस Subject में प्रश्न नहीं मिले।");
    }
  } else if (route.intent === "chapter_stats") {
    if (!route.cls || !route.subject) {
      answer = "कृपया Class और Subject भी बताएं। उदाहरण: <code>Class 10 Science में कितने प्रश्न हैं?</code>";
    } else {
      const result = await assistantActionEngine.execute("question_bank.count", {
        senderId, scope: "chapter", cls: route.cls, subject: route.subject, chapter: route.chapter || ""
      });
      if (!result.ok) throw new Error(result.message);
      if (route.chapter) {
        answer = "📚 <b>" + escapeHtml(route.cls + " / " + route.subject + " / " + route.chapter) +
          "</b>\nकुल प्रश्न: <b>" + result.data.count + "</b>";
      } else {
        answer = "📚 <b>" + escapeHtml(route.cls + " / " + route.subject) + "</b>\nकुल प्रश्न: <b>" + result.data.count + "</b>\n" +
          (result.data.byChapter.map(item => "• " + escapeHtml(item.chapter) + ": <b>" + item.count + "</b>").join("\n") || "इस selection में प्रश्न नहीं मिले।");
      }
    }
  } else if (route.intent === "list_chapters") {
    if (!route.cls || !route.subject) {
      answer = "कृपया Class और Subject बताएं। उदाहरण: <code>Class 10 Science के chapters बताओ</code>";
    } else {
      const chapters = await getAiSyllabusChapters(route.cls, route.subject);
      answer = chapters.length
        ? "📖 <b>" + escapeHtml(route.cls + " / " + route.subject) + " Chapters</b>\n" +
          chapters.map((item,i) => (i+1) + ". " + escapeHtml(item.chapter)).join("\n")
        : "इस Class और Subject के लिए syllabus chapter नहीं मिला।";
    }
  } else if (route.intent === "get_question") {
    if (!route.cls || !route.subject) {
      answer = "कृपया Class और Subject बताएं। उदाहरण: <code>Class 6 Science का पहला question दिखाओ</code>";
    } else {
      const bank = await db.getQuestions();
      const rows = bank.filter(q =>
        normalizeAiClass(q.cls).toLowerCase() === normalizeAiClass(route.cls).toLowerCase() &&
        String(q.subject || "").trim().toLowerCase() === route.subject.toLowerCase()
      );
      const question = rows[route.questionNumber - 1];
      if (!question) {
        answer = "इस selection में Question #" + route.questionNumber + " उपलब्ध नहीं है। " +
          escapeHtml(route.cls + " / " + route.subject) + " में कुल <b>" + rows.length + "</b> प्रश्न हैं।";
      } else {
        const questionText = [question.hi, question.en]
          .map(value => String(value || "").trim())
          .filter((value, index, all) => value && all.indexOf(value) === index)
          .join("\n\n");
        const options = (Array.isArray(question.opts) ? question.opts : []).map((option, index) =>
          "<b>" + String.fromCharCode(65 + index) + ".</b> " + escapeHtml(option)
        ).join("\n");
        const answerIndex = Number(question.answer);
        const correctAnswer = Number.isInteger(answerIndex) && answerIndex >= 0 && answerIndex < (question.opts || []).length
          ? question.opts[answerIndex] : "";
        answer = "📘 <b>" + escapeHtml(route.cls + " / " + route.subject) +
          " — Question #" + route.questionNumber + "</b>\n" +
          (question.chapter ? "📖 " + escapeHtml(question.chapter) + "\n\n" : "\n") +
          escapeHtml(questionText || "प्रश्न का text उपलब्ध नहीं है।") +
          (options ? "\n\n" + options : "") +
          (correctAnswer ? "\n\n✅ सही उत्तर: <b>" + escapeHtml(correctAnswer) + "</b>" : "");
      }
    }
  } else if (route.intent === "search_questions") {
    const term = route.search || rawText.replace(/\b(find|search|show|question|questions|from|in|का|की|के|प्रश्न|सवाल|ढूंढो|दिखाओ)\b/gi, " ").trim();
    if (term.length < 2) {
      answer = "किस topic, chapter या शब्द से प्रश्न खोजने हैं? उदाहरण: <code>Electricity के questions खोजो</code>";
    } else {
      const result = await assistantActionEngine.execute("question_bank.search", { senderId, term, limit: 8 });
      if (!result.ok) throw new Error(result.message);
      const found = result.data.questions;
      answer = found.length
        ? "🔎 <b>मिले हुए प्रश्न: " + result.data.totalMatches + (result.data.totalMatches > found.length ? " (पहले " + found.length + ")" : "") + "</b>\n\n" +
          found.map((q,i) => (i+1) + ". <b>" + escapeHtml(q.cls + " / " + q.subject + " / " + q.chapter) +
            "</b>\n" + escapeHtml(q.hi || q.en)).join("\n\n")
        : "इस शब्द से कोई प्रश्न नहीं मिला: " + escapeHtml(term);
    }
  } else if (route.intent === "generate_questions") {
    if (!route.cls || !route.subject || !route.chapter) {
      answer = "MCQ generate करने के लिए Class, Subject और Chapter बताएं। उदाहरण: <code>Class 10 Science Electricity के 25 MCQ बनाओ</code>";
    } else {
      const canonicalChapter = await resolveCanonicalAiChapter(route.cls, route.subject, route.chapter);
      const bank = await db.getQuestions();
      const existingCount = bank.filter(q =>
        normalizeAiClass(q.cls).toLowerCase() === normalizeAiClass(route.cls).toLowerCase() &&
        String(q.subject || "").trim().toLowerCase() === route.subject.toLowerCase() &&
        normalizeAiChapter(q.chapter) === normalizeAiChapter(canonicalChapter)
      ).length;
      await telegram("sendMessage", {
        chat_id: chatId,
        text: "⏳ " + route.count + " MCQ तैयार किए जा रहे हैं…" +
          (existingCount ? "\nइस chapter में " + existingCount + " पुराने questions हैं; वे सुरक्षित रहेंगे और duplicate नए questions skip होंगे।" : "")
      });
      const generatedResult = await assistantActionEngine.execute("question_bank.generate", {
        senderId, request: {
          cls: route.cls, subject: route.subject, chapter: canonicalChapter,
          count: route.count, difficulty: route.difficulty, language: route.language
        }
      });
      if (!generatedResult.ok) throw new Error(generatedResult.message);
      const generated = generatedResult.data.questions;
      await createAiPreview(chatId, generated, route.cls, route.subject, canonicalChapter, true);
      answer = "✅ " + generated.length + " MCQ का preview भेज दिया है। Save करने के लिए preview में <b>Confirm & Save</b> दबाएं।";
    }
  }

  session.history.push({ role: "user", content: rawText });
  session.history.push({ role: "assistant", content: answer.replace(/<[^>]*>/g, "").slice(0, 1800) });
  session.history = session.history.slice(-12);
  aiChatSessions.set(key, session);
  if (answer) await sendAiChatAnswer(chatId, answer);
}

const activeQuizRuns = new Map();
const assistantActionEngine = createActionEngine({ authorize: isAuthorizedAdmin });

assistantActionEngine.register("question_bank.save_generated", {
  requiresAdmin: true,
  handler: async ({ pendingAi, io }) => {
    const existing = await db.getQuestions();
    if (!pendingAi.allowExistingChapter && hasExistingChapterQuestions(existing, pendingAi.cls, pendingAi.subject, pendingAi.chapter)) {
      return { skipped: true, message: "Confirm करने से पहले इस chapter में questions मौजूद हो गए। Duplicate से बचने के लिए पूरा chapter skip किया गया; पुराने questions सुरक्षित हैं।" };
    }
    const seen = new Set(existing.map(questionFingerprint));
    const canonicalValue = (value, candidates) => {
      const raw = String(value || "").trim();
      return candidates.find(item => String(item || "").trim().toLowerCase() === raw.toLowerCase()) || raw;
    };
    const rawClass = String(pendingAi.cls || pendingAi.questions[0]?.cls || "").trim();
    const classValue = existing.map(q => String(q.cls || "").trim())
      .find(value => normalizeAiClass(value).toLowerCase() === normalizeAiClass(rawClass).toLowerCase()) || normalizeAiClass(rawClass);
    const rawSubject = String(pendingAi.subject || pendingAi.questions[0]?.subject || "").trim();
    const subjectValue = canonicalValue(rawSubject, existing.filter(q => String(q.cls) === classValue).map(q => q.subject));
    const rawChapter = String(pendingAi.chapter || pendingAi.questions[0]?.chapter || "").trim();
    const chapterValue = await resolveCanonicalAiChapter(classValue, subjectValue, rawChapter);
    if (/^(?:chapter|ch|अध्याय)?\\s*\\d{1,2}(?:st|nd|rd|th)?$/i.test(rawChapter) && chapterValue === rawChapter) {
      throw new Error("केवल Chapter number save नहीं किया जा सकता। पहले syllabus से सही chapter name resolve करें।");
    }
    const normalized = pendingAi.questions.map((q, i) => ({
      ...q, id: String(q.id || ("tg_ai_" + Date.now() + "_" + i + "_" + Math.floor(Math.random() * 1000000))),
      cls: classValue, subject: subjectValue, chapter: chapterValue,
      hi: String(q.hi || "").trim(), en: String(q.en || "").trim(),
      opts: Array.isArray(q.opts) ? q.opts.map(value => String(value || "").trim()) : [],
      answer: Number(q.answer), explain: String(q.explain || "")
    }));
    const additions = normalized.filter(q => {
      if (!q.cls || !q.subject || !q.chapter || (!q.hi && !q.en) || q.opts.length !== 4 ||
          q.opts.some(value => !value) || !Number.isInteger(q.answer) || q.answer < 0 || q.answer > 3) {
        throw new Error("Generated question का Class/Subject/Chapter या MCQ data अधूरा है।");
      }
      const fingerprint = questionFingerprint(q);
      if (seen.has(fingerprint)) return false;
      seen.add(fingerprint);
      return true;
    });
    if (!additions.length) return { skipped: true, message: "सभी generated questions पहले से मौजूद हैं। कोई बदलाव नहीं हुआ।" };
    const appended = await db.appendQuestions(additions);
    if (appended.length !== additions.length) throw new Error("केवल " + appended.length + "/" + additions.length + " questions Supabase में save हुए।");
    const saved = await db.getQuestions();
    const ids = new Set(saved.map(q => String(q.id)));
    const verified = additions.filter(q => ids.has(String(q.id))).length;
    if (verified !== additions.length) throw new Error("केवल " + verified + "/" + additions.length + " questions Supabase में verify हुए।");
    const state = await getState(DEFAULT_ROOM, saved);
    state.questions = saved;
    await publish(io, DEFAULT_ROOM, state);
    return { saved: verified, duplicates: pendingAi.questions.length - additions.length, total: saved.length };
  },
  verify: result => Boolean(result && (result.skipped || (result.saved > 0 && result.saved <= result.total)))
});
assistantActionEngine.register("question_bank.count", {
  requiresAdmin: true,
  handler: async ({ scope = "all", cls = "", subject = "", chapter = "" }) => {
    const bank = await db.getQuestions();
    const rows = bank.filter(q =>
      (!cls || normalizeAiClass(q.cls).toLowerCase() === normalizeAiClass(cls).toLowerCase()) &&
      (!subject || String(q.subject || "").trim().toLowerCase() === String(subject).trim().toLowerCase()) &&
      (!chapter || normalizeAiChapter(q.chapter) === normalizeAiChapter(chapter))
    );
    const classes = [...new Set(rows.map(q => String(q.cls || "").trim()).filter(Boolean))].sort();
    const byClass = classes.map(name => ({
      cls: name,
      count: rows.filter(q => String(q.cls || "").trim().toLowerCase() === name.toLowerCase()).length
    }));
    const byChapter = [...new Set(rows.map(q => String(q.chapter || "Unknown")))].sort().map(name => ({
      chapter: name,
      count: rows.filter(q => String(q.chapter || "Unknown") === name).length
    }));
    return { total: bank.length, count: rows.length, byClass, byChapter, scope };
  },
  verify: result => Number.isInteger(result?.total) && Number.isInteger(result?.count)
});
assistantActionEngine.register("question_bank.search", {
  requiresAdmin: true,
  handler: async ({ term, limit = 8 }) => {
    const needle = String(term || "").trim().toLocaleLowerCase();
    if (needle.length < 2) throw new Error("खोजने के लिए कम-से-कम 2 अक्षर/शब्द दें।");
    const bank = await db.getQuestions();
    const found = bank.filter(q => [q.cls, q.subject, q.chapter, q.hi, q.en].some(value =>
      String(value || "").toLocaleLowerCase().includes(needle)
    )).slice(0, Math.max(1, Math.min(20, Number(limit) || 8)));
    return { term, totalMatches: bank.filter(q => [q.cls, q.subject, q.chapter, q.hi, q.en].some(value =>
      String(value || "").toLocaleLowerCase().includes(needle)
    )).length, questions: found };
  },
  verify: result => Array.isArray(result?.questions) && Number.isInteger(result?.totalMatches)
});
assistantActionEngine.register("question_bank.generate", {
  requiresAdmin: true,
  handler: async ({ request }) => {
    if (!request?.cls || !request?.subject || !request?.chapter) {
      throw new Error("MCQ generate करने के लिए Class, Subject और Chapter जरूरी हैं।");
    }
    const questions = await gemini.generateQuestions(request);
    if (!Array.isArray(questions) || !questions.length) throw new Error("AI ने कोई valid question generate नहीं किया।");
    return { questions, cls: request.cls, subject: request.subject, chapter: request.chapter };
  },
  verify: result => Array.isArray(result?.questions) && result.questions.length > 0
});
assistantActionEngine.register("practice.ask_random", {
  handler: async ({ chatId, senderId, filters = {} }) => ({
    delivered: await sendRandomPracticeQuestion(chatId, senderId, filters)
  }),
  verify: result => result.delivered === true
});
assistantActionEngine.register("practice.next", {
  handler: async ({ chatId, senderId }) => {
    const practice = practiceSessions.get(practiceSessionKey(chatId, senderId));
    if (!practice) throw new Error("अभी कोई Practice Session चालू नहीं है। पहले कोई random question पूछें।");
    return { delivered: await sendRandomPracticeQuestion(chatId, senderId, practice.filters) };
  },
  verify: result => result.delivered === true
});
assistantActionEngine.register("practice.change_class", {
  handler: async ({ chatId, senderId, cls }) => {
    const practice = practiceSessions.get(practiceSessionKey(chatId, senderId));
    if (!practice) throw new Error("अभी कोई Practice Session चालू नहीं है।");
    const filters = { ...practice.filters, cls, chapter: "" };
    return { cls, delivered: await sendRandomPracticeQuestion(chatId, senderId, filters) };
  },
  verify: result => result.delivered === true
});
assistantActionEngine.register("practice.change_chapter", {
  handler: async ({ chatId, senderId }) => {
    const key = practiceSessionKey(chatId, senderId);
    const current = practiceSessions.get(key);
    if (!current) throw new Error("अभी कोई MCQ Practice चालू नहीं है। पहले कहें: कोई random question पूछो।");
    const bank = await db.getQuestions();
    const valid = bank.filter(q =>
      Array.isArray(q.opts) && q.opts.length === 4 &&
      q.opts.every(option => String(option ?? "").trim()) &&
      Number.isInteger(Number(q.answer)) && Number(q.answer) >= 0 && Number(q.answer) <= 3 &&
      (String(q.hi || "").trim() || String(q.en || "").trim()) &&
      (!current.filters.cls || normalizeAiClass(q.cls).toLowerCase() === normalizeAiClass(current.filters.cls).toLowerCase()) &&
      (!current.filters.subject || String(q.subject || "").trim().toLowerCase() === current.filters.subject.toLowerCase())
    );
    const currentChapters = new Set(bank.filter(q =>
      (!current.filters.cls || normalizeAiClass(q.cls).toLowerCase() === normalizeAiClass(current.filters.cls).toLowerCase()) &&
      (!current.filters.subject || String(q.subject || "").trim().toLowerCase() === current.filters.subject.toLowerCase())
    ).filter(q => normalizeAiChapter(q.chapter) === normalizeAiChapter(current.filters.chapter))
      .map(q => String(q.chapter || "")));
    const chapters = [...new Set(valid.map(q => String(q.chapter || "").trim()).filter(Boolean))]
      .filter(chapter => !currentChapters.has(chapter));
    if (!chapters.length) throw new Error("इस Class/Subject में अभी दूसरे chapter का valid MCQ उपलब्ध नहीं है।");
    const chapter = chapters[Math.floor(Math.random() * chapters.length)];
    const filters = { ...current.filters, chapter };
    return { chapter, delivered: await sendRandomPracticeQuestion(chatId, senderId, filters) };
  },
  verify: result => result.delivered === true && Boolean(result.chapter)
});
assistantActionEngine.register("telegram_group_quiz.stop", {
  requiresAdmin: true,
  handler: async ({ targetChatId }) => {
    const activeRun = activeQuizRuns.get(String(targetChatId));
    const activeQuiz = await db.getActiveTelegramQuiz(targetChatId);
    if (!activeRun && !activeQuiz) return { alreadyStopped: true };
    if (activeRun) {
      await finishQuizRun(targetChatId, DEFAULT_ROOM, activeRun, true);
    } else {
      await db.stopTelegramQuiz(activeQuiz.room || (DEFAULT_ROOM + "_" + targetChatId));
      await db.stopTelegramQuizSession(targetChatId).catch(error => console.error("AI quiz session cleanup:", error.message));
      await telegram("sendMessage", { chat_id: targetChatId, text: "⏹ <b>AI Assistant ने Group Quiz रोक दिया!</b>", parse_mode: "HTML" });
    }
    const remaining = await db.getActiveTelegramQuiz(targetChatId);
    if (remaining) throw new Error("Quiz stop request के बाद भी active session मौजूद है।");
    return { stopped: true };
  },
  verify: result => result.alreadyStopped === true || result.stopped === true
});
const QUIZ_QUESTION_SECONDS = 30;

async function persistQuizSession(chatId, run, phase = "asking") {
  const metadata = {
    phase,
    language: run.language || "both",
    quizTimePerQuestion: run.quizTimePerQuestion || QUIZ_QUESTION_SECONDS,
    quizIds: Array.isArray(run.quizIds) ? run.quizIds : [],
    durationDeadline: run.durationDeadline || null
  };
  await db.saveTelegramQuizSession({
    chat_id: String(chatId),
    room: run.room,
    questions: run.questions,
    current_index: run.index,
    active: true,
    // Keep recovery metadata in the existing text column: no DB migration required.
    status: JSON.stringify(metadata)
  });
}

async function showQuizLanguagePrompt(chatId, prefix = "Quiz की भाषा चुनें") {
  return telegram("sendMessage", {
    chat_id: chatId,
    text: "🌐 <b>" + escapeHtml(prefix) + "</b>\nकिस भाषा में प्रश्न और विकल्प दिखाने हैं?",
    parse_mode: "HTML",
    reply_markup: { inline_keyboard: [
      [{ text: "🇮🇳 हिन्दी", callback_data: "quiz_lang:hi" }, { text: "🇬🇧 English", callback_data: "quiz_lang:en" }],
      [{ text: "🌐 हिन्दी + English", callback_data: "quiz_lang:both" }]
    ] }
  });
}

async function showQuizStopKeyboard(chatId) {
  await telegram("sendMessage", {
    chat_id: chatId,
    text: "📝 Quiz controls",
    reply_markup: {
      keyboard: [[{ text: "🛑 Quiz Stop" }]],
      resize_keyboard: true,
      is_persistent: true,
      input_field_placeholder: "Quiz चल रहा है…"
    }
  });
}

function getQuizOptions(options, language = "both") {
  return (Array.isArray(options) ? options : []).map(option => {
    const value = String(option ?? "").trim();
    if (language === "both") return value;
    // AI bilingual options are stored as: Hindi text (English text).
    const match = value.match(/^([\s\S]*?)\s+\(([^()]*)\)\s*$/);
    if (!match || !/[\u0900-\u097F]/.test(match[1]) || !/[A-Za-z]/.test(match[2])) return value;
    return language === "en" ? match[2].trim() : match[1].trim();
  });
}

async function sendQuizQuestion(chatId, room, run) {
  if (run.stopped || activeQuizRuns.get(String(chatId)) !== run) return;
  const q = run.questions[run.index];
  await persistQuizSession(chatId, run);
  const quizId = "qz_" + Date.now() + "_" + Math.floor(Math.random() * 1000000);
  const language = run.language || "both";
  const displayOptions = getQuizOptions(q.opts, language);
  const questionText = language === "en"
    ? (q.en || q.hi || "")
    : language === "hi"
      ? (q.hi || q.en || "")
      : [q.hi, q.en].filter(Boolean).join("\n\n");
  const quiz = await db.startTelegramQuiz({
    id: quizId, room, chat_id: String(chatId), message_id: null,
    question_id: String(q.id), question_text: questionText,
    class_name: String(q.cls || ""), subject: String(q.subject || ""), chapter: String(q.chapter || ""),
    options: displayOptions, correct_answer: Number(q.answer), active: true
  });
  run.quizIds.push(quiz.id);
  await persistQuizSession(chatId, run);
  const answerButtons = displayOptions.map((option, index) => ({
    text: String.fromCharCode(65 + index),
    callback_data: "qz:" + quiz.id + ":" + index
  }));
  const keyboard = [];
  for (let i = 0; i < answerButtons.length; i += 2) {
    keyboard.push(answerButtons.slice(i, i + 2));
  }
  const optionsText = displayOptions.map((option, index) =>
    "<b>" + String.fromCharCode(65 + index) + ".</b> " + escapeHtml(option)
  ).join("\n\n");
  run.deadline = Date.now() + (run.quizTimePerQuestion || QUIZ_QUESTION_SECONDS) * 1000;
  run.messageText = "📝 <b>SMART CLASSROOM LIVE QUIZ</b>\n\n" +
    "🎓 " + escapeHtml(q.cls) + " • " + escapeHtml(q.subject) + "\n" +
    "📖 " + escapeHtml(q.chapter) + "\n" +
    "🔢 प्रश्न " + (run.index + 1) + "/" + run.questions.length + "\n" +
    "\n\n" +
    "<b>" + escapeHtml(questionText) + "</b>" +
    "\n\n" + optionsText;
  const sentMessage = await telegram("sendMessage", {
    chat_id: chatId, text: run.messageText, parse_mode: "HTML",
    reply_markup: { inline_keyboard: keyboard }
  });
  run.messageId = sentMessage.message_id;
  run.countdownTimer = setInterval(async () => {
    if (run.stopped || activeQuizRuns.get(String(chatId)) !== run) return;
    const remaining = Math.max(0, Math.ceil((run.deadline - Date.now()) / 1000));
    let responseCountText = "📊 जवाबों की संख्या उपलब्ध नहीं है";
    try {
      const responses = await db.getTelegramQuizResponses(quiz.id);
      responseCountText = "📊 जवाब मिले: " + responses.length;
    } catch (error) {
      console.error("Quiz live response count:", error.message);
    }
    const text = run.messageText + "\n\n⏳ शेष समय: " + remaining + " सेकंड" +
      "\n" + responseCountText;
    await telegram("editMessageText", {
      chat_id: chatId, message_id: sentMessage.message_id,
      text, parse_mode: "HTML", reply_markup: { inline_keyboard: keyboard }
    }).catch(() => {});
  }, 5000);
  run.timer = setTimeout(async () => {
    if (run.stopped || activeQuizRuns.get(String(chatId)) !== run) return;
    try {
      if (run.countdownTimer) clearInterval(run.countdownTimer);
      if (run.revealTimer) clearTimeout(run.revealTimer);
      // Close this question before reading results so late callbacks are rejected.
      await db.closeTelegramQuiz(quiz.id);
      let responses = null;
      try {
        responses = await db.getTelegramQuizResponses(quiz.id);
      } catch (error) {
        console.error("Quiz reveal response stats:", error.message);
      }
      const correctIndex = Number(q.answer);
      const correctOption = displayOptions?.[correctIndex] || "";
      const correctLetter = ["A", "B", "C", "D"][correctIndex] || "—";
      const correctCount = responses ? responses.filter(item => item.is_correct).length : 0;
      const revealText = run.messageText +
        "\n\n⏰ <b>समय समाप्त! अब सही उत्तर देखें</b>" +
        "\n✅ <b>सही उत्तर: " + correctLetter + ". " + escapeHtml(correctOption) + "</b>" +
        (q.explain ? "\n💡 " + escapeHtml(q.explain) : "") +
        (responses
          ? "\n\n📊 जवाब: " + responses.length +
            " | सही: " + correctCount +
            " | गलत: " + (responses.length - correctCount)
          : "\n\n📊 जवाबों का आँकड़ा अभी उपलब्ध नहीं है।") +
        "\n➡️ अगला सवाल 5 सेकंड में…";
      await telegram("editMessageText", {
        chat_id: chatId, message_id: sentMessage.message_id,
        text: revealText, parse_mode: "HTML",
        reply_markup: { inline_keyboard: [] }
      });
      run.revealTimer = setTimeout(async () => {
        if (run.stopped || activeQuizRuns.get(String(chatId)) !== run) return;
        run.index += 1;
        if (run.index >= run.questions.length) await finishQuizRun(chatId, room, run, false);
        else await sendQuizQuestion(chatId, room, run);
      }, 5000);
    } catch (error) {
      console.error("Quiz answer reveal:", error.message);
    }
  }, (run.quizTimePerQuestion || QUIZ_QUESTION_SECONDS) * 1000);
}

async function finishQuizRun(chatId, room, run, stopped = false) {
  run.stopped = true;
  if (run.timer) clearTimeout(run.timer);
  if (run.countdownTimer) clearInterval(run.countdownTimer);
  if (run.revealTimer) clearTimeout(run.revealTimer);
  if (run.durationTimer) clearTimeout(run.durationTimer);
  if (run.messageId) {
    await telegram("editMessageReplyMarkup", {
      chat_id: chatId, message_id: run.messageId,
      reply_markup: { inline_keyboard: [] }
    }).catch(() => {});
  }
  // Telegram group quizzes run in a dedicated room (DEFAULT_ROOM_chatId).
  // Always stop that run's room, not the TV classroom room passed by the caller.
  await db.stopTelegramQuiz(run.room || room);
  await db.stopTelegramQuizSession(chatId).catch(error => console.error("Quiz session cleanup:", error.message));
  activeQuizRuns.delete(String(chatId));
  const totals = new Map();
  let totalAnswers = 0, correctAnswers = 0, resultDataIncomplete = false;
  for (const quizId of run.quizIds) {
    let responses;
    try {
      responses = await db.getTelegramQuizResponses(quizId);
    } catch (error) {
      resultDataIncomplete = true;
      console.error("Quiz final result read:", quizId, error.message);
      continue;
    }
    for (const response of responses) {
      totalAnswers += 1;
      if (response.is_correct) correctAnswers += 1;
      const score = totals.get(response.user_id) || { name: response.display_name || "Student", correct: 0, answered: 0 };
      score.answered += 1;
      if (response.is_correct) score.correct += 1;
      totals.set(response.user_id, score);
    }
  }
  const leaderboard = [...totals.values()]
    .sort((a,b) => b.correct-a.correct || b.answered-a.answered)
    .slice(0,10);
  const rankingText = leaderboard.length
    ? "\n\n🏆 <b>Top Students</b>\n" + leaderboard.map((x,i) =>
        (i+1) + ". " + escapeHtml(x.name) + " — <b>" + x.correct + "/" + x.answered + "</b> (" + Math.round((x.correct / Math.max(1, x.answered)) * 100) + "%)"
      ).join("\n")
    : "\n\nअभी किसी विद्यार्थी ने उत्तर नहीं दिया।";
  await telegram("sendMessage", {
    chat_id: chatId,
    text: (stopped ? "⏹ <b>Quiz रोक दिया गया!</b>" : "🎉 <b>Quiz पूरा हुआ!</b>") +
      "\n📚 कुल प्रश्न: <b>" + run.questions.length + "</b>" +
      "\n👥 कुल उत्तर: <b>" + totalAnswers + "</b>" +
      "\n✅ सही उत्तर: <b>" + correctAnswers + "</b>" +
      "\n❌ गलत उत्तर: <b>" + (totalAnswers-correctAnswers) + "</b>" +
      (resultDataIncomplete ? "\n⚠️ कुछ जवाब Database से नहीं पढ़े जा सके; यह Result अधूरा हो सकता है।" : "") + rankingText,
    parse_mode: "HTML",
    reply_markup: mainKeyboard
  });
}
function csvCell(value) {
  const text = String(value ?? "");
  return /[",\r\n]/.test(text) ? '"' + text.replace(/"/g, '""') + '"' : text;
}

function questionsToCsv(questions) {
  const headers = ["cls","subject","chapter","hi","en","A","B","C","D","answer","explain"];
  const lines = [headers.join(",")];
  for (const q of questions) {
    const opts = Array.isArray(q.opts) ? q.opts : [];
    lines.push([
      q.cls, q.subject, q.chapter, q.hi, q.en,
      opts[0], opts[1], opts[2], opts[3],
      ["A","B","C","D"][Number(q.answer)] || "A", q.explain
    ].map(csvCell).join(","));
  }
  return "\uFEFF" + lines.join("\r\n") + "\r\n";
}

async function sendDocument(chatId, filename, content, contentType) {
  const form = new FormData();
  form.append("chat_id", String(chatId));
  form.append("document", new Blob([content], { type: contentType }), filename);
  const response = await fetch(`https://api.telegram.org/bot${BOT_TOKEN}/sendDocument`, { method: "POST", body: form });
  const result = await response.json();
  if (!result.ok) throw new Error(result.description || "Telegram पर backup भेजने में समस्या हुई।");
}

async function downloadPerformanceReport(chatId, filter = {}) {
  const [manualScores, quizzes, responses, questions] = await Promise.all([
    db.getClassroomStudentScores(), db.getTelegramQuizHistory(),
    db.getAllTelegramQuizResponses(), db.getQuestions()
  ]);
  const questionById = new Map(questions.map(q => [String(q.id), q]));
  const quizById = new Map(quizzes.map(q => [String(q.id), q]));
  const records = manualScores.map(row => ({
    student: row.student_name, studentKey: "manual:" + row.student_name, cls: row.class_name, subject: row.subject, chapter: row.chapter,
    correct: row.is_correct === true, source: "Teacher controller"
  }));
  for (const response of responses) {
    const quiz = quizById.get(String(response.quiz_id));
    if (!quiz) continue;
    const q = questionById.get(String(quiz.question_id));
    records.push({
      student: response.display_name || "Telegram Student", studentKey: "telegram:" + response.user_id, cls: quiz.class_name || q?.cls || "Unknown",
      subject: quiz.subject || q?.subject || "Unknown", chapter: quiz.chapter || q?.chapter || "Unknown",
      correct: response.is_correct === true, source: "Telegram Group Quiz"
    });
  }
  if (!records.length) { await reply(chatId, "अभी कोई performance record उपलब्ध नहीं है।"); return; }
  const grouped = new Map();
  for (const row of records) {
    const key = [row.studentKey,row.student,row.cls,row.subject,row.chapter].join("\u001f");
    const item = grouped.get(key) || { ...row, correctCount: 0, total: 0 };
    item.total++; if (row.correct) item.correctCount++;
    grouped.set(key,item);
  }
  const summary = [...grouped.values()].map(x => ({
    ...x, accuracy: Math.round(x.correctCount / Math.max(1,x.total) * 100)
  })).sort((a,b) => a.cls.localeCompare(b.cls) || a.subject.localeCompare(b.subject) || a.chapter.localeCompare(b.chapter) || a.student.localeCompare(b.student));
  const reportSummary = summary.filter(x => (!filter.cls || x.cls.toLowerCase() === filter.cls.toLowerCase()) && (!filter.subject || x.subject.toLowerCase() === filter.subject.toLowerCase()) && (!filter.chapter || x.chapter.toLowerCase() === filter.chapter.toLowerCase()) && (!filter.student || x.student.toLowerCase().includes(filter.student.toLowerCase())));
  if (!reportSummary.length) { await reply(chatId, "इस filter के लिए कोई report नहीं मिली। Class | Subject | Chapter | Student format जाँचें।"); return; }
  const headers = ["Student","Class","Subject","Chapter","Correct","Total","Accuracy","Certificate Eligible","Source"];
  const csv = "\uFEFF" + [headers,...reportSummary.map(x => [
    x.student,x.cls,x.subject,x.chapter,x.correctCount,x.total,x.accuracy+"%",x.accuracy>=40?"Yes":"No",x.source
  ])].map(row => row.map(csvCell).join(",")).join("\r\n");
  const stamp = new Date().toISOString().slice(0,10);
  await sendDocument(chatId,"smart-classroom-chapter-performance-"+stamp+".csv",csv,"text/csv;charset=utf-8");
  const eligible = reportSummary.filter(x => x.accuracy >= 40).slice(0,20);
  for (const item of eligible) {
    const safeName = String(item.student).replace(/[^a-z0-9_-]+/gi,"_").slice(0,35) || "student";
    const html = "<!doctype html><html><head><meta charset=\"utf-8\"><title>Achievement Certificate</title><style>body{font-family:Georgia,serif;background:#f5f5f5;padding:28px}.cert{background:white;border:10px double #243b53;padding:42px;text-align:center;max-width:850px;margin:auto}.name{font-size:38px;color:#17324d;margin:24px}.score{font-size:25px;margin:20px}.sign{font-family:cursive;font-size:30px;margin-top:38px}.small{color:#53657b}</style></head><body><div class=\"cert\"><p class=\"small\">SMART CLASSROOM</p><h1>Certificate of Achievement</h1><p>This certificate is proudly presented to</p><div class=\"name\">"+escapeHtml(item.student)+"</div><p>For achievement in a chapter-wise assessment</p><p><b>"+escapeHtml(item.cls)+" · "+escapeHtml(item.subject)+"</b></p><p><b>"+escapeHtml(item.chapter)+"</b></p><div class=\"score\">"+item.correctCount+" / "+item.total+" · "+item.accuracy+"% Accuracy</div><p>Minimum eligibility: 40%</p><p>Date: "+new Date().toLocaleDateString("en-IN")+"</p><div class=\"sign\">Rudra Pratap Kumar</div><p class=\"small\">Teacher / Smart Classroom</p></div></body></html>";
    await sendDocument(chatId,"certificate-"+safeName+"-"+stamp+".html",html,"text/html;charset=utf-8");
  }
  await reply(chatId,"📊 Chapter-wise report भेज दिया गया।\nकुल Student/Chapter reports: "+summary.length+"\n40% या अधिक accuracy वाले certificates: "+eligible.length+(eligible.length===20?" (पहले 20 भेजे गए)":"")+"\n\nHTML certificate को browser में खोलकर Print → Save as PDF कर सकते हैं।");
}

async function backupCommand(chatId) {
  const questions = await db.getQuestions();
  const backup = {
    app: "Smart Classroom",
    formatVersion: 1,
    exportedAt: new Date().toISOString(),
    totalQuestions: questions.length,
    questions
  };
  const stamp = new Date().toISOString().slice(0,10);
  await sendDocument(chatId, `smart-classroom-backup-${stamp}.json`, JSON.stringify(backup, null, 2), "application/json");
  await sendDocument(chatId, `smart-classroom-questions-${stamp}.csv`, questionsToCsv(questions), "text/csv;charset=utf-8");
  await reply(chatId, `✅ Backup तैयार है। कुल ${questions.length} questions का JSON और CSV दोनों backup भेज दिया गया है।`);
}

function parseRestoreBackup(raw) {
  let data;
  try { data = JSON.parse(raw.replace(/^\uFEFF/, "")); }
  catch { throw new Error("यह valid JSON backup नहीं है। /backup से बनाया गया JSON file भेजें।"); }
  const source = Array.isArray(data) ? data : data?.questions;
  if (!Array.isArray(source) || source.length > 10000) throw new Error("Backup format गलत है या 10,000 से अधिक questions हैं।");
  if (!source.length) throw new Error("Backup में कोई question नहीं है।");
  const questions = source.map((q, i) => {
    const opts = Array.isArray(q.opts) ? q.opts : Array.isArray(q.options) ? q.options : [];
    const answer = Number(q.answer);
    if (!q || !String(q.cls || "").trim() || !String(q.subject || "").trim() ||
        !String(q.chapter || "").trim() || (!String(q.hi || "").trim() && !String(q.en || "").trim()) ||
        opts.length !== 4 || !opts.every(v => String(v ?? "").trim()) ||
        !Number.isInteger(answer) || answer < 0 || answer > 3) {
      throw new Error(`Backup में question ${i + 1} का data invalid है। कोई data restore नहीं किया गया।`);
    }
    return {
      id: String(q.id || `restore_${Date.now()}_${i}_${Math.floor(Math.random()*100000)}`),
      cls: String(q.cls), subject: String(q.subject), chapter: String(q.chapter),
      hi: String(q.hi || ""), en: String(q.en || ""), opts: opts.map(String),
      answer, explain: String(q.explain || q.explanation || "")
    };
  });
  return questions;
}

async function previewRestoreDocument(message) {
  const doc = message.document;
  const filename = String(doc.file_name || "").toLowerCase();
  if (!filename.endsWith(".json")) throw new Error("Restore के लिए /backup से मिला .json file भेजें। CSV के लिए /csv workflow इस्तेमाल करें।");
  if (Number(doc.file_size || 0) > 10 * 1024 * 1024) throw new Error("JSON backup अधिकतम 10 MB की हो सकती है।");
  const info = await telegram("getFile", { file_id: doc.file_id });
  const response = await fetch("https://api.telegram.org/file/bot" + BOT_TOKEN + "/" + info.file_path);
  if (!response.ok) throw new Error("Backup download failed (" + response.status + ")");
  const bytes = Buffer.from(await response.arrayBuffer());
  if (bytes.length > 10 * 1024 * 1024) throw new Error("JSON backup अधिकतम 10 MB की हो सकती है।");
  const questions = parseRestoreBackup(bytes.toString("utf8"));
  const chatId = String(message.chat.id);
  pendingRestores.set(chatId, { questions, createdAt: Date.now() });
  await telegram("sendMessage", {
    chat_id: message.chat.id,
    text: "♻️ <b>Backup Restore Preview</b>\n\n" +
      "📄 File: " + escapeHtml(doc.file_name || "backup.json") + "\n" +
      "📚 Backup questions: <b>" + questions.length + "</b>\n" +
      "Restore करने पर backup के questions मौजूदा question bank में जोड़े जाएँगे। Existing questions delete/overwrite नहीं होंगे और duplicate questions skip होंगे।\n\n" +
      "क्या restore करना है?",
    parse_mode: "HTML",
    reply_markup: { inline_keyboard: [[
      { text: "✅ Confirm Restore", callback_data: "restore_confirm" },
      { text: "❌ Cancel", callback_data: "restore_cancel" }
    ]] }  });
}

async function commitRestore(chatId, incoming, io, room) {
  const existing = await db.getQuestions();
  const seen = new Set(existing.map(questionFingerprint));
  const existingIds = new Set(existing.map(q => String(q.id)));
  const additions = incoming.filter(q => {
    const key = questionFingerprint(q);
    if (seen.has(key)) return false;
    seen.add(key);
    if (existingIds.has(String(q.id))) q.id = `restore_${Date.now()}_${Math.floor(Math.random()*1000000)}`;
    existingIds.add(String(q.id));
    return true;
  });
  if (!additions.length) {
    await reply(chatId, "ℹ️ Backup के सभी questions पहले से मौजूद हैं। कोई बदलाव नहीं किया गया।");
    return;
  }
  const combined = [...existing, ...additions];
  await db.saveQuestions(combined);
  const state = await getState(room, combined);
  state.questions = combined;
  if (!Number.isInteger(state.index) || state.index < 0 || state.index >= combined.length) state.index = 0;
  await publish(io, room, state);
  await reply(chatId, `✅ Restore पूरा हुआ!\nBackup questions: ${incoming.length}\nनए questions restore: ${additions.length}\nDuplicate skip: ${incoming.length-additions.length}\nTotal question bank: ${combined.length}\nपुराने questions सुरक्षित हैं।`);
}


async function sendCsvTemplate(chatId) {
  const csv = "\uFEFFcls,subject,chapter,hi,en,A,B,C,D,answer,explain\r\n" +
    'Class 8,Science,Light,"प्रकाश क्या है?","What is light?",Energy,Wave,Particle,All of these,D,"प्रकाश ऊर्जा का एक रूप है।"\r\n';
  const form = new FormData();
  form.append("chat_id", String(chatId));
  form.append("document", new Blob([csv], { type: "text/csv;charset=utf-8" }), "smart-classroom-template.csv");
  const response = await fetch(`https://api.telegram.org/bot${BOT_TOKEN}/sendDocument`, { method: "POST", body: form });
  const result = await response.json();
  if (!result.ok) throw new Error(result.description || "CSV template भेजने में समस्या हुई।");
}

async function commitCsvImport(chatId, incoming, io, room) {
  const existing = await db.getQuestions();
  const seen = new Set(existing.map(questionFingerprint));
  const additions = incoming.filter(q => {
    const key = questionFingerprint(q);
    if (seen.has(key)) return false;
    seen.add(key);
    return true;
  });
  if (!additions.length) {
    await reply(chatId, "ℹ️ सभी " + incoming.length + " questions पहले से मौजूद हैं। कोई duplicate add नहीं किया गया।");
    return;
  }
  const combined = [...existing, ...additions];
  await db.saveQuestions(combined);
  const state = await getState(room, combined);
  state.questions = combined;
  state.room = room;
  if (!Number.isInteger(state.index) || state.index < 0 || state.index >= combined.length) state.index = 0;
  await publish(io, room, state);
  await reply(chatId,
    "✅ <b>CSV Import पूरा हुआ!</b>\n" +
    "📥 Preview में जाँचे गए: " + incoming.length + "\n" +
    "➕ नए questions add: " + additions.length + "\n" +
    "⏭️ Duplicate skip: " + (incoming.length - additions.length) + "\n" +
    "📚 Total question bank: " + combined.length + "\n\n" +
    "पुराने questions सुरक्षित रखे गए हैं।"
  );
}

function filterQuestionBank(questions, filter = {}) {
  const cls = filter.cls && filter.cls !== "all" ? String(filter.cls) : "";
  const subjects = Array.isArray(filter.subjects) ? filter.subjects : (filter.subject ? [filter.subject] : []);
  const chapters = Array.isArray(filter.chapters) ? filter.chapters : (filter.chapter ? [filter.chapter] : []);
  return (questions || []).filter(q =>
    (!cls || String(q.cls) === cls) &&
    (!subjects.length || subjects.includes(String(q.subject))) &&
    (!chapters.length || chapters.includes(String(q.chapter)))
  );
}

function optionKeyboard(prefix, values, backText = "⬅️ Back") {
  const buttons = values.map(value => ({ text: prefix + value }));
  const rows = [];
  for (let i = 0; i < buttons.length; i += 2) rows.push(buttons.slice(i, i + 2));
  rows.push([{ text: backText }, { text: "🏠 Home" }]);
  return { keyboard: rows, resize_keyboard: true, is_persistent: true, input_field_placeholder: "Choose an option…" };
}

async function showClassSelection(chatId, questions) {
  const classes = [...new Set(questions.map(q => String(q.cls || "").trim()).filter(Boolean))].sort((a,b)=>a.localeCompare(b,undefined,{numeric:true}));
  if (!classes.length) return reply(chatId, "Question Bank खाली है। पहले questions add करें।");
  selectionSessions.set(String(chatId), { stage: "class", filter: {} });
  await reply(chatId, "🎓 <b>Select Class</b>\nअपनी class चुनें:", optionKeyboard("🏫 ", classes));
}

async function showSubjectSelection(chatId, questions, filter) {
  const subjects = [...new Set(filterQuestionBank(questions, { cls: filter.cls }).map(q => String(q.subject || "").trim()).filter(Boolean))].sort();
  if (!subjects.length) return reply(chatId, "इस Class में कोई Subject नहीं मिला।", mainKeyboard);
  selectionSessions.set(String(chatId), { stage: "subject", filter });
  await reply(chatId, "📘 <b>Select Subject</b>\nClass: " + escapeHtml(filter.cls), optionKeyboard("📘 ", subjects));
}

async function showChapterSelection(chatId, questions, filter) {
  const chapters = [...new Set(filterQuestionBank(questions, { cls: filter.cls, subject: filter.subject }).map(q => String(q.chapter || "").trim()).filter(Boolean))].sort();
  if (!chapters.length) return reply(chatId, "इस Subject में कोई Chapter नहीं मिला।", mainKeyboard);
  selectionSessions.set(String(chatId), { stage: "chapter", filter });
  await reply(chatId, "📖 <b>Select Chapter</b>\n" + escapeHtml(filter.cls + " / " + filter.subject), optionKeyboard("📖 ", chapters));
}


function normalizeAiClass(value) {
  const match = String(value || "").trim().match(/(?:class\s*)?(\d{1,2})/i);
  return match ? "Class " + Number(match[1]) : String(value || "").trim();
}
function normalizeAiChapter(value) {
  return String(value || "").toLowerCase().normalize("NFKD")
    .replace(/[–—-]/g, " ").replace(/[^\p{L}\p{N}]+/gu, " ").trim().replace(/\s+/g, " ");
}

const NCERT_CLASS9_SCIENCE_2026_CHAPTERS = [
  "Exploration: Entering the World of Secondary Science",
  "Cell: The Building Block of Life",
  "Tissues in Action",
  "Describing Motion Around Us",
  "Exploring Mixtures and their Separation",
  "How Forces Affect Motion",
  "Work, Energy, and Simple Machines",
  "Journey Inside the Atom",
  "Atomic Foundations of Matter",
  "Sound Waves: Characteristics and Applications",
  "Reproduction: How Life Continues",
  "Patterns in Life: Diversity and Classification",
  "Earth as a System: Energy, Matter and Life"
].map((chapter, index) => ({
  class_name: "Class 9", subject: "Science", chapter,
  chapter_number: index + 1, curriculum_version: "NCERT 2026-27"
}));

async function getAiSyllabusChapters(className = "", subject = "") {
  const cls = className ? normalizeAiClass(className) : "";
  const rows = await db.getSyllabusChapters(cls, subject);
  const isClass9 = !cls || normalizeAiClass(cls).toLowerCase() === "class 9";
  const isScience = !subject || String(subject).trim().toLowerCase() === "science";
  if (isClass9 && isScience) {
    const hasClass9Science = rows.some(row =>
      normalizeAiClass(row.class_name).toLowerCase() === "class 9" &&
      String(row.subject || "").trim().toLowerCase() === "science"
    );
    if (!hasClass9Science) {
      const fallback = NCERT_CLASS9_SCIENCE_2026_CHAPTERS;
      if (!cls && !subject) return [...rows, ...fallback];
      if (cls && isScience) return fallback;
      if (cls && !subject) return fallback;
    }
  }
  return rows;
}

async function resolveCanonicalAiChapter(className, subject, chapterValue) {
  const raw = String(chapterValue || "").trim();
  const ordinal = raw.match(/^(?:chapter|ch|अध्याय)?\s*(?:no\.?\s*)?(\d{1,2})(?:st|nd|rd|th)?$/i);
  if (!ordinal) return raw;
  const number = Number(ordinal[1]);
  const chapters = await getAiSyllabusChapters(className, subject);
  const match = chapters.find(row => Number(row.chapter_number) === number);
  if (!match) throw new Error("Chapter " + number + " का नाम syllabus में नहीं मिला। प्रश्न generate नहीं किए गए।");
  return String(match.chapter || "").trim();
}

function isUnknownChapterRequest(text) {
  const value = String(text || "").toLowerCase().replace(/[^\p{L}\p{N}]+/gu, " ").replace(/\s+/g, " ").trim();
  const mentionsChapter = /chapter|chapters|adhyay|अध्याय/.test(value);
  const doesNotKnow = /(?:pata|malum|maaloom|naam|name)\s*(?:bilkul\s*)?(?:nahi|nahin|nhi|ni|nhe|nhi|ahi|hai)?|(?:dont|don't|do not)\s*know|not\s*sure/.test(value);
  return mentionsChapter && doesNotKnow;
}
const AI_CHAPTER_ALIASES = [
  { cls: "Class 10", canonical: "Life Processes", aliases: ["Biological Processes"] },
  { cls: "Class 10", canonical: "How do Organisms Reproduce?", aliases: ["How Organisms Reproduce"] },
  { cls: "Class 10", canonical: "Light – Reflection and Refraction", aliases: ["Light"] },
  { cls: "Class 9", canonical: "Describing Motion Around Us", aliases: ["Motion"] }
];
function hasExistingChapterQuestions(bank, cls, subject, chapter) {
  const classKey = normalizeAiClass(cls).toLowerCase();
  const subjectKey = String(subject || "").trim().toLowerCase();
  const chapterKey = normalizeAiChapter(chapter);
  const alias = AI_CHAPTER_ALIASES.find(item =>
    item.cls.toLowerCase() === classKey && normalizeAiChapter(item.canonical) === chapterKey
  );
  const allowedNames = new Set([chapterKey, ...(alias?.aliases || []).map(normalizeAiChapter)]);
  return (bank || []).some(q =>
    normalizeAiClass(q.cls).toLowerCase() === classKey &&
    String(q.subject || "").trim().toLowerCase() === subjectKey &&
    allowedNames.has(normalizeAiChapter(q.chapter))
  );
}
function aiFlowKeyboard(values, stage, label) {
  const buttons = values.map((value, index) => ({
    text: String(label(value, index)).slice(0, 60),
    callback_data: "aig:" + stage + ":" + (stage === "count" ? value : index)
  }));
  const rows = [];
  for (let i = 0; i < buttons.length; i += 2) rows.push(buttons.slice(i, i + 2));
  if (stage !== "class") rows.push([{ text: "⬅️ Back", callback_data: "aig:back" }]);
  return { inline_keyboard: rows };
}
async function editAiFlowPrompt(chatId, messageId, text, replyMarkup) {
  if (messageId) {
    return telegram("editMessageText", {
      chat_id: chatId, message_id: messageId, text,
      parse_mode: "HTML", reply_markup: replyMarkup
    });
  }
  return telegram("sendMessage", {
    chat_id: chatId, text, parse_mode: "HTML", reply_markup: replyMarkup
  });
}
async function showAiClassSelection(chatId, messageId) {
  const catalog = await getAiSyllabusChapters();
  const classes = [...new Set(catalog.map(row => normalizeAiClass(row.class_name)))].sort((a,b) => Number(a.replace(/\D/g,"")) - Number(b.replace(/\D/g,"")));
  if (!classes.length) throw new Error("Syllabus chapter catalog खाली है।");
  const session = { stage: "class", classes, createdAt: Date.now() };
  aiGenerationFlows.set(String(chatId), session);
  await editAiFlowPrompt(chatId, messageId,
    "✨ <b>AI Question Generator</b>\nपहले Class चुनें:", aiFlowKeyboard(classes, "class", x => "🎓 " + x));
}
async function showAiSubjectSelection(chatId, messageId, session) {
  const catalog = await getAiSyllabusChapters(session.cls);
  const subjects = [...new Set(catalog.map(row => String(row.subject || "").trim()).filter(Boolean))];
  session.stage = "subject"; session.subjects = subjects;
  aiGenerationFlows.set(String(chatId), session);
  await editAiFlowPrompt(chatId, messageId,
    "🎓 <b>" + escapeHtml(session.cls) + "</b>\nअब Subject चुनें:", aiFlowKeyboard(subjects, "subject", x => "📘 " + x));
}
async function showAiChapterSelection(chatId, messageId, session) {
  const [catalog, bank] = await Promise.all([
    getAiSyllabusChapters(session.cls, session.subject), db.getQuestions()
  ]);
  const skipped = catalog.filter(row => hasExistingChapterQuestions(bank, session.cls, session.subject, row.chapter));
  const available = catalog.filter(row => !hasExistingChapterQuestions(bank, session.cls, session.subject, row.chapter));
  session.stage = "chapter"; session.chapters = available; session.skippedExisting = skipped.length;
  aiGenerationFlows.set(String(chatId), session);
  if (!available.length) {
    await editAiFlowPrompt(chatId, messageId,
      "📖 <b>" + escapeHtml(session.cls + " / " + session.subject) + "</b>\nइस class के सभी " + catalog.length +
      " chapters में पहले से questions मौजूद हैं। इसलिए कोई chapter दोबारा generate नहीं किया गया।\n\nकिसी दूसरे Class को चुनने के लिए नीचे Back दबाएँ।",
      { inline_keyboard: [[{ text: "⬅️ Back", callback_data: "aig:back" }]] });
    return;
  }
  const title = "📖 <b>" + escapeHtml(session.cls + " / " + session.subject) + "</b>\nQuestion generate करने के लिए खाली Chapter चुनें:";
  const note = skipped.length ? "\n<em>" + skipped.length + " chapters पहले से questions होने के कारण skip किए गए।</em>" : "";
  await editAiFlowPrompt(chatId, messageId, title + note,
    aiFlowKeyboard(available, "chapter", row => row.chapter_number + ". " + row.chapter));
}
async function showAiCountSelection(chatId, messageId, session) {
  session.stage = "count"; session.counts = [10, 25, 50];
  aiGenerationFlows.set(String(chatId), session);
  await editAiFlowPrompt(chatId, messageId,
    "📚 <b>" + escapeHtml(session.chapter.chapter) + "</b>\nकितने MCQ generate करने हैं?\nDefault: Medium difficulty · Hindi + English",
    aiFlowKeyboard(session.counts, "count", count => "📝 " + count + " Questions"));
}
async function createAiPreview(chatId, generated, cls, subject, chapter, allowExistingChapter = false) {
  if (!Array.isArray(generated) || !generated.length) throw new Error("AI ने कोई valid question generate नहीं किया।");
  pendingAiGenerations.set(String(chatId), {
    questions: generated, cls, subject, chapter, allowExistingChapter, createdAt: Date.now()
  });
  const preview = generated.slice(0, 5).map((q,i) =>
    (i+1) + ". <b>" + escapeHtml(q.hi || q.en) + "</b>\n" +
    (Array.isArray(q.opts) ? q.opts : []).map((o,j) => String.fromCharCode(65+j) + ". " + escapeHtml(o)).join("\n") +
    "\nAnswer: <b>" + (["A","B","C","D"][Number(q.answer)] || "—") + "</b>"
  ).join("\n\n");
  await telegram("sendMessage", {
    chat_id: chatId,
    text: "✨ <b>OpenRouter AI Preview</b>\n\n🎓 " + escapeHtml(cls) + " / " + escapeHtml(subject) +
      "\n📖 " + escapeHtml(chapter) + "\n📚 Generated: <b>" + generated.length + "</b>\n\n" + preview +
      (generated.length > 5 ? "\n\n…और " + (generated.length-5) + " questions" : "") +
      "\n\nConfirm करने पर Supabase Question Bank में save होंगे।",
    parse_mode: "HTML",
    reply_markup: { inline_keyboard: [[
      { text: "✅ Confirm & Save", callback_data: "ai_confirm" },
      { text: "❌ Cancel", callback_data: "ai_cancel" }
    ]] }
  });
}
async function generateFromAiFlow(chatId, messageId, session, count, senderId) {
  const bank = await db.getQuestions();
  if (hasExistingChapterQuestions(bank, session.cls, session.subject, session.chapter.chapter)) {
    await showAiChapterSelection(chatId, messageId, session);
    return;
  }
  session.stage = "generating";
  aiGenerationFlows.set(String(chatId), session);
  await editAiFlowPrompt(chatId, messageId,
    "⏳ <b>" + count + " questions generate हो रहे हैं…</b>\n" +
    escapeHtml(session.cls + " / " + session.subject + " / " + session.chapter.chapter),
    { inline_keyboard: [] });
  try {
    const generatedResult = await assistantActionEngine.execute("question_bank.generate", {
      senderId, request: {
        cls: session.cls, subject: session.subject, chapter: session.chapter.chapter,
        count, difficulty: "medium", language: "both"
      }
    });
    if (!generatedResult.ok) throw new Error(generatedResult.message);
    aiGenerationFlows.delete(String(chatId));
    await createAiPreview(chatId, generatedResult.data.questions, session.cls, session.subject, session.chapter.chapter);
  } catch (error) {
    console.error("Telegram AI generator:", error.message);
    await reply(chatId, "⚠️ Question generation failed: " + escapeHtml(error.message), secondKeyboard);
  }
}

async function getState(room, questions) {
  const saved = await db.getClassroomState(room);
  return saved || { questions, index: 0, showAnswer: false, room, language: "both", progress: true };
}

async function publish(io, room, state) {
  state.room = room;
  await db.saveClassroomState(room, state);
  await broadcastClassroomState(io, room, state);
}

function parseQuestionFields(raw, offset = 0) {
  const parts = raw.split("|").map(part => part.trim());
  const fields = parts.slice(offset);
  if (fields.length < 10) {
    throw new Error("सभी fields दें: Class | Subject | Chapter | Hindi | English | A | B | C | D | Answer(A-D) | Explanation");
  }
  const [cls, subject, chapter, hi, en, a, b, c, d, rawAnswer, ...explain] = fields;
  const answerLetter = String(rawAnswer || "").toUpperCase();
  const answer = ["A", "B", "C", "D"].indexOf(answerLetter);
  if (answer < 0) throw new Error("Answer केवल A, B, C या D होना चाहिए।");
  if (![a, b, c, d].every(Boolean) || (!hi && !en)) throw new Error("Question और चारों options भरना जरूरी है।");
  return { cls, subject, chapter, hi, en, opts: [a, b, c, d], answer, explain: explain.join(" | ") };
}


function parseCsv(text) {
  const rows = [];
  let row = [], cell = "", quoted = false;
  for (let i = 0; i < text.length; i++) {
    const ch = text[i];
    if (quoted) {
      if (ch === '"' && text[i + 1] === '"') { cell += '"'; i++; }
      else if (ch === '"') quoted = false;
      else cell += ch;
    } else if (ch === '"' && cell.length === 0) quoted = true;
    else if (ch === ",") { row.push(cell); cell = ""; }
    else if (ch === "\n" || ch === "\r") { if (ch === "\r" && text[i + 1] === "\n") i++; row.push(cell); rows.push(row); row = []; cell = ""; }
    else cell += ch;
  }
  if (quoted) throw new Error("CSV में closing quote नहीं मिला। Excel से दोबारा CSV UTF-8 में save करें।");
  if (cell.length || row.length) { row.push(cell.replace(/\r$/, "")); rows.push(row); }
  return rows.filter(r => r.some(v => String(v).trim() !== ""));
}

function normalizeHeader(value) {
  return String(value || "").replace(/^\uFEFF/, "").trim().toLowerCase().replace(/[\s-]+/g, "_");
}

function parseQuestionsCsv(csvText) {
  const rows = parseCsv(csvText);
  if (rows.length < 2) throw new Error("CSV में header और कम-से-कम एक question होना चाहिए।");
  const headers = rows[0].map(normalizeHeader);
  const aliases = {
    cls: ["cls", "class", "class_name"],
    subject: ["subject"],
    chapter: ["chapter", "topic"],
    hi: ["hi", "hindi", "question_hi", "question_hindi"],
    en: ["en", "english", "question_en", "question_english"],
    a: ["a", "option_a", "option1"],
    b: ["b", "option_b", "option2"],
    c: ["c", "option_c", "option3"],
    d: ["d", "option_d", "option4"],
    answer: ["answer", "correct_answer", "correct"],
    explain: ["explain", "explanation", "solution"]
  };
  const index = {};
  for (const [key, names] of Object.entries(aliases)) index[key] = headers.findIndex(h => names.includes(h));
  const required = ["cls", "subject", "chapter", "a", "b", "c", "d", "answer"];
  const missing = required.filter(k => index[k] < 0);
  if (index.hi < 0 && index.en < 0) missing.push("hi या en");
  if (missing.length) throw new Error("CSV headers missing: " + missing.join(", ") + ". /csv से सही format देखें।");

  const questions = [];
  const errors = [];
  for (let i = 1; i < rows.length; i++) {
    const values = rows[i];
    const get = key => index[key] < 0 ? "" : String(values[index[key]] ?? "").trim();
    const answerRaw = get("answer").toUpperCase();
    const letters = ["A", "B", "C", "D"];
    const answer = letters.indexOf(answerRaw) >= 0 ? letters.indexOf(answerRaw) : (/^[0-3]$/.test(answerRaw) ? Number(answerRaw) : -1);
    if (!get("cls") || !get("subject") || !get("chapter") || (!get("hi") && !get("en")) ||
        ![get("a"), get("b"), get("c"), get("d")].every(Boolean) || answer < 0) {
      errors.push(i + 1);
      continue;
    }
    questions.push({
      id: "csv_" + Date.now() + "_" + i + "_" + Math.floor(Math.random() * 10000),
      cls: get("cls"), subject: get("subject"), chapter: get("chapter"),
      hi: get("hi"), en: get("en"),
      opts: [get("a"), get("b"), get("c"), get("d")],
      answer, explain: get("explain")
    });
  }
  if (errors.length) throw new Error("CSV row " + errors.slice(0, 12).join(", ") + " में जरूरी data/answer गलत है" + (errors.length > 12 ? " और " + (errors.length - 12) + " अन्य rows" : "") + "। कोई भी row import नहीं की गई।");
  if (!questions.length) throw new Error("CSV में import करने लायक question नहीं मिला।");
  if (questions.length > 1000) throw new Error("एक बार में अधिकतम 1000 questions import कर सकते हैं।");
  return questions;
}

function questionFingerprint(q) {
  return [q.cls, q.subject, q.chapter, q.hi, q.en, ...(q.opts || [])]
    .map(v => String(v || "").trim().toLowerCase()).join("|");
}

async function previewCsvDocument(message) {
  const doc = message.document;
  const fileName = String(doc.file_name || "").toLowerCase();
  if (!fileName.endsWith(".csv")) throw new Error("कृपया केवल .csv file भेजें।");
  if (Number(doc.file_size || 0) > 5 * 1024 * 1024) throw new Error("CSV file अधिकतम 5 MB की हो सकती है।");
  const fileInfo = await telegram("getFile", { file_id: doc.file_id });
  if (!fileInfo.file_path) throw new Error("Telegram से file path नहीं मिला।");
  const response = await fetch("https://api.telegram.org/file/bot" + BOT_TOKEN + "/" + fileInfo.file_path);
  if (!response.ok) throw new Error("CSV download failed (" + response.status + ")");
  const bytes = Buffer.from(await response.arrayBuffer());
  if (bytes.length > 5 * 1024 * 1024) throw new Error("CSV file अधिकतम 5 MB की हो सकती है।");
  const incoming = parseQuestionsCsv(bytes.toString("utf8").replace(/^\uFEFF/, ""));
  const chatId = String(message.chat.id);
  pendingCsvImports.set(chatId, { questions: incoming, createdAt: Date.now() });
  const sample = incoming.slice(0, 5).map((q, i) =>
    (i + 1) + ". <b>" + escapeHtml(q.cls) + " / " + escapeHtml(q.subject) + "</b>\n" +
    escapeHtml(q.hi || q.en).slice(0, 180) + "\n" +
    "Answer: <b>" + ["A", "B", "C", "D"][q.answer] + "</b>"
  ).join("\n\n");
  await telegram("sendMessage", {
    chat_id: message.chat.id,
    text: "🔎 <b>CSV Preview</b>\n\n" +
      "📄 File: " + escapeHtml(doc.file_name || "questions.csv") + "\n" +
      "📚 कुल valid questions: <b>" + incoming.length + "</b>\n" +
      "नीचे शुरुआती " + Math.min(5, incoming.length) + " सवालों का preview है:\n\n" + sample +
      (incoming.length > 5 ? "\n\n…और " + (incoming.length - 5) + " questions" : "") +
      "\n\nImport करने से पहले preview जाँच लें। Confirm करने पर पुराने questions सुरक्षित रहेंगे और duplicates skip होंगे।",
    parse_mode: "HTML",
    disable_web_page_preview: true,
    reply_markup: { inline_keyboard: [[
      { text: "✅ Confirm Import", callback_data: "csv_confirm" },
      { text: "❌ Cancel", callback_data: "csv_cancel" }
    ]] }
  });
}


const quizStartLocks = new Set();

async function startTelegramGroupQuiz(chatId, room, io, language = "both", options = {}) {
  const lockKey = String(chatId);
  if (quizStartLocks.has(lockKey)) throw new Error("Quiz पहले से शुरू हो रहा है। कृपया कुछ सेकंड रुकें।");
  quizStartLocks.add(lockKey);
  try {
  if (!db.isConfigured()) throw new Error("Quiz के लिए Supabase configuration जरूरी है।");
  const bank = await db.getQuestions();
  const saved = await getState(room, bank);
  const candidates = filterQuestionBank(bank, options.filter || saved.filter || {});
  if (!candidates.length) throw new Error("चुने गए Class/Subject/Chapter में Question Bank का कोई सवाल नहीं मिला।");
  const telegramQuestionCount = Number(options.count ?? saved.telegramQuizQuestionCount ?? candidates.length);
  if (!Number.isInteger(telegramQuestionCount) || telegramQuestionCount < 1) {
    throw new Error("पहले /setquestions से Telegram quiz के सवालों की संख्या सेट करें।");
  }
  if (telegramQuestionCount > candidates.length) {
    throw new Error("इस Class/Subject/Chapter में केवल " + candidates.length + " सवाल हैं। /setquestions की संख्या कम करें या दूसरा Chapter चुनें।");
  }
  const telegramQuestions = [...candidates].sort(() => Math.random() - 0.5).slice(0, telegramQuestionCount);
  const previousRun = activeQuizRuns.get(String(chatId));
  if (previousRun) await finishQuizRun(chatId, room, previousRun, true);
  const quizRoom = `${room}_${chatId}`;
  const pqSeconds = Number(options.timePerQuestion ?? saved.telegramQuizTimePerQuestion ?? QUIZ_QUESTION_SECONDS);
  const durationMinutes = Number(options.durationMinutes ?? saved.telegramQuizDurationMinutes ?? 0);
  const run = {
    room: quizRoom, questions: telegramQuestions, index: 0, quizIds: [],
    timer: null, countdownTimer: null, revealTimer: null, durationTimer: null,
    stopped: false, quizTimePerQuestion: pqSeconds, language
  };
  activeQuizRuns.set(String(chatId), run);
  run.durationDeadline = durationMinutes > 0 ? Date.now() + durationMinutes * 60 * 1000 : null;
  await persistQuizSession(chatId, run);
  await showQuizStopKeyboard(chatId);
  if (durationMinutes > 0) {
    run.durationTimer = setTimeout(() => {
      if (!run.stopped && activeQuizRuns.get(String(chatId)) === run) {
        finishQuizRun(chatId, quizRoom, run, true).catch(error => console.error("Quiz duration stop:", error.message));
      }
    }, durationMinutes * 60 * 1000);
  }
  await sendQuizQuestion(chatId, quizRoom, run);
  await telegram("sendMessage", {
    chat_id: chatId,
    text: "✅ Telegram Group Quiz शुरू हो गया।\n📚 कुल प्रश्न: " + telegramQuestions.length +
      "\n🌐 भाषा: " + ({ hi: "हिन्दी", en: "English", both: "हिन्दी + English" }[language] || "हिन्दी + English") +
      "\n⏱️ हर सवाल: " + pqSeconds + " सेकंड" +
      (durationMinutes > 0 ? "\nकुल अवधि: " + durationMinutes + " मिनट" : "")
  });
  } finally {
    quizStartLocks.delete(lockKey);
  }
}

async function handleUpdate(update, io) {
  if (update?.callback_query) {
    const callback = update.callback_query;
    const chatId = callback.message?.chat?.id;
    const senderId = String(callback.from?.id || "");
    if (String(callback.data || "").startsWith("practice_answer:")) {
      const [, token, rawOption] = String(callback.data).split(":");
      const practice = activePracticeTokens.get(token);
      const selected = Number(rawOption);
      if (!practice || practice.chatId !== String(chatId) || practice.userId !== senderId ||
          Date.now() - practice.createdAt > 2 * 60 * 60 * 1000) {
        await telegram("answerCallbackQuery", { callback_query_id: callback.id, text: "यह Practice Question expire हो गया है। नया सवाल माँगें।", show_alert: true });
        activePracticeTokens.delete(token);
        return;
      }
      if (practice.answered) {
        await telegram("answerCallbackQuery", { callback_query_id: callback.id, text: "आपका जवाब पहले ही दर्ज हो चुका है।", show_alert: false });
        return;
      }
      if (!Number.isInteger(selected) || selected < 0 || selected > 3) {
        await telegram("answerCallbackQuery", { callback_query_id: callback.id, text: "Invalid option", show_alert: true });
        return;
      }
      practice.answered = true;
      const correct = Number(practice.question.answer);
      const correctLetter = ["A", "B", "C", "D"][correct];
      const selectedLetter = ["A", "B", "C", "D"][selected];
      await telegram("answerCallbackQuery", {
        callback_query_id: callback.id,
        text: selected === correct ? "✅ बिल्कुल सही!" : "❌ सही उत्तर " + correctLetter + " है",
        show_alert: true
      });
      const resultText = practice.messageText +
        "\n\n" + (selected === correct ? "🎉 <b>सही जवाब!</b>" : "❌ <b>गलत जवाब। आपका उत्तर: " + selectedLetter + "</b>") +
        "\n✅ <b>सही उत्तर: " + correctLetter + ". " + escapeHtml(practice.question.opts[correct]) + "</b>" +
        (practice.question.explain ? "\n💡 " + escapeHtml(practice.question.explain) : "");
      await telegram("editMessageText", {
        chat_id: chatId, message_id: callback.message.message_id,
        text: resultText, parse_mode: "HTML",
        reply_markup: { inline_keyboard: [[{ text: "➡️ अगला सवाल", callback_data: "practice_next:" + token }]] }
      });
      return;
    }
    if (String(callback.data || "").startsWith("practice_next:")) {
      const token = String(callback.data).split(":")[1];
      const practice = activePracticeTokens.get(token);
      if (!practice || practice.chatId !== String(chatId) || practice.userId !== senderId ||
          Date.now() - practice.createdAt > 2 * 60 * 60 * 1000 || !practice.answered) {
        await telegram("answerCallbackQuery", { callback_query_id: callback.id, text: "अगला सवाल उपलब्ध नहीं है। नया सवाल माँगें।", show_alert: true });
        activePracticeTokens.delete(token);
        return;
      }
      activePracticeTokens.delete(token);
      await telegram("answerCallbackQuery", { callback_query_id: callback.id, text: "अगला सवाल…" });
      await sendRandomPracticeQuestion(chatId, senderId, practice.filters);
      return;
    }
    if (String(callback.data || "").startsWith("aiq:")) {
      if (!isAuthorizedAdmin(senderId)) {
        await telegram("answerCallbackQuery", { callback_query_id: callback.id, text: "Unauthorized", show_alert: true });
        return;
      }
      const pending = pendingAiGroupQuizzes.get(String(chatId));
      if (!pending || pending.userId !== senderId || Date.now() - pending.createdAt > 15 * 60 * 1000) {
        pendingAiGroupQuizzes.delete(String(chatId));
        await telegram("answerCallbackQuery", { callback_query_id: callback.id, text: "Selection expired. AI से Group Quiz फिर शुरू करें।", show_alert: true });
        return;
      }
      const [, action, raw] = String(callback.data).split(":");
      if (action === "cancel") {
        pendingAiGroupQuizzes.delete(String(chatId));
        await telegram("answerCallbackQuery", { callback_query_id: callback.id, text: "Cancelled" });
        await telegram("editMessageReplyMarkup", { chat_id: chatId, message_id: callback.message.message_id, reply_markup: { inline_keyboard: [] } });
        return;
      }
      const index = Number(raw);
      const bank = await db.getQuestions();
      const sendChoices = async (stage, title, values, prefix, back) => {
        pending.stage = stage;
        await telegram("editMessageText", {
          chat_id: chatId, message_id: callback.message.message_id,
          text: title, parse_mode: "HTML",
          reply_markup: { inline_keyboard: values.map((v, i) => [{ text: v, callback_data: "aiq:" + prefix + ":" + i }]).concat([[...(back ? [{ text: "⬅️ Back", callback_data: "aiq:" + back }] : []), { text: "❌ Cancel", callback_data: "aiq:cancel" }]]) }
        });
      };
      try {
        if (action === "class" && pending.stage === "class" && pending.classes[index]) {
          pending.cls = pending.classes[index];
          pending.subjects = [...new Set(bank.filter(q => String(q.cls) === pending.cls).map(q => String(q.subject || "").trim()).filter(Boolean))].sort();
          await telegram("answerCallbackQuery", { callback_query_id: callback.id, text: "Class selected" });
          await sendChoices("subject", "📘 <b>" + escapeHtml(pending.cls) + " — Subject चुनें</b>", pending.subjects, "subject", "backclass");
          return;
        }
        if (action === "backclass") {
          await telegram("answerCallbackQuery", { callback_query_id: callback.id, text: "Class चुनें" });
          await sendChoices("class", "🎓 <b>Class चुनें</b>", pending.classes, "class");
          return;
        }
        if (action === "subject" && pending.stage === "subject" && pending.subjects[index]) {
          pending.subject = pending.subjects[index];
          pending.chapters = [...new Set(bank.filter(q => String(q.cls) === pending.cls && String(q.subject) === pending.subject).map(q => String(q.chapter || "").trim()).filter(Boolean))].sort();
          await telegram("answerCallbackQuery", { callback_query_id: callback.id, text: "Subject selected" });
          await sendChoices("chapter", "📖 <b>" + escapeHtml(pending.cls + " / " + pending.subject) + " — Chapter चुनें</b>", pending.chapters, "chapter", "backsubject");
          return;
        }
        if (action === "backsubject") {
          await telegram("answerCallbackQuery", { callback_query_id: callback.id, text: "Subject चुनें" });
          await sendChoices("subject", "📘 <b>" + escapeHtml(pending.cls) + " — Subject चुनें</b>", pending.subjects, "subject", "backclass");
          return;
        }
        if (action === "chapter" && pending.stage === "chapter" && pending.chapters[index]) {
          pending.chapter = pending.chapters[index];
          pending.availableCount = bank.filter(q => String(q.cls) === pending.cls && String(q.subject) === pending.subject && String(q.chapter) === pending.chapter).length;
          pending.stage = "language";
          if (!pending.availableCount) throw new Error("इस Chapter में कोई सवाल नहीं है।");
          await telegram("answerCallbackQuery", { callback_query_id: callback.id, text: pending.availableCount + " questions found" });
          await telegram("editMessageText", {
            chat_id: chatId, message_id: callback.message.message_id,
            text: "🌐 <b>Language चुनें</b>\n" + escapeHtml(pending.cls + " / " + pending.subject + " / " + pending.chapter) + "\n📚 उपलब्ध सवाल: <b>" + pending.availableCount + "</b>",
            parse_mode: "HTML",
            reply_markup: { inline_keyboard: [
              [{ text: "🇮🇳 हिन्दी", callback_data: "aiq:lang:hi" }, { text: "🇬🇧 English", callback_data: "aiq:lang:en" }],
              [{ text: "🌐 हिन्दी + English", callback_data: "aiq:lang:both" }],
              [{ text: "⬅️ Back", callback_data: "aiq:backchapter" }, { text: "❌ Cancel", callback_data: "aiq:cancel" }]
            ] }
          });
          return;
        }
        if (action === "backchapter") {
          await telegram("answerCallbackQuery", { callback_query_id: callback.id, text: "Chapter चुनें" });
          await sendChoices("chapter", "📖 <b>" + escapeHtml(pending.cls + " / " + pending.subject) + " — Chapter चुनें</b>", pending.chapters, "chapter", "backsubject");
          return;
        }
        if (action === "lang" && pending.stage === "language" && ["hi", "en", "both"].includes(raw)) {
          await telegram("answerCallbackQuery", { callback_query_id: callback.id, text: "Confirmation तैयार कर रहे हैं…" });
          await telegram("editMessageReplyMarkup", { chat_id: chatId, message_id: callback.message.message_id, reply_markup: { inline_keyboard: [] } });
          await showAiGroupQuizConfirmation(chatId, senderId, raw, {
            filter: { cls: pending.cls, subject: pending.subject, chapter: pending.chapter }
          });
          return;
        }
        if (action === "confirm" && pending.stage === "confirm") {
          pending.stage = "starting";
          await telegram("answerCallbackQuery", { callback_query_id: callback.id, text: "Quiz शुरू किया जा रहा है…" });
          await telegram("editMessageReplyMarkup", { chat_id: chatId, message_id: callback.message.message_id, reply_markup: { inline_keyboard: [] } });
          try {
            await startTelegramGroupQuiz(chatId, DEFAULT_ROOM, io, pending.language, {
              filter: pending.filter,
              count: pending.count,
              timePerQuestion: pending.timePerQuestion,
              durationMinutes: pending.durationMinutes
            });
            pendingAiGroupQuizzes.delete(String(chatId));
          } catch (error) {
            pending.stage = "confirm";
            await telegram("editMessageReplyMarkup", {
              chat_id: chatId, message_id: callback.message.message_id,
              reply_markup: { inline_keyboard: [[
                { text: "✅ Confirm & Start", callback_data: "aiq:confirm" },
                { text: "❌ Cancel", callback_data: "aiq:cancel" }
              ]] }
            }).catch(() => {});
            await reply(chatId, "⚠️ Quiz शुरू नहीं हो पाया: " + escapeHtml(error.message) + "\nसेटिंग जाँचकर फिर Confirm करें।", secondKeyboard);
            return;
          }
          return;
        }
        throw new Error("Invalid quiz selection");
      } catch (error) {
        await telegram("answerCallbackQuery", { callback_query_id: callback.id, text: error.message.slice(0, 180), show_alert: true });
        await reply(chatId, "⚠️ " + escapeHtml(error.message), secondKeyboard);
      }
      return;
    }
    if (String(callback.data || "").startsWith("aig:")) {
      if (!isAuthorizedAdmin(senderId)) {
        await telegram("answerCallbackQuery", { callback_query_id: callback.id, text: "Unauthorized", show_alert: true });
        return;
      }
      const session = aiGenerationFlows.get(String(chatId));
      if (!session || Date.now() - session.createdAt > 15 * 60 * 1000) {
        aiGenerationFlows.delete(String(chatId));
        await telegram("answerCallbackQuery", { callback_query_id: callback.id, text: "Selection expired. फिर से शुरू करें।", show_alert: true });
        await showAiClassSelection(chatId, callback.message?.message_id);
        return;
      }
      const [, action, rawIndex] = String(callback.data).split(":");
      await telegram("answerCallbackQuery", { callback_query_id: callback.id, text: "Selection…" });
      try {
        if (action === "back") {
          if (session.stage === "subject") await showAiClassSelection(chatId, callback.message.message_id);
          else if (session.stage === "chapter") await showAiSubjectSelection(chatId, callback.message.message_id, session);
          else if (session.stage === "count") await showAiChapterSelection(chatId, callback.message.message_id, session);
          else await showAiClassSelection(chatId, callback.message.message_id);
          return;
        }
        const index = Number(rawIndex);
        if (!Number.isInteger(index) || index < 0) throw new Error("Invalid selection");
        if (action === "class" && session.stage === "class" && session.classes[index]) {
          session.cls = session.classes[index];
          await showAiSubjectSelection(chatId, callback.message.message_id, session);
          return;
        }
        if (action === "subject" && session.stage === "subject" && session.subjects[index]) {
          session.subject = session.subjects[index];
          await showAiChapterSelection(chatId, callback.message.message_id, session);
          return;
        }
        if (action === "chapter" && session.stage === "chapter" && session.chapters[index]) {
          const chosen = session.chapters[index];
          const bank = await db.getQuestions();
          if (hasExistingChapterQuestions(bank, session.cls, session.subject, chosen.chapter)) {
            await showAiChapterSelection(chatId, callback.message.message_id, session);
            return;
          }
          session.chapter = chosen;
          await showAiCountSelection(chatId, callback.message.message_id, session);
          return;
        }
        if (action === "count" && session.stage === "count" && session.counts.includes(Number(rawIndex))) {
          await generateFromAiFlow(chatId, callback.message.message_id, session, Number(rawIndex), senderId);
          return;
        }
        throw new Error("यह selection अब valid नहीं है। फिर से शुरू करें।");
      } catch (error) {
        console.error("AI generator selection:", error.message);
        await reply(chatId, "⚠️ " + escapeHtml(error.message), secondKeyboard);
      }
      return;
    }
    if (String(callback.data || "").startsWith("qz:")) {
      const parts = callback.data.split(":");
      const quizId = parts[1];
      const selected = Number(parts[2]);
      if (!quizId || !Number.isInteger(selected) || selected < 0 || selected > 3) {
        await telegram("answerCallbackQuery", { callback_query_id: callback.id, text: "Invalid option", show_alert: true });
        return;
      }
      try {
        const activeQuiz = await db.getActiveTelegramQuiz(chatId);
        const createdAt = Date.parse(activeQuiz?.created_at || "");
        const activeRun = activeQuizRuns.get(String(chatId));
        const expiredByDatabase = Number.isFinite(createdAt) && Date.now() - createdAt > (activeRun?.quizTimePerQuestion || QUIZ_QUESTION_SECONDS) * 1000;
        const expiredByRun = Boolean(activeRun?.deadline && Date.now() > activeRun.deadline);
        if (!activeQuiz || activeQuiz.id !== quizId || expiredByDatabase || expiredByRun) {
          await telegram("answerCallbackQuery", { callback_query_id: callback.id, text: "यह Quiz बंद हो चुका है।", show_alert: true });
          return;
        }
        const user = callback.from || {};
        const displayName = [user.first_name, user.last_name].filter(Boolean).join(" ") || user.username || "Student";
        const inserted = await db.addTelegramQuizResponse({
          quiz_id: quizId, user_id: senderId, display_name: displayName,
          selected_option: selected, is_correct: selected === Number(activeQuiz.correct_answer)
        });
        if (!inserted) {
          await telegram("answerCallbackQuery", { callback_query_id: callback.id, text: "आपका उत्तर पहले ही दर्ज हो चुका है।", show_alert: true });
          return;
        }
        await telegram("answerCallbackQuery", {
          callback_query_id: callback.id,
          text: selected === Number(activeQuiz.correct_answer) ? "✅ सही उत्तर दर्ज हुआ!" : "उत्तर दर्ज हुआ।",
          show_alert: false
        });
        // Refresh the shared group message with a live response count.
        let responseCount = null;
        try {
          responseCount = (await db.getTelegramQuizResponses(quizId)).length;
        } catch (countError) {
          console.error("Quiz response count refresh:", countError.message);
        }
        if (responseCount !== null) {
        const baseText = String(callback.message?.text || "").replace(/\n+📊 जवाब मिले: \d+$/, "");
        await telegram("editMessageText", {
          chat_id: chatId,
          message_id: callback.message.message_id,
          text: baseText + "\n\n📊 जवाब मिले: " + responseCount,
          parse_mode: "HTML",
          reply_markup: callback.message.reply_markup
        });
        }
      } catch (error) {        console.error("Quiz response:", error.message);
        await telegram("answerCallbackQuery", { callback_query_id: callback.id, text: "उत्तर सेव नहीं हुआ। फिर कोशिश करें।", show_alert: true });
      }
      return;
    }
    if (!isAuthorizedAdmin(senderId)) {
      await telegram("answerCallbackQuery", { callback_query_id: callback.id, text: "Unauthorized", show_alert: true });
      return;
    }
    if (String(callback.data || "").startsWith("quiz_lang:")) {
      const language = String(callback.data).split(":")[1];
      if (!["hi", "en", "both"].includes(language) || !["group", "supergroup"].includes(callback.message?.chat?.type)) {
        await telegram("answerCallbackQuery", { callback_query_id: callback.id, text: "Invalid quiz language selection", show_alert: true });
        return;
      }
      await telegram("answerCallbackQuery", { callback_query_id: callback.id, text: "Quiz शुरू किया जा रहा है…" });
      await telegram("editMessageReplyMarkup", { chat_id: chatId, message_id: callback.message.message_id, reply_markup: { inline_keyboard: [] } });
      try {
        await startTelegramGroupQuiz(chatId, DEFAULT_ROOM, io, language);
      } catch (error) {
        console.error("Telegram quiz start:", error.message);
        await reply(chatId, "⚠️ " + escapeHtml(error.message), mainKeyboard);
      }
      return;
    }
    if (callback.data === "ai_cancel") {
      pendingAiGenerations.delete(String(chatId));
      await telegram("answerCallbackQuery", { callback_query_id: callback.id, text: "Cancelled" });
      await telegram("editMessageReplyMarkup", { chat_id: chatId, message_id: callback.message.message_id, reply_markup: { inline_keyboard: [] } });
      await reply(chatId, "❌ AI question import cancel कर दिया गया।");
      return;
    }
    if (callback.data === "ai_confirm") {
      const pendingAi = pendingAiGenerations.get(String(chatId));
      if (!pendingAi || Date.now() - pendingAi.createdAt > 15 * 60 * 1000) {
        pendingAiGenerations.delete(String(chatId));
        await telegram("answerCallbackQuery", { callback_query_id: callback.id, text: "Preview expired. फिर Generate करें।", show_alert: true });
        return;
      }
      await telegram("answerCallbackQuery", { callback_query_id: callback.id, text: "Saving questions..." });
      pendingAiGenerations.delete(String(chatId));
      await telegram("editMessageReplyMarkup", { chat_id: chatId, message_id: callback.message.message_id, reply_markup: { inline_keyboard: [] } });
      try {
        const result = await assistantActionEngine.execute("question_bank.save_generated", { pendingAi, io, senderId });
        if (!result.ok) throw new Error(result.message);
        if (result.data.skipped) {
          await reply(chatId, "ℹ️ " + result.data.message, secondKeyboard);
          return;
        }
        await reply(chatId, "✅ OpenRouter AI के " + result.data.saved + " नए questions Supabase Question Bank में save और verify हो गए।\\nDuplicates skipped: " + result.data.duplicates + "\\nTotal Question Bank: " + result.data.total);
      } catch (error) { console.error("AI question save:", error.message); await reply(chatId, "⚠️ Save failed: " + escapeHtml(error.message)); }
      return;
    }
    const pending = pendingCsvImports.get(String(chatId));
    if (callback.data === "restore_cancel") {
      pendingRestores.delete(String(chatId));
      await telegram("answerCallbackQuery", { callback_query_id: callback.id, text: "Restore cancelled" });
      await telegram("editMessageReplyMarkup", { chat_id: chatId, message_id: callback.message.message_id, reply_markup: { inline_keyboard: [] } });
      await reply(chatId, "❌ Restore cancel कर दिया गया। कोई बदलाव नहीं हुआ।");
      return;
    }
    if (callback.data === "restore_confirm") {
      const restore = pendingRestores.get(String(chatId));
      if (!restore || Date.now() - restore.createdAt > 15 * 60 * 1000) {
        pendingRestores.delete(String(chatId));
        await telegram("answerCallbackQuery", { callback_query_id: callback.id, text: "Preview expired. Backup फिर से भेजें।", show_alert: true });
        return;
      }
      await telegram("answerCallbackQuery", { callback_query_id: callback.id, text: "Restore शुरू हो रहा है…" });
      pendingRestores.delete(String(chatId));
      await telegram("editMessageReplyMarkup", { chat_id: chatId, message_id: callback.message.message_id, reply_markup: { inline_keyboard: [] } });
      try { await commitRestore(chatId, restore.questions, io, DEFAULT_ROOM); }
      catch (error) { console.error("Backup restore:", error.message); await reply(chatId, "⚠️ Restore failed: " + escapeHtml(error.message)); }
      return;
    }
    if (callback.data === "csv_cancel") {
      pendingCsvImports.delete(String(chatId));
      await telegram("answerCallbackQuery", { callback_query_id: callback.id, text: "Import cancelled" });
      await telegram("editMessageReplyMarkup", { chat_id: chatId, message_id: callback.message.message_id, reply_markup: { inline_keyboard: [] } });
      await reply(chatId, "❌ CSV import cancel कर दिया गया। कोई question add नहीं हुआ।");
      return;
    }
    if (callback.data === "csv_confirm") {
      if (!pending || Date.now() - pending.createdAt > 15 * 60 * 1000) {
        pendingCsvImports.delete(String(chatId));
        await telegram("answerCallbackQuery", { callback_query_id: callback.id, text: "Preview expired. CSV फिर से भेजें।", show_alert: true });
        return;
      }
      await telegram("answerCallbackQuery", { callback_query_id: callback.id, text: "Import शुरू हो रहा है…" });
      pendingCsvImports.delete(String(chatId));
      await telegram("editMessageReplyMarkup", { chat_id: chatId, message_id: callback.message.message_id, reply_markup: { inline_keyboard: [] } });
      try { await commitCsvImport(chatId, pending.questions, io, DEFAULT_ROOM); }
      catch (error) { console.error("CSV import:", error.message); await reply(chatId, "⚠️ Import failed: " + escapeHtml(error.message)); }
    }
    return;
  }
  const message = update?.message;
  if (!message || (!message.text && !message.document)) return;
  const chatId = message.chat.id;
  const senderId = String(message.from?.id || "");
  const rawText = String(message.text || "").trim();
  const isAdmin = isAuthorizedAdmin(senderId);
  const aiKey = aiSessionKey(chatId, senderId);
  const aiCommand = rawText.split(/\s+/)[0].split("@")[0].toLowerCase();
  if (aiCommand === "/ai" || rawText === "🤖 AI Assistant – Chat") {
    aiChatSessions.set(aiKey, { history: [], startedAt: Date.now() });
    await reply(chatId, "🤖 <b>Smart Classroom AI Assistant चालू है!</b>\nअब सामान्य पढ़ाई के सवाल पूछें या Question Bank के बारे में पूछें।\n\nउदाहरण:\n• Science में कुल कितने questions हैं?\n• Class 10 Science Electricity में कितने MCQ हैं?\n• Class 10 Science Electricity के 25 MCQ बनाओ\n• Thermodynamics का First Law समझाओ\n\nChat बंद करने के लिए /aistop भेजें।", secondKeyboard);
    return;
  }
  if (aiCommand === "/practice") {
    aiChatSessions.set(aiKey, { history: [], startedAt: Date.now() });
    const filters = aiIntents.parseRandomPracticeRequest(rawText.replace(/^\/practice\s*/i, "random question"), []);
    await sendRandomPracticeQuestion(chatId, senderId, filters || {});
    return;
  }
  if (aiCommand === "/aistop") {
    aiChatSessions.delete(aiKey);
    practiceSessions.delete(practiceSessionKey(chatId, senderId));
    for (const [token, practice] of activePracticeTokens) {
      if (practice.ownerKey === practiceSessionKey(chatId, senderId)) activePracticeTokens.delete(token);
    }
    await reply(chatId, "AI Chat बंद कर दिया गया। दोबारा शुरू करने के लिए /ai भेजें।", secondKeyboard);
    return;
  }
  const isExistingMenuButton = ["🏠 Home", "📂 Tools Menu", "🎓 Select Questions", "▶️ Next", "◀️ Previous", "👁 Show Answer", "🙈 Hide Answer", "✨ Generate Questions", "📲 Start Group Quiz", "📊 Download Reports", "💾 Backup", "♻️ Restore", "📄 CSV Help", "📥 CSV Template", "⬅️ Main Menu", "⬅️ Back"].includes(rawText);
  // Keyboard selection choices are navigation, never AI chat messages.
  const isQuestionSelectionChoice = /^(?:🏫 |📘 |📖 )/.test(rawText);
  const isQuestionNavigation = isExistingMenuButton || isQuestionSelectionChoice ||
    rawText === "🎓 Select Questions" || rawText === "✨ Generate Questions";
  if (aiChatSessions.has(aiKey) && isQuestionNavigation) {
    aiChatSessions.delete(aiKey);
  }
  if (aiChatSessions.has(aiKey) && rawText && !rawText.startsWith("/") && !isQuestionNavigation) {
    try {
      await handleAiChatMessage(chatId, senderId, rawText, message.chat.type, io);
    } catch (error) {
      console.error("AI Assistant chat:", error.message);
      await reply(chatId, "⚠️ AI Assistant: " + escapeHtml(error.message) + "\nकृपया थोड़ी देर बाद फिर कोशिश करें।", secondKeyboard);
    }
    return;
  }
  if (!isAdmin) {
    await reply(chatId, "⛔ यह action केवल authorized classroom admin के लिए है।");
    return;
  }
  const room = DEFAULT_ROOM;

  try {
    if (message.document) {
      const name = String(message.document.file_name || "").toLowerCase();
      if (name.endsWith(".json")) await previewRestoreDocument(message);
      else await previewCsvDocument(message);
      return;
    }
    const buttonText = message.text.trim();
    const buttonCommands = {
      "🏠 Home": "/start",
      "▶️ Next": "/next",
      "◀️ Previous": "/prev",
      "👁 Show Answer": "/answer",
      "🙈 Hide Answer": "/hide",
      "💾 Backup": "/backup",
      "📲 Start Group Quiz": "/quiz",
      "🛑 Quiz Stop": "/quizstop",
      "♻️ Restore": "/restore",
      "📄 CSV Help": "/csv",
      "📥 CSV Template": "/csvtemplate",
      "📊 Download Reports": "/downloadreport",
      "✨ Generate Questions": "/aigenerate",
      "🤖 AI Assistant – Chat": "/ai",
      "⬅️ Main Menu": "/mainmenu",
      "📂 Tools Menu": "/secondmenu",
      "🎓 Select Questions": "/select",
      "⬅️ Back": "/backselect"
    };
    const normalizedText = buttonCommands[buttonText] || buttonText;
    const [commandToken, ...rest] = normalizedText.split(/\s+/);
    const command = commandToken.split("@")[0].toLowerCase();
    const arg = rest.join(" ").trim();

    if (command === "/aigenerate") {
      aiChatSessions.delete(aiKey);
      aiGenerationFlows.delete(String(chatId));
      await showAiClassSelection(chatId);
      return;
    }
    if (command === "/select") {
      aiChatSessions.delete(aiKey);
      selectionSessions.delete(String(chatId));
      await showClassSelection(chatId, await db.getQuestions());
      return;
    }
    if (command === "/backselect") {
      const session = selectionSessions.get(String(chatId));
      const bank = await db.getQuestions();
      if (!session || session.stage === "class") {
        await showClassSelection(chatId, bank);
      } else if (session.stage === "subject") {
        await showClassSelection(chatId, bank);
      } else {
        await showSubjectSelection(chatId, bank, { cls: session.filter.cls });
      }
      return;
    }
    if (command === "/groupid") {
      if (!["group", "supergroup"].includes(message.chat.type)) {
        await reply(chatId, "यह command Telegram Group में भेजें।", secondKeyboard);
        return;
      }
      await reply(chatId, "🆔 इस Group का Chat ID: <code>" + escapeHtml(chatId) + "</code>\nइसे Render Environment में TELEGRAM_GROUP_CHAT_ID के रूप में सेट कर सकते हैं।", secondKeyboard);
      return;
    }

    if (command === "/secondmenu") {
      await reply(chatId, "📂 <b>Question Bank Menu</b>\nBackup, Restore और CSV tools चुनें।", secondKeyboard);
      return;
    }
    if (command === "/mainmenu") {
      await reply(chatId, "🏠 <b>Main Menu</b>\nClassroom controls चुनें।", mainKeyboard);
      return;
    }

    const selection = selectionSessions.get(String(chatId));
    if (selection && buttonText.startsWith("🏫 ")) {
      const cls = buttonText.slice(3);
      const bank = await db.getQuestions();
      if (!bank.some(q => String(q.cls) === cls)) throw new Error("यह Class अब Question Bank में नहीं है।");
      await showSubjectSelection(chatId, bank, { cls });
      return;
    }
    if (selection && buttonText.startsWith("📘 ")) {
      const subject = buttonText.slice(3);
      const bank = await db.getQuestions();
      if (!filterQuestionBank(bank, { cls: selection.filter.cls }).some(q => String(q.subject) === subject)) throw new Error("यह Subject चुनी गई Class में नहीं है।");
      await showChapterSelection(chatId, bank, { cls: selection.filter.cls, subject });
      return;
    }
    if (selection && buttonText.startsWith("📖 ")) {
      const chapter = buttonText.slice(3);
      const bank = await db.getQuestions();
      const filtered = filterQuestionBank(bank, { cls: selection.filter.cls, subject: selection.filter.subject, chapter });
      if (!filtered.length) throw new Error("इस Chapter में कोई question नहीं मिला।");
      const saved = await getState(room, bank);
      saved.questions = filtered;
      saved.filter = { ...selection.filter, chapter };
      saved.index = 0;
      saved.showAnswer = false;
      selectionSessions.delete(String(chatId));
      await publish(io, room, saved);
      await reply(chatId, "✅ <b>Chapter Selected!</b>\n" +
        "Class: " + escapeHtml(selection.filter.cls) + "\nSubject: " + escapeHtml(selection.filter.subject) +
        "\nChapter: " + escapeHtml(chapter) + "\nQuestions: <b>" + filtered.length +
        "</b>\nअब Next / Previous से सवाल चलाएँ।", mainKeyboard);
      return;
    }
    if (command === "/generate") {
      if (![ "private", "group", "supergroup" ].includes(message.chat.type)) return;
      const parts = arg.split("|").map(x => x.trim());
      if (parts.length < 3 || !parts[0] || !parts[1] || !parts[2]) {
        await reply(chatId, "✨ <b>OpenRouter AI Question Generator</b>\nइस format में command भेजें:\n<code>/generate Class 10 | Science | Electricity | 10 | medium | both</code>\n\nक्रम: Class | Subject | Chapter | Count (1-50) | Difficulty (easy/medium/hard) | Language (hi/en/both)\n\nअंतिम तीन optional हैं।");
        return;
      }
      const count = Math.max(1, Math.min(50, Number(parts[3]) || 10));
      const bankForAi = await db.getQuestions();
      if (hasExistingChapterQuestions(bankForAi, parts[0], parts[1], parts[2])) {
        await reply(chatId, "⏭️ इस Class / Subject / Chapter में पहले से questions मौजूद हैं। यह chapter skip किया गया; पुराने questions सुरक्षित हैं।", secondKeyboard);
        return;
      }
      const difficulty = ["easy","medium","hard"].includes((parts[4] || "medium").toLowerCase()) ? (parts[4] || "medium").toLowerCase() : "medium";
      const language = ["hi","en","both"].includes((parts[5] || "both").toLowerCase()) ? (parts[5] || "both").toLowerCase() : "both";
      await reply(chatId, "⏳ OpenRouter AI " + count + " questions generate कर रहा है...");
      const generated = await gemini.generateQuestions({ cls: parts[0], subject: parts[1], chapter: parts[2], count, difficulty, language });
      pendingAiGenerations.set(String(chatId), { questions: generated, cls: parts[0].trim(), subject: parts[1].trim(), chapter: parts[2].trim(), createdAt: Date.now() });
      await createAiPreview(chatId, generated, parts[0].trim(), parts[1].trim(), parts[2].trim());
      return;
    }

    if (command === "/quiz") {
      if (!["group", "supergroup"].includes(message.chat.type)) {
        await reply(chatId, "📝 Quiz शुरू करने के लिए Bot को अपनी Class Telegram Group में Admin बनाकर उस Group में /quiz भेजें।");
        return;
      }
      if (!db.isConfigured()) throw new Error("Quiz के लिए Supabase configuration जरूरी है।");
      await showQuizLanguagePrompt(chatId);
      return;
    }

    if (command === "/quizstop") {
      if (!["group", "supergroup"].includes(message.chat.type)) {
        await reply(chatId, "Quiz बंद करने के लिए Class Group में /quizstop भेजें।", mainKeyboard);
        return;
      }
      const run = activeQuizRuns.get(String(chatId));
      const activeQuiz = await db.getActiveTelegramQuiz(chatId);
      if (!run && !activeQuiz) {
        await reply(chatId, "अभी कोई active Quiz नहीं है।", mainKeyboard);        return;
      }
      if (run) {
        await finishQuizRun(chatId, room, run, true);
      } else {
        // If the in-memory run was lost (for example after a process restart),
        // stop the exact group room returned by the active quiz record.
        await db.stopTelegramQuiz(activeQuiz.room || (room + "_" + chatId));
        await db.stopTelegramQuizSession(chatId).catch(error => console.error("Quiz session cleanup:", error.message));
        await telegram("sendMessage", { chat_id: chatId, text: "⏹ <b>Quiz रोक दिया गया!</b>", parse_mode: "HTML", reply_markup: mainKeyboard });
      }
      return;
    }

    if (command === "/downloadreport") { const parts=arg.split("|").map(x=>x.trim()); await downloadPerformanceReport(chatId,{cls:parts[0]||"",subject:parts[1]||"",chapter:parts[2]||"",student:parts[3]||""}); return; }

    if (command === "/backup") {
      await backupCommand(chatId);
      return;
    }

    if (command === "/restore") {
      await reply(chatId, "♻️ Restore करने के लिए /backup से मिला JSON backup इसी chat में Document के रूप में भेजें। Preview देखकर Confirm/Cancel करें। Restore existing questions को delete नहीं करता।");
      return;
    }

    if (command === "/csvtemplate") {
      await sendCsvTemplate(chatId);
      return;
    }

    if (command === "/csv") {
      await reply(chatId,
        "📄 <b>CSV Import Format</b>\n\n" +
        "Excel में ये header रखें:\n" +
        "<code>cls,subject,chapter,hi,en,A,B,C,D,answer,explain</code>\n\n" +
        "हर row में एक question रखें। Answer में A/B/C/D या 0/1/2/3 लिखें। Hindi या English में से कम-से-कम एक question जरूरी है।\n\n" +
        "File को CSV UTF-8 (.csv) में save करके इसी chat में Document के रूप में भेजें। पहले preview आएगा, फिर Confirm/Cancel चुनें।\n" +
        "एक file में अधिकतम 1000 questions और 5 MB। पुराने questions सुरक्षित रहेंगे; exact duplicates skip होंगे।\n/csvtemplate से sample CSV डाउनलोड करें।"
      );
      return;
    }

    if (command === "/start" || command === "/help") {
      await reply(chatId,
        "🏫 <b>Smart Classroom Admin Bot</b>\n\n" +
        "/ai — ChatGPT जैसा AI Assistant शुरू करें\n/practice — Question Bank से random MCQ practice करें\n/aistop — AI Chat बंद करें\n/groupid — इस Telegram Group का ID देखें\n/status — classroom status\n/select — Class → Subject → Chapter चुनें\n/next — अगला सवाल\n/prev — पिछला सवाल\n/answer — उत्तर दिखाएँ\n/hide — उत्तर छिपाएँ\n" +
        "/list — questions की सूची\n/add — नया question जोड़ें\n/generate — OpenRouter AI से MCQ बनाएं\n/aigenerate — Button flow से Class → Subject → Chapter चुनकर MCQ बनाएं\n/csv — CSV import format\n/csvtemplate — sample CSV डाउनलोड करें\n/backup — JSON + CSV backup भेजें\n/downloadreport — Chapter-wise report डाउनलोड करें; optional: Class | Subject | Chapter | Student\n/restore — JSON backup restore करें\n/edit — question बदलें\n/delete ID — question हटाएँ\n" +
        "/setduration मिनट — Telegram Group Quiz की कुल अवधि\n/setquestions संख्या — Telegram Group Quiz में सवालों की संख्या\n/setptime सेकंड — Telegram Group Quiz में प्रति सवाल समय\n/quiz — Telegram Group में Quiz शुरू करें\n/quizstop — Telegram Group Quiz रोकें\n\n" +
        "<b>/add format:</b>\n<code>/add Class 8 | Science | Light | प्रकाश क्या है? | What is light? | A | B | C | D | B | Explanation</code>\n" +
        "<b>/edit format:</b>\n<code>/edit ID | Class 8 | Science | Light | ...same fields...</code>\n" +
        "<b>Quiz example:</b>\n<code>/setduration 30</code>\n<code>/setquestions 10</code>\n<code>/setptime 20</code>\n<code>/quiz</code>"
      );
      return;
    }

    const questions = await db.getQuestions();
    let state = await getState(room, questions);
    const activeQuestions = filterQuestionBank(questions, state.filter || {});
    state.questions = activeQuestions;

    if (command === "/status") {
      const q = activeQuestions[state.index];
      await reply(chatId, `🟢 <b>Room:</b> ${escapeHtml(room)}\n<b>Questions:</b> ${activeQuestions.length}\n<b>Current:</b> ${activeQuestions.length ? state.index + 1 : 0}/${activeQuestions.length}\n<b>Answer:</b> ${state.showAnswer ? "Visible" : "Hidden"}\n${q ? escapeHtml(q.hi || q.en) : "No question selected"}`);
      return;
    }

    if (command === "/list") {
      const lines = activeQuestions.slice(0, 30).map((q, i) => `${i + 1}. <code>${escapeHtml(q.id)}</code> — ${escapeHtml(q.cls)} / ${escapeHtml(q.subject)} — ${escapeHtml(q.hi || q.en).slice(0, 90)}`);
      await reply(chatId, lines.length ? lines.join("\n") : "Question Bank खाली है। /add से सवाल जोड़ें।");
      return;
    }

    if (command === "/add") {
      const question = parseQuestionFields(arg);
      question.id = `tg_${Date.now()}_${Math.floor(Math.random() * 1000)}`;
      await db.appendQuestions([question]);
      const updatedBank = await db.getQuestions();
      const updatedActive = filterQuestionBank(updatedBank, state.filter || {});
      state.questions = updatedActive;
      const addedIndex = updatedActive.findIndex(q => String(q.id) === String(question.id));
      if (addedIndex >= 0) state.index = addedIndex;
      else state.index = Math.max(0, Math.min(state.index, updatedActive.length - 1));
      state.showAnswer = false;
      await publish(io, room, state);
      await reply(chatId, `✅ Question add हो गया। ID: <code>${escapeHtml(question.id)}</code>`);
      return;
    }

    if (command === "/edit") {
      const separator = arg.indexOf("|");
      if (separator < 0) throw new Error("/edit ID | Class | Subject | Chapter | Hindi | English | A | B | C | D | Answer | Explanation");
      const id = arg.slice(0, separator).trim();
      const questionIndex = questions.findIndex(q => String(q.id) === id);
      if (questionIndex < 0) throw new Error("इस ID का question नहीं मिला। /list देखें।");
      questions[questionIndex] = { ...parseQuestionFields(arg.slice(separator + 1)), id };
      await db.saveQuestions([questions[questionIndex]]);
      const updatedBank = await db.getQuestions();
      state.questions = filterQuestionBank(updatedBank, state.filter || {});
      state.index = Math.max(0, Math.min(state.index, state.questions.length - 1));
      state.showAnswer = false;
      await publish(io, room, state);
      await reply(chatId, "✅ Question update हो गया।");
      return;
    }

    if (command === "/delete") {
      if (!arg) throw new Error("Usage: /delete QUESTION_ID");
      if (!questions.some(q => String(q.id) === arg)) throw new Error("इस ID का question नहीं मिला।");
      await db.deleteQuestions([arg]);
      const updatedBank = await db.getQuestions();
      state.questions = filterQuestionBank(updatedBank, state.filter || {});
      state.index = Math.max(0, Math.min(state.index, state.questions.length - 1));
      state.showAnswer = false;
      await publish(io, room, state);
      await reply(chatId, "🗑️ Question delete हो गया।");
      return;
    }

    if (["/next", "/prev", "/answer", "/hide"].includes(command)) {
      if (!activeQuestions.length) throw new Error("इस selection में कोई question नहीं है। 🎓 Select Questions से नया Chapter चुनें।");
      if (command === "/next") { state.index = Math.min(activeQuestions.length - 1, state.index + 1); state.showAnswer = false; }
      if (command === "/prev") { state.index = Math.max(0, state.index - 1); state.showAnswer = false; }
      if (command === "/answer") state.showAnswer = true;
      if (command === "/hide") state.showAnswer = false;
      state.questions = activeQuestions;
      await publish(io, room, state);
      const current = activeQuestions[state.index];
      const answerText = command === "/answer"
        ? `\n\n✅ <b>Correct Answer: ${["A", "B", "C", "D"][Number(current.answer)] || "—"}. ${escapeHtml(current.opts?.[Number(current.answer)] || "")}</b>${current.explain ? `\n💡 ${escapeHtml(current.explain)}` : ""}`
        : "";
      await reply(chatId, `✅ TV updated: ${state.index + 1}/${activeQuestions.length}\n${escapeHtml(current.hi || current.en)}${answerText}`);
      return;
    }

    if (command === "/setduration") {
      const minutes = Number(arg);
      if (!Number.isFinite(minutes) || minutes < 1 || minutes > 480) throw new Error("Usage: /setduration 1–480 (मिनट में)");
      state.telegramQuizDurationMinutes = minutes;
      await publish(io, room, state);
      await reply(chatId, `📲 Telegram Group Quiz की कुल अवधि सेट हो गई: ${minutes} मिनट`);
      return;
    }

    if (command === "/setptime") {
      const seconds = Number(arg);
      if (!Number.isFinite(seconds) || seconds < 5 || seconds > 300) throw new Error("Usage: /setptime 5–300 (प्रति सवाल सेकंड में)");
      state.telegramQuizTimePerQuestion = seconds;
      await publish(io, room, state);
      await reply(chatId, `📲 Telegram Group Quiz में प्रति सवाल समय: ${seconds} सेकंड`);
      return;
    }

    if (command === "/setquestions") {
      const count = Number(arg);
      if (!Number.isFinite(count) || count < 1 || count > 500) throw new Error("Usage: /setquestions 1–500");
      if (!questions.length) throw new Error("Question Bank खाली है। पहले /add करें।");
      if (count > questions.length) throw new Error(`बैंक में केवल ${questions.length} सवाल उपलब्ध हैं।`);
      state.telegramQuizQuestionCount = count;
      await publish(io, room, state);
      await reply(chatId, `📋 Telegram Group Quiz के लिए सवालों की संख्या सेट हो गई: ${count}`);
      return;
    }

    await reply(chatId, "Command समझ नहीं आया। /help भेजें।");
  } catch (error) {
    console.error("Telegram bot:", error.message);
    await reply(chatId, `⚠️ ${escapeHtml(error.message)}`);
  }
}

async function recoverActiveQuizRuns() {
  if (!db.isConfigured()) return;
  const sessions = await db.getActiveTelegramQuizSessions();
  for (const session of sessions || []) {
    const chatId = String(session.chat_id || "");
    const questions = Array.isArray(session.questions) ? session.questions : [];
    const index = Number(session.current_index || 0);
    if (!chatId || !session.room || !questions.length || index < 0 || index >= questions.length) {
      if (chatId) await db.stopTelegramQuizSession(chatId).catch(() => {});
      continue;
    }
    try {
      await db.stopTelegramQuiz(session.room);
      const settings = await getState(DEFAULT_ROOM, await db.getQuestions());
      let metadata = {};
      try {
        metadata = session.status && String(session.status).startsWith("{")
          ? JSON.parse(session.status)
          : {};
      } catch (error) {
        console.error("Quiz recovery metadata parse:", error.message);
      }
      const durationDeadline = Number(metadata.durationDeadline) || null;
      const run = {
        room: session.room, questions, index,
        quizIds: Array.isArray(metadata.quizIds) ? metadata.quizIds : [],
        timer: null, countdownTimer: null, revealTimer: null, durationTimer: null,
        stopped: false,
        language: ["hi", "en", "both"].includes(metadata.language) ? metadata.language : "both",
        quizTimePerQuestion: Number(metadata.quizTimePerQuestion || settings.telegramQuizTimePerQuestion || QUIZ_QUESTION_SECONDS),
        durationDeadline
      };
      activeQuizRuns.set(chatId, run);
      const remainingDuration = durationDeadline ? Math.max(0, durationDeadline - Date.now()) : 0;
      if (durationDeadline && remainingDuration <= 0) {
        await finishQuizRun(chatId, session.room, run, true);
        continue;
      }
      if (remainingDuration > 0) {
        run.durationTimer = setTimeout(() => {
          if (!run.stopped && activeQuizRuns.get(chatId) === run) {
            finishQuizRun(chatId, session.room, run, true).catch(error => console.error("Recovered quiz duration stop:", error.message));
          }
        }, remainingDuration);
      }
      await telegram("sendMessage", { chat_id: chatId, text: "🔄 <b>Bot restart के बाद Quiz फिर से शुरू हुआ है।</b> वर्तमान प्रश्न का timer फिर से शुरू होगा।", parse_mode: "HTML" });
      await showQuizStopKeyboard(chatId);
      await sendQuizQuestion(chatId, session.room, run);
      console.log("Recovered Telegram quiz:", chatId, "question", index + 1);
    } catch (error) { console.error("Quiz recovery failed for", chatId, error.message); }
  }
}

async function configureWebhook() {
  webhookConfigured = false;
  if (!BOT_TOKEN) return;
  const base = (process.env.PUBLIC_BASE_URL || "").replace(/\/$/, "");
  const secret = process.env.TELEGRAM_WEBHOOK_SECRET || "";
  if (!base || !secret) {
    console.warn("Telegram bot: set PUBLIC_BASE_URL and TELEGRAM_WEBHOOK_SECRET to register the webhook.");
    return;
  }
  await telegram("setWebhook", {
    url: `${base}/telegram/webhook`,
    secret_token: secret,
    allowed_updates: ["message", "callback_query"]
  });
  await telegram("setMyCommands", {
    commands: [
      { command: "start", description: "Open Smart Classroom bot" },
      { command: "ai", description: "Start conversational AI Assistant" },
      { command: "aistop", description: "Stop AI chat mode" },
      { command: "practice", description: "Start random MCQ practice from saved questions" },
      { command: "groupid", description: "Show this Telegram group's chat ID" },
      { command: "status", description: "Show classroom status" },
      { command: "select", description: "Select class, subject and chapter" },
      { command: "next", description: "Next question" },
      { command: "prev", description: "Previous question" },
      { command: "answer", description: "Show answer" },
      { command: "hide", description: "Hide answer" },
      { command: "list", description: "List questions" },
      { command: "add", description: "Add a question" },
      { command: "csv", description: "Preview and import CSV questions" },
      { command: "csvtemplate", description: "Download sample CSV template" },
      { command: "backup", description: "Export question bank JSON and CSV" },
      { command: "downloadreport", description: "Download chapter-wise reports and certificates" },
      { command: "generate", description: "Generate MCQs with OpenRouter AI AI" },
      { command: "quiz", description: "Start current question quiz in class group" },

      { command: "restore", description: "Restore questions from JSON backup" },
      { command: "edit", description: "Edit a question" },
      { command: "delete", description: "Delete a question" },
      { command: "setduration", description: "Set Telegram group quiz duration in minutes" },
      { command: "setquestions", description: "Set Telegram group quiz question count" },
      { command: "setptime", description: "Set Telegram group quiz seconds per question" },
      { command: "quizstop", description: "Stop the active Telegram group quiz" }
    ]
  });
  const webhookInfo = await telegram("getWebhookInfo");
  webhookConfigured = webhookInfo.url === `${base}/telegram/webhook`;
  if (!webhookConfigured) throw new Error("Telegram webhook URL verification failed.");
  console.log("Telegram webhook registered and verified.");
}

function isWebhookConfigured() {
  return webhookConfigured;
}

module.exports = { handleUpdate, configureWebhook, recoverActiveQuizRuns, isWebhookConfigured };