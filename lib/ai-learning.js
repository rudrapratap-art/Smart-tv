function buildRevisionPlan(attempts = []) {
  const chapters = new Map();
  for (const row of attempts) {
    const key = [row.class_name, row.subject, row.chapter].join("|");
    const item = chapters.get(key) || {
      class_name: row.class_name || "",
      subject: row.subject || "",
      chapter: row.chapter || "",
      tests: 0,
      questions: 0,
      correct: 0,
      last_attempt: row.created_at || null
    };
    item.tests += 1;
    item.questions += Number(row.total || 0);
    item.correct += Number(row.correct || 0);
    if (String(row.created_at || "") > String(item.last_attempt || "")) item.last_attempt = row.created_at;
    chapters.set(key, item);
  }
  return [...chapters.values()]
    .map(item => ({
      ...item,
      accuracy: Math.round(item.correct / Math.max(1, item.questions) * 100),
      needs_revision: item.questions > 0 && item.correct / Math.max(1, item.questions) < 0.7
    }))
    .sort((a, b) => a.accuracy - b.accuracy || b.tests - a.tests)
    .slice(0, 20);
}

function validateDoubtInput(input = {}) {
  const question = String(input.question || "").trim().slice(0, 1200);
  if (question.length < 5) throw new Error("अपना सवाल कम-से-कम 5 अक्षरों में लिखें।");
  return {
    question,
    cls: String(input.cls || "").trim().slice(0, 40),
    subject: String(input.subject || "").trim().slice(0, 60),
    chapter: String(input.chapter || "").trim().slice(0, 100),
    language: input.language === "en" ? "English" : "Hindi/Hinglish"
  };
}

function buildDoubtPrompt(input) {
  const context = [
    input.cls && "Class: " + input.cls,
    input.subject && "Subject: " + input.subject,
    input.chapter && "Chapter: " + input.chapter
  ].filter(Boolean).join("\n");
  return (context ? context + "\n" : "") +
    "Student language preference: " + input.language +
    "\nStudent doubt: " + input.question +
    "\nExplain step by step at school level. Include a simple example and a short recap.";
}

module.exports = { buildRevisionPlan, validateDoubtInput, buildDoubtPrompt };
