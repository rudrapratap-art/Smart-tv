const PROVIDER_ORDER = (process.env.AI_PROVIDER_ORDER || "openrouter,freemodel,opencode,nvidia")
  .split(",").map(value => value.trim().toLowerCase()).filter(Boolean);

const PROVIDERS = {
  openrouter: {
    key: () => process.env.OPENROUTER_API_KEY,
    url: "https://openrouter.ai/api/v1/chat/completions",
    model: () => process.env.OPENROUTER_MODEL || "openrouter/free",
    headers: () => ({
      "HTTP-Referer": process.env.PUBLIC_BASE_URL || "https://smart-tv-117.onrender.com",
      "X-Title": "Smart Classroom AI Assistant"
    })
  },
  freemodel: {
    key: () => process.env.FREEMODEL_API_KEY,
    url: "https://freemodel.in/v1/chat/completions",
    model: () => process.env.FREEMODEL_MODEL || "deepseek-v4.1-flash-1017",
    headers: () => ({})
  },
  opencode: {
    key: () => process.env.OPENCODE_API_KEY,
    url: () => process.env.OPENCODE_API_URL || "https://opencode.ai/zen/go/v1/chat/completions",
    model: () => process.env.OPENCODE_MODEL || "deepseek-v4.1-flash",
    headers: () => ({})
  },
  nvidia: {
    key: () => process.env.NVIDIA_API_KEY,
    url: "https://integrate.api.nvidia.com/v1/chat/completions",
    model: () => process.env.NVIDIA_MODEL || "z-ai/glm-5.3-flash",
    headers: () => ({})
  }
};

function parseJson(text) {
  const fence = String.fromCharCode(96).repeat(3);
  const raw = String(text || "").trim()
    .replace(new RegExp("^" + fence + "(?:json)?", "i"), "")
    .replace(new RegExp(fence + "$"), "").trim();
  const start = raw.indexOf("{");
  const end = raw.lastIndexOf("}");
  if (start < 0 || end <= start) throw new Error("AI assistant ने valid response नहीं दिया।");
  return JSON.parse(raw.slice(start, end + 1));
}

function extractMessageText(message) {
  if (!message) return "";
  const content = message.content;
  if (typeof content === "string") return content.trim();
  if (Array.isArray(content)) {
    return content.map(part => {
      if (typeof part === "string") return part;
      if (part && typeof part.text === "string") return part.text;
      if (part && typeof part.content === "string") return part.content;
      return "";
    }).filter(Boolean).join("\n").trim();
  }
  if (typeof message.output_text === "string") return message.output_text.trim();
  return "";
}

function getConfiguredProviders() {
  return PROVIDER_ORDER.filter(name => {
    const provider = PROVIDERS[name];
    return provider && provider.key();
  });
}

async function request(messages, maxTokens = 1200, validate = value => value) {
  const providers = getConfiguredProviders();
  if (!providers.length) {
    throw new Error("कोई AI API key सेट नहीं है। Render Environment में OPENROUTER_API_KEY, FREEMODEL_API_KEY, OPENCODE_API_KEY या NVIDIA_API_KEY में से कम-से-कम एक सेट करें।");
  }

  const failures = [];
  for (const name of providers) {
    const provider = PROVIDERS[name];
    try {
      const response = await fetch(typeof provider.url === "function" ? provider.url() : provider.url, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Authorization: "Bearer " + provider.key(),
          ...provider.headers()
        },
        body: JSON.stringify({
          model: provider.model(),
          messages,
          temperature: 0.25,
          max_tokens: maxTokens,
          stream: false
        }),
        signal: AbortSignal.timeout(35000)
      });
      const data = await response.json().catch(() => ({}));
      if (!response.ok) {
        const detail = data?.error?.message || data?.message || response.statusText || "API request failed";
        throw new Error(name + " (" + response.status + "): " + String(detail).slice(0, 220));
      }
      const choice = data?.choices?.[0];
      const message = choice?.message || choice?.delta || {};
      const output = extractMessageText(message);
      if (!output) {
        const finishReason = choice?.finish_reason || "unknown";
        const detail = typeof message.refusal === "string" ? message.refusal : "empty response";
        throw new Error(name + ": " + detail.slice(0, 160) + " (finish_reason: " + finishReason + ")");
      }
      return validate(output);
    } catch (error) {
      failures.push(String(error?.message || error));
      console.warn("AI provider failed; trying next provider:", name, error?.message || error);
    }
  }
  throw new Error("सभी configured AI providers fail हुए: " + failures.join(" | ").slice(0, 900));
}

