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

  const total = Math.max(1, Math.min(50, Number(count) || 10));
  const lang = language === "hi" ? "Hindi only" : language === "en" ? "English only" : "Hindi and English";
  const optionLanguageRule = language === "both"
    ? "Write every option as Hindi text followed by its English translation in parentheses, e.g. पानी (Water)."
    : "Write all four options only in the requested language.";
  const schema = {
    type: "object",
    properties: {
      questions: {
        type: "array",
        items: {
          type: "object",
          properties: {
            hi: { type: "string" },
            en: { type: "string" },
            opts: { type: "array", items: { type: "string" }, minItems: 4, maxItems: 4 },
            answer: { type: "integer", minimum: 0, maximum: 3 },
            explain: { type: "string" }
          },
          required: ["hi", "en", "opts", "answer", "explain"],
          additionalProperties: false
        }
      }
    },
    required: ["questions"],
    additionalProperties: false
  };

  const model = process.env.OPENROUTER_MODEL || "openrouter/free";
  const allQuestions = [];
  const seen = new Set();
  const batchSize = 5;

  async function generateBatch(batchCount, batchNumber) {
    const prompt = "Create exactly " + batchCount + " original school-level MCQs for Class " + cls +
      ", subject " + subject + ", chapter " + chapter + ". Difficulty: " + difficulty +
      ". Language: " + lang + ". Return ONLY one valid JSON object with a questions array. " +
      "Each item must contain hi (Hindi question or empty string), en (English question or empty string), " +
      "opts (exactly four distinct options), answer (integer 0-3), and explain (short explanation). " +
      optionLanguageRule +
      " Ensure requested language fields are populated, one unambiguous correct answer exists, " +
      "avoid duplicate questions, keep Hindi and English aligned, and do not add markdown or text outside JSON. " +
      "This is batch " + batchNumber + "; return exactly " + batchCount + " questions.";

    let lastError;
    for (let attempt = 1; attempt <= 3; attempt++) {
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
            temperature: 0.25,
            max_tokens: 6000
          })
        });

        const data = await response.json().catch(() => ({}));
        if (!response.ok) {
          const message = data?.error?.message || data?.message || "OpenRouter API request failed";
          const apiError = new Error("OpenRouter (" + response.status + "): " + message);
          if (![429, 500, 502, 503, 504].includes(response.status) || attempt === 3) throw apiError;
          lastError = apiError;
        } else {
          const raw = data?.choices?.[0]?.message?.content;
          const finishReason = data?.choices?.[0]?.finish_reason;
          if (typeof raw !== "string" || !raw.trim()) {
            throw new Error("AI batch " + batchNumber + " में output नहीं मिला" +
              (finishReason ? " (finish_reason: " + finishReason + ")" : "") + "।");
          }
          let parsed;
          try {
            parsed = extractJson(raw);
          } catch (parseError) {
            const detail = finishReason === "length"
              ? "AI response limit पर कट गया।"
              : "AI ने invalid JSON दिया: " + parseError.message;
            throw new Error(detail);
          }
          if (!Array.isArray(parsed.questions) || parsed.questions.length !== batchCount) {
            throw new Error("AI ने batch " + batchNumber + " में " +
              (Array.isArray(parsed.questions) ? parsed.questions.length : 0) +
              "/" + batchCount + " questions दिए।");
          }
          return parsed.questions;
        }
      } catch (error) {
        lastError = error;
        const retryable = /429|500|502|503|504|timeout|temporar|rate limit|invalid JSON|response limit|output नहीं मिला|questions दिए/i
          .test(String(error?.message || ""));
        if (!retryable || attempt === 3) throw error;
      }
      await new Promise(resolve => setTimeout(resolve, attempt * 1500));
    }
    throw lastError || new Error("AI question batch generate नहीं हो पाया।");
  }

  for (let offset = 0, batchNumber = 1; offset < total; offset += batchSize, batchNumber++) {
    const currentBatchSize = Math.min(batchSize, total - offset);
    const generated = await generateBatch(currentBatchSize, batchNumber);
    for (let i = 0; i < generated.length; i++) {
      const q = generated[i] || {};
      const hi = String(q.hi || "").trim();
      const en = String(q.en || "").trim();
      const opts = Array.isArray(q.opts) ? q.opts.map(v => String(v ?? "").trim()) : [];
      const answer = Number(q.answer);
      const languageValid = language === "both" ? Boolean(hi && en) : language === "hi" ? Boolean(hi) : Boolean(en);
      if (!languageValid || opts.length !== 4 || opts.some(v => !v) ||
          new Set(opts.map(v => v.toLocaleLowerCase())).size !== 4 ||
          !Number.isInteger(answer) || answer < 0 || answer > 3) {
        throw new Error("Generated question " + (offset + i + 1) +
          " का format या language गलत है। केवल उसी batch को फिर Generate करें।");
      }

      const fingerprint = [hi, en].map(value =>
        value.toLocaleLowerCase().replace(/[^\p{L}\p{N}]+/gu, " ").trim()
      ).join("|");
      if (seen.has(fingerprint)) {
        throw new Error("AI ने duplicate question दिया (question " + (offset + i + 1) +
          ")। फिर Generate करें।");
      }
      seen.add(fingerprint);
      allQuestions.push({
        id: "ai_" + Date.now() + "_" + (offset + i) + "_" + Math.floor(Math.random() * 10000),
        cls, subject, chapter, hi, en, opts, answer, explain: String(q.explain || "").trim()
      });
    }

    // Small pause reduces bursts against free OpenRouter providers.
    if (offset + currentBatchSize < total) {
      await new Promise(resolve => setTimeout(resolve, 700));
    }
  }

  if (allQuestions.length !== total) {
    throw new Error("AI ने " + allQuestions.length + "/" + total + " सवाल दिए। फिर कोशिश करें।");
  }
  return allQuestions;
}
module.exports = { generateQuestions };