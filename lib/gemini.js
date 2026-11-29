function extractJson(text) {
  const cleaned = String(text || "").replace(/^```(?:json)?/i, "").replace(/```$/i, "").trim();
  const first = cleaned.indexOf("{");
  const last = cleaned.lastIndexOf("}");
  if (first < 0 || last <= first) throw new Error("AI ने valid JSON नहीं दिया।");
  return JSON.parse(cleaned.slice(first, last + 1));
}

async function generateQuestions({ cls, subject, chapter, count = 10, difficulty = "medium", language = "both" }) {
  const key = process.env.OPENROUTER_API_KEY;
  if (!key) throw new Error("OPENROUTER_API_KEY Render Environment में सेट नहीं है।");
  const n = Math.max(1, Math.min(50, Number(count) || 10));
  const lang = language === "hi" ? "Hindi only" : language === "en" ? "English only" : "Hindi and English";
  const optionLanguageRule = language === "both"
    ? "Write every option as Hindi text followed by its English translation in parentheses, e.g. पानी (Water)."
    : "Write all four options only in the requested language.";
  const prompt = "Create exactly " + n + " original school-level MCQs for Class " + cls + ", subject " + subject + ", chapter " + chapter + ". Difficulty: " + difficulty + ". Language: " + lang + ". Return only a JSON object with a questions array. Each item must contain hi (Hindi question or empty string), en (English question or empty string), opts (exactly four distinct options), answer (integer 0-3), and explain (short explanation). " + optionLanguageRule + " Ensure the requested question language fields are populated, one unambiguous correct answer exists, avoid duplicate questions and options, and keep Hindi and English aligned when both are requested.";
  const schema = {
    type: "object",
    properties: {
      questions: { type: "array", items: {
        type: "object",
        properties: { hi: { type: "string" }, en: { type: "string" }, opts: { type: "array", items: { type: "string" }, minItems: 4, maxItems: 4 }, answer: { type: "integer", minimum: 0, maximum: 3 }, explain: { type: "string" } },
        required: ["hi", "en", "opts", "answer", "explain"],
        additionalProperties: false
      } }
    },
    required: ["questions"],
    additionalProperties: false
  };

  let data;
  let lastError;
  const model = process.env.OPENROUTER_MODEL || "openrouter/free";
  for (let attempt = 1; attempt <= 2; attempt++) {
    try {
      const response = await fetch("https://openrouter.ai/api/v1/chat/completions", {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          "Authorization": "Bearer " + key,
          "HTTP-Referer": process.env.PUBLIC_BASE_URL || "https://smart-tv-117.onrender.com",
          "X-Title": "Smart Classroom"
        },
        body: JSON.stringify({
          model,
          messages: [{ role: "user", content: prompt }],
          response_format: {
            type: "json_schema",
            json_schema: { name: "classroom_questions", strict: true, schema }
          },
          provider: { require_parameters: true },
          temperature: 0.35,
          max_tokens: 12000
        })
      });
      data = await response.json().catch(() => ({}));
      if (response.ok) break;
      const message = data?.error?.message || data?.message || "OpenRouter API request failed";
      lastError = new Error("OpenRouter (" + response.status + "): " + message);
      const retryable = [429, 500, 502, 503, 504].includes(response.status);
      if (!retryable || attempt === 2) throw lastError;
    } catch (error) {
      lastError = error;
      if (attempt === 2 || !/429|500|502|503|504|timeout|temporar|rate limit/i.test(String(error?.message || ""))) throw error;
    }
    await new Promise(resolve => setTimeout(resolve, attempt * 1200));
  }

  const raw = data?.choices?.[0]?.message?.content;
  if (typeof raw !== "string" || !raw.trim()) {
    const reason = data?.choices?.[0]?.finish_reason;
    throw lastError || new Error("OpenRouter response में text output नहीं मिला" + (reason ? " (finish_reason: " + reason + ")" : "") + ".");
  }
  const parsed = extractJson(raw);
  if (!Array.isArray(parsed.questions)) throw new Error("AI response में questions नहीं मिले।");
  const questions = parsed.questions.slice(0, n).map((q, i) => {
    const hi = String(q.hi || "").trim();
    const en = String(q.en || "").trim();
    const opts = Array.isArray(q.opts) ? q.opts.map(v => String(v || "").trim()) : [];
    const answer = Number(q.answer);
    const languageValid = language === "both" ? Boolean(hi && en) : language === "hi" ? Boolean(hi) : Boolean(en);
    if (!languageValid || opts.length !== 4 || opts.some(v => !v) || new Set(opts.map(v => v.toLocaleLowerCase())).size !== 4 || !Number.isInteger(answer) || answer < 0 || answer > 3) {
      throw new Error("Generated question " + (i + 1) + " का format या language गलत है। फिर Generate करें।");
    }
    return { id: "ai_" + Date.now() + "_" + i + "_" + Math.floor(Math.random()*10000), cls, subject, chapter, hi, en, opts, answer, explain: String(q.explain || "") };
  });
  if (questions.length !== n) throw new Error("AI ने " + questions.length + "/" + n + " सवाल दिए। फिर कोशिश करें।");
  const fingerprints = questions.map(q => [q.hi, q.en].map(value => value.toLocaleLowerCase().replace(/[^\\p{L}\\p{N}]+/gu, " ").trim()).join("|"));
  if (new Set(fingerprints).size !== fingerprints.length) {
    throw new Error("AI ने duplicate questions दिए हैं। Duplicate हटाने के लिए फिर Generate करें।");
  }
  return questions;
}

module.exports = { generateQuestions };