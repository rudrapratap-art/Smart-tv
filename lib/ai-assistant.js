const DEFAULT_MODEL = process.env.OPENROUTER_MODEL || "openrouter/free";

function parseJson(text) {
  const raw = String(text || "").trim().replace(/^\`\`\`(?:json)?/i, "").replace(/\`\`\`$/, "").trim();
  const start = raw.indexOf("{");
  const end = raw.lastIndexOf("}");
  if (start < 0 || end <= start) throw new Error("AI assistant ने valid response नहीं दिया।");
  return JSON.parse(raw.slice(start, end + 1));
}

async function request(messages, maxTokens = 1200) {
  const key = process.env.OPENROUTER_API_KEY;
  if (!key) throw new Error("OPENROUTER_API_KEY Render Environment में सेट नहीं है।");
  const response = await fetch("https://openrouter.ai/api/v1/chat/completions", {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      Authorization: "Bearer " + key,
      "HTTP-Referer": process.env.PUBLIC_BASE_URL || "https://smart-tv-117.onrender.com",
      "X-Title": "Smart Classroom AI Assistant"
    },
    body: JSON.stringify({
      model: DEFAULT_MODEL,
      messages,
      temperature: 0.25,
      max_tokens: maxTokens
    }),
    signal: AbortSignal.timeout(45000)
  });
  const data = await response.json().catch(() => ({}));
  if (!response.ok) {
    throw new Error("OpenRouter (" + response.status + "): " +
      (data?.error?.message || data?.message || "AI request failed"));
  }
  const text = data?.choices?.[0]?.message?.content;
  if (typeof text !== "string" || !text.trim()) throw new Error("AI response खाली मिला।");
  return text.trim();
}

const ROUTER_INSTRUCTIONS = `You are the intent router for a Telegram Smart Classroom assistant.
Read the latest user message and recent conversation. Return ONLY one JSON object with:
intent: one of general, database_stats, subject_stats, chapter_stats, list_chapters, search_questions, generate_questions
cls, subject, chapter, search: strings (empty if unknown)
count: integer 1-50 (default 10 when generating)
difficulty: easy, medium, hard (default medium)
language: hi, en, both (default both)
Rules:
- General study, engineering, science, maths, casual questions => general.
- Asking total question count / how many questions are saved => database_stats.
- Asking how many questions exist for a subject across classes => subject_stats.
- Asking how many questions exist for a class/subject/chapter => chapter_stats.
- Asking available syllabus chapters => list_chapters.
- Asking to find/search existing questions => search_questions.
- Asking to create/generate/make MCQs/questions => generate_questions.
- Resolve missing details from conversation context. Never invent class, subject or chapter.
- If generation lacks any of class, subject or chapter, keep missing fields empty.
- Never treat a request to explain a topic as a database action.
- No database writes are performed by this router.`;

async function classify({ text, history = [] }) {
  const raw = await request([
    { role: "system", content: ROUTER_INSTRUCTIONS },
    ...history.slice(-8).map(item => ({
      role: item.role === "assistant" ? "assistant" : "user",
      content: String(item.content || "").slice(0, 1500)
    })),
    { role: "user", content: String(text || "").slice(0, 1500) }
  ], 700);
  const result = parseJson(raw);
  const intents = new Set(["general", "database_stats", "subject_stats", "chapter_stats", "list_chapters", "search_questions", "generate_questions"]);
  return {
    intent: intents.has(result.intent) ? result.intent : "general",
    cls: String(result.cls || "").trim().slice(0, 40),
    subject: String(result.subject || "").trim().slice(0, 60),
    chapter: String(result.chapter || "").trim().slice(0, 100),
    search: String(result.search || "").trim().slice(0, 120),
    count: Math.max(1, Math.min(50, Number(result.count) || 10)),
    difficulty: ["easy", "medium", "hard"].includes(result.difficulty) ? result.difficulty : "medium",
    language: ["hi", "en", "both"].includes(result.language) ? result.language : "both"
  };
}

async function answerStudyQuestion({ text, history = [] }) {
  const raw = await request([
    {
      role: "system",
      content: "You are a helpful study tutor inside Smart Classroom Telegram bot. Answer accurately, clearly and at a student-friendly level. Default to Hindi/Hinglish when the user writes Hindi/Hinglish; answer in English when asked in English. For engineering topics, explain step by step with equations where useful. If uncertain, say so; do not invent facts. Keep the answer concise but complete. You cannot access or modify the Smart Classroom database."
    },
    ...history.slice(-8).map(item => ({
      role: item.role === "assistant" ? "assistant" : "user",
      content: String(item.content || "").slice(0, 1800)
    })),
    { role: "user", content: String(text || "").slice(0, 1800) }
  ], 1800);
  return raw.slice(0, 3800);
}

module.exports = { classify, answerStudyQuestion };
