function normalizeClass(value) {
  const match = String(value || "").match(/(?:class\s*)?(\d{1,2})(?:st|nd|rd|th)?/i) || String(value || "").match(/कक्षा\s*(\d{1,2})/);
  return match ? "Class " + Number(match[1]) : "";
}

function parseRandomPracticeRequest(text, history = []) {
  const latest = String(text || "").trim();
  const value = latest.toLowerCase();
  const asksForQuestion = /\b(random|any|mcq|question|questions|quiz|practice|ask me)\b|कोई भी|किसी भी|सवाल|प्रश्न|पूछो|पूछना|पुछो|पुछना/.test(value);
  const asksNotToGenerate = /\b(don'?t|do not|not)\s+generate\b|generate\s+(?:nahi|nahin|nhi|mat)|बनाना नहीं|generate नहीं/i.test(value);
  const asksToPractice = /\b(ask|ask me|quiz me|practice|give me|one question|random)\b|पूछो|पूछना|पुछो|पुछना|puchh?o|puchh?na|एक सवाल|एक प्रश्न|कोई भी सवाल|कोई भी प्रश्न/i.test(value);
  if (!asksForQuestion || (!asksToPractice && !asksNotToGenerate)) return null;

  const context = [...history.slice(-8).map(item => String(item.content || "")), latest].join("\n");
  const classMatch = context.match(/\b(?:class\s*)?(\d{1,2})(?:st|nd|rd|th)?\b/i) || context.match(/कक्षा\s*(\d{1,2})/);
  const cls = classMatch ? normalizeClass(classMatch[0]) : "";
  const subject = /science|विज्ञान/i.test(context) ? "Science" : "";
  const chapterMatch = latest.match(/\bchapter\s+(.+?)(?=\s+(?:ka|ki|ke)\s+\d{1,3}\s*(?:questions?|ques|mcqs?|प्रश्न|सवाल)|\s+(?:ka|ki|ke)\s+quiz\b|\s+\d{1,3}\s*(?:questions?|ques|mcqs?|प्रश्न|सवाल)|\s+quiz\b|\s+(?:in|with)\s+(?:english|hindi)\b|\s+(?:english|hindi)\b|$)/i);
  return { cls, subject, chapter: chapterMatch ? chapterMatch[1].trim() : "" };
}

function parseDirectGroupQuizRequest(text) {
  const latest = String(text || "").trim();
  if (detectGroupQuizCommand(latest) !== "start") return null;
  const classMatch = latest.match(/(?:\bclass\s*|कक्षा\s*)(\d{1,2})(?:st|nd|rd|th)?/i);
  const subject = /\bscience\b|विज्ञान/i.test(latest) ? "Science" : "";
  const chapterMatch = latest.match(/\bchapter\s+(.+?)(?=\s+(?:ka|ki|ke)\s+\d{1,3}\s*(?:questions?|ques|mcqs?|प्रश्न|सवाल)|\s+(?:ka|ki|ke)\s+quiz\b|\s+\d{1,3}\s*(?:questions?|ques|mcqs?|प्रश्न|सवाल)|\s+quiz\b|\s+(?:in|with)\s+(?:english|hindi)\b|\s+(?:english|hindi)\b|$)/i);
  const langText = latest.toLowerCase();
  let language = "both";
  const asksHindi = /hindi|हिंदी|हिन्दी/.test(langText);
  const asksEnglish = /english|अंग्रेजी|इंग्लिश/.test(langText);
  if (asksEnglish && !asksHindi) language = "en";
  else if (asksHindi && !asksEnglish) language = "hi";
  const countMatch = latest.match(/(?:^|\D)(\d{1,3})\s*(?:questions?|ques|mcqs?|प्रश्न(?:ों)?|सवाल(?:ों)?)/i);
  const timeContext = /per\s*question|each\s*question|every\s*question|har\s*(?:ek\s*)?(?:question|ques|sawal|prashn)|प्रति\s*(?:प्रश्न|सवाल)|हर\s*(?:एक\s*)?(?:प्रश्न|सवाल)/i.test(latest);
  const timeMatch = timeContext
    ? latest.match(/(?:^|\D)(\d{1,3})\s*(?:seconds?|secs?|sec|सेकंड|सेकेण्ड)/i)
    : null;
  const durationContext = /total\s*(?:quiz\s*)?duration|quiz\s*(?:duration|time)|overall\s*time|kul\s*(?:samay|time|duration)|कुल\s*(?:समय|अवधि)/i.test(latest);
  const durationMatch = durationContext
    ? latest.match(/(?:^|\D)(\d{1,3})\s*(?:minutes?|mins?|min|मिनट)/i)
    : null;
  return {
    cls: classMatch ? "Class " + Number(classMatch[1]) : "",
    subject,
    chapter: chapterMatch ? chapterMatch[1].trim().replace(/[.?!]+$/, "") : "",
    language,
    count: countMatch ? Number(countMatch[1]) : null,
    timePerQuestion: timeMatch ? Number(timeMatch[1]) : null,
    durationMinutes: durationMatch ? Number(durationMatch[1]) : null
  };
}

function detectGroupQuizCommand(text) {
  const value = String(text || "")
    .toLowerCase()
    .replace(/[!?.,]/g, " ")
    .replace(/\s+/g, " ")
    .trim();

  // Match common Roman-Hindi spellings/typos and flexible word order.
  // Keep stop detection ahead of start detection so "quiz start mat karo"
  // is not accidentally interpreted as a start request.
  const stopVerb = "(?:stop|stopp|end|close|band|bnd|bnad|rok|roko|ruko|halt|बंद|बन्द|रोक|रुको)";
  const stopAction = new RegExp(
    "(?:\\b" + stopVerb + "\\b.{0,35}\\b(?:group\\s+)?quiz\\b)" +
    "|(?:\\b(?:group\\s+)?quiz\\b.{0,35}\\b(?:ko\\s+)?" + stopVerb + "\\b)" +
    "|(?:\\bquiz\\b.{0,25}\\b(?:ko\\s+)?(?:band|bnd|bnad|rok|stop)\\b.{0,20}\\b(?:kr|kar|kro|karo|do|de)\\b)",
    "i"
  );
  const start = /\b(start|begin|launch)\b.{0,30}\b(group )?quiz\b|\b(group )?quiz\b.{0,30}\b(start|shuru|chalu)\b|\bquiz\s+start\b|\bstart\s+quiz\b|quiz (shuru|chalu) (karo|karo na)?|quiz (शुरू|चालू)|quiz start (kr|kar|kro|karo)|quiz shuru (kr|kar|kro|karo)/i;
  if (stopAction.test(value)) return "stop";
  if (start.test(value)) return "start";
  return "";
}

function isPracticeNextRequest(text) {
  return /^(next|next question|agla|अगला|अगला सवाल|अगला प्रश्न|next mcq)$/i.test(String(text || "").trim());
}

module.exports = { parseRandomPracticeRequest, parseDirectGroupQuizRequest, detectGroupQuizCommand, isPracticeNextRequest };