const ROUTER_INSTRUCTIONS = [
  "You are the intent router for a Telegram Smart Classroom assistant.",
  "Read the latest user message and recent conversation. Return ONLY one JSON object with:",
  "intent: one of general, database_stats, subject_stats, chapter_stats, list_chapters, search_questions, generate_questions",
  "cls, subject, chapter, search: strings (empty if unknown)",
  "count: integer 1-50 (default 10 when generating)",
  "difficulty: easy, medium, hard (default medium)",
  "language: hi, en, both (default both)",
  "Rules:",
  "- General study, engineering, science, maths, casual questions => general.",
  "- Asking total question count / how many questions are saved => database_stats.",
  "- Asking how many questions exist for a subject across classes => subject_stats.",
  "- Asking how many questions exist for a class/subject/chapter => chapter_stats.",
  "- Asking available syllabus chapters => list_chapters.",
  "- Asking to find/search existing questions => search_questions.",
  "- Asking to create/generate/make MCQs/questions => generate_questions.",
  "- Resolve missing details from conversation context. Never invent class, subject or chapter.",
  "- If generation lacks any of class, subject or chapter, keep missing fields empty.",
  "- Never treat a request to explain a topic as a database action.",
  "- No database writes are performed by this router."
].join("\n");

function isQuizCreationRequest(text) {
  const latest = String(text || "").trim().toLowerCase().normalize("NFKC");
  const mentionsQuiz = /\bquiz\b|क्विज़?|प्रश्नोत्तरी/u.test(latest);
  const creationVerb = /(?:^|[^\p{L}\p{N}_])(?:bna|bana|banao|bnao|bnado|bnad|banado|banaye|banai|taiyar|tayyar|create|make|generate|बना|बनाओ|बनाइए|तैयार|जनरेट)(?:$|[^\p{L}\p{N}_])/iu;
  return mentionsQuiz && creationVerb.test(latest);
}

async function classify({ text, history = [] }) {
  const latest = String(text || "").trim();
  const asksToCreateQuiz = isQuizCreationRequest(latest);
  const messages = [
    { role: "system", content: ROUTER_INSTRUCTIONS },
    ...history.slice(-8).map(item => ({
      role: item.role === "assistant" ? "assistant" : "user",
      content: String(item.content || "").slice(0, 1500)
    })),
    { role: "user", content: String(text || "").slice(0, 1500) }
  ];
  const result = await request(messages, 1400, parseJson);
  const intents = new Set(["general", "database_stats", "subject_stats", "chapter_stats", "list_chapters", "search_questions", "generate_questions"]);
  return {
    // A direct creation request is authoritative even if the model router
    // incorrectly labels it as a general chat message.
    intent: asksToCreateQuiz ? "generate_questions" : (intents.has(result.intent) ? result.intent : "general"),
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
      content: "You are a helpful study tutor inside Smart Classroom. Answer accurately, clearly and at a student-friendly level. Default to Hindi/Hinglish when the user writes Hindi/Hinglish; answer in English when asked in English. For engineering topics, explain step by step with equations where useful. If uncertain, say so; do not invent facts. Format every answer with standard Markdown: use short headings, paragraphs, numbered steps, bullet lists, bold key terms, and Markdown tables only when they genuinely help. Never print escaped Markdown markers such as \\*\\* or HTML entities such as &amp;; do not output raw HTML tags. Keep the answer complete and suitable for both a web page and Telegram; do not stop mid-sentence or leave an unfinished list. You do not independently execute database queries; however, the Smart Classroom application can retrieve saved Question Bank records and provide them to you for authorized admin requests. Never claim that the application cannot access its own Question Bank."
    },
    ...history.slice(-8).map(item => ({
      role: item.role === "assistant" ? "assistant" : "user",
      content: String(item.content || "").slice(0, 1800)
    })),
    { role: "user", content: String(text || "").slice(0, 1800) }
  ], 2400);
  return raw.slice(0, 9000);
}

module.exports = { classify, answerStudyQuestion, getConfiguredProviders, isQuizCreationRequest };
