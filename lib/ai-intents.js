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
  const chapterMatch = latest.match(/chapter\s+(?!ka\b|koi\b|any\b|random\b)([a-z][a-z0-9 &'–-]{1,60})/i);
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

// Unicode-aware token boundaries; JavaScript \b is ASCII-oriented and unreliable for Devanagari.
function hasToken(value, alternatives) {
  const escaped = alternatives.map(item => item.replace(/[.*+?^$()|[\]\\]/g, "\\$&")).join("|");
  return new RegExp("(?:^|[^\\p{L}\\p{N}_])(?:" + escaped + ")(?:$|[^\\p{L}\\p{N}_])", "iu").test(value);
}

function detectGroupQuizCommand(text) {
  const value = String(text || "").toLowerCase()
    .normalize("NFKC")
    .replace(/[!?.,،؛:]+/g, " ")
    .replace(/\s+/g, " ").trim();
  if (!value) return "";

  const mentionsQuiz = /\b(?:group\s+)?quiz\b|क्विज़?|प्रश्नोत्तरी/iu.test(value);
  if (!mentionsQuiz) return "";

  const stopWords = ["stop", "stopp", "end", "close", "band", "bnd", "bnad", "rok", "roko", "ruko", "halt", "बंद", "बन्द", "रोक", "रुको", "समाप्त"];
  const startWords = ["start", "begin", "launch", "shuru", "chalu", "शुरू", "चालू", "आरंभ", "प्रारंभ"];
  const actionWords = ["kr", "kar", "kro", "karo", "do", "de", "kijiye", "करो", "कर", "दो", "दीजिए"];
  const negations = ["mat", "nahi", "nahin", "nhi", "not", "don't", "dont", "मत", "नहीं", "ना"];

  const hasStop = hasToken(value, stopWords);
  const hasStart = hasToken(value, startWords);
  const isNegated = hasToken(value, negations);
  const hasAction = hasToken(value, actionWords);

  if (hasStop && !isNegated && (hasAction || hasToken(value, ["stop", "end", "close", "बंद", "बन्द", "समाप्त"]))) return "stop";
  if (hasStart && !isNegated && (hasAction || hasToken(value, ["start", "begin", "launch"]))) return "start";
  return "";
}

function isPracticeNextRequest(text) {
  return /^(next|next question|agla|अगला|अगला सवाल|अगला प्रश्न|next mcq)$/i.test(String(text || "").trim());
}

module.exports = { parseRandomPracticeRequest, parseDirectGroupQuizRequest, detectGroupQuizCommand, isPracticeNextRequest };
