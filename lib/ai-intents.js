function extractClassFromText(value) {
  const text = String(value || "");
  const patterns = [
    /(?:^|[^\p{L}\p{N}_])class\s*(\d{1,2})\s*(?:st|nd|rd|th)?(?=$|[^\p{L}\p{N}_])/giu,
    /(?:^|[^\p{L}\p{N}_])(\d{1,2})\s*(?:st|nd|rd|th)(?:\s*class)?(?=$|[^\p{L}\p{N}_])/giu,
    /कक्षा\s*(\d{1,2})/gu
  ];
  let latest = null;
  for (const pattern of patterns) {
    for (const match of text.matchAll(pattern)) {
      const candidate = { index: match.index ?? 0, number: Number(match[1]) };
      if (candidate.number >= 1 && candidate.number <= 12 && (!latest || candidate.index > latest.index)) latest = candidate;
    }
  }
  return latest ? "Class " + latest.number : "";
}

function normalizeClass(value) {
  return extractClassFromText(value) || "";
}

function isPracticeChapterChangeRequest(text) {
  const value = String(text || "").toLowerCase().normalize("NFKC").trim();
  return /(?:\b(?:another|other|different|next)\s+chapter\b|\bchapter\s+(?:change|badlo|batao)\b|\b(?:koi|koi\s+aur|dusre|doosre|alag)\s+chapter\b|\bchapter\s+se\s+(?:question|sawal|mcq)\b|(?:दूसरे|दुसरे|अलग|कोई\s+और)\s+अध्याय|अगले\s+अध्याय)/iu.test(value);
}

function parseRandomPracticeRequest(text, history = []) {
  const latest = String(text || "").trim();
  const value = latest.toLowerCase();
  const changeChapter = isPracticeChapterChangeRequest(latest);
  const asksForQuestion = /\b(random|any|mcq|question|questions|quiz|practice|ask me)\b|कोई भी|किसी भी|सवाल|प्रश्न|पूछो|पूछना|पुछो|पुछना/.test(value);
  const asksNotToGenerate = /\b(don'?t|do not|not)\s+generate\b|generate\s+(?:nahi|nahin|nhi|mat)|बनाना नहीं|generate नहीं/i.test(value);
  const asksToPractice = /\b(ask|ask me|quiz me|practice|give me|one question|random)\b|पूछो|पूछना|पुछो|पुछना|puchh?o|puchh?na|एक सवाल|एक प्रश्न|कोई भी सवाल|कोई भी प्रश्न/i.test(value);
  if (changeChapter) {
    const context = [...history.slice(-8).map(item => String(item.content || "")), latest].join("\n");
    const cls = extractClassFromText(context);
    return {
      cls,
      subject: /science|विज्ञान/i.test(context) ? "Science" : "",
      chapter: "",
      changeChapter: true
    };
  }
  if (!asksForQuestion || (!asksToPractice && !asksNotToGenerate)) return null;

  const context = [...history.slice(-8).map(item => String(item.content || "")), latest].join("\n");
  const cls = extractClassFromText(context);
  const subject = /science|विज्ञान/i.test(context) ? "Science" : "";
  const chapterMatch = latest.match(/chapter\s+(?!ka\b|koi\b|any\b|random\b)([a-z][a-z0-9 &'–-]{1,60})/i);
  return { cls, subject, chapter: chapterMatch ? chapterMatch[1].trim() : "" };
}


function parsePracticeContextUpdate(text) {
  const value = String(text || "").trim().normalize("NFKC");
  const classOnly = /^(?:class\s*)?\d{1,2}\s*(?:st|nd|rd|th)?(?:\s*class)?$/i.test(value)
    || /^कक्षा\s*\d{1,2}$/.test(value);
  if (!classOnly) return null;
  const cls = extractClassFromText(value);
  return cls ? { cls } : null;
}

function parseDirectGroupQuizRequest(text) {
  const latest = String(text || "").trim();
  if (detectGroupQuizCommand(latest) !== "start") return null;
  const cls = extractClassFromText(latest);
  const subjectMatch = latest.match(/\b(social\s+science|sst|science)\b|विज्ञान/i);
  const subject = subjectMatch
    ? (/social|sst/i.test(subjectMatch[0]) ? "Social Science" : "Science")
    : "";
  const chapterMatch = latest.match(/\bchapter\s+(.+?)(?=\s+(?:ka|ki|ke)\s+\d{1,3}\s*(?:questions?|ques|mcqs?|प्रश्न|सवाल)|\s+(?:ka|ki|ke)\s+quiz\b|\s+\d{1,3}\s*(?:questions?|ques|mcqs?|प्रश्न|सवाल)|\s+quiz\b|\s+(?:in|with)\s+(?:english|hindi)\b|\s+(?:english|hindi)\b|$)/i);
  let chapter = chapterMatch ? chapterMatch[1].trim().replace(/[.?!]+$/, "") : "";
  // Also accept natural commands that omit the word "chapter", e.g.
  // "Class 10 Science Chemical Reactions and Equations quiz start".
  if (!chapter && subjectMatch) {
    let tail = latest.slice(subjectMatch.index + subjectMatch[0].length);
    tail = tail
      .replace(/\b(?:group\s+)?quiz\b[\s\S]*$/i, "")
      .replace(/\b(?:\d{1,3})\s*(?:questions?|ques|mcqs?|प्रश्न(?:ों)?|सवाल(?:ों)?)[\s\S]*$/i, "")
      .replace(/\b(?:in|with)\s+(?:english|hindi)\b[\s\S]*$/i, "")
      .replace(/\b(?:english|hindi)\b[\s\S]*$/i, "")
      .replace(/\b(?:start|begin|launch|shuru|chalu)\b[\s\S]*$/i, "")
      .replace(/\b(?:ka|ki|ke)\s*$/i, "")
      .trim();
    if (tail.length >= 2 && tail.length <= 100 && !/^(?:quiz|start|begin|launch)$/i.test(tail)) chapter = tail;
  }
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
    cls,
    subject,
    chapter,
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

  const stopWords = ["stop", "stopp", "end", "close", "band", "bnd", "rok", "roko", "ruko", "halt", "बंद", "बन्द", "रोक", "रुको", "समाप्त"];
  const startWords = ["start", "begin", "launch", "shuru", "chalu", "शुरू", "चालू", "आरंभ", "प्रारंभ"];
  const actionWords = ["kr", "kar", "kro", "karo", "do", "de", "kijiye", "करो", "कर", "दो", "दीजिए"];
  const negations = ["mat", "nahi", "nahin", "nhi", "not", "don't", "dont", "मत", "नहीं", "ना"];

  const hasStop = hasToken(value, stopWords);
  const hasStart = hasToken(value, startWords);
  const isNegated = hasToken(value, negations);
  const hasAction = hasToken(value, actionWords);

  // Once a message explicitly mentions a quiz, a standalone action word is
  // an unambiguous command too (e.g. "quiz band" / "quiz shuru").
  if (hasStop && !isNegated) return "stop";
  if (hasStart && !isNegated) return "start";
  return "";
}


function parseQuestionLookupRequest(text, history = []) {
  const latest = String(text || "").trim();
  const context = [...history.slice(-6).map(item => String(item.content || "")), latest].join("\n");
  const mentionsQuestion = /question|ques\b|mcq|प्रश्न|सवाल/i.test(latest);
  const asksCount = /how many|kitne|kitna|कितने|कितनी|संख्या|count|total/i.test(latest);
  if (!mentionsQuestion || asksCount) return null;
  const numberMatch = latest.match(/(?:question|ques|प्रश्न|सवाल)\s*(?:number|no\.?|#|नंबर)?\s*(\d{1,3})/i)
    || latest.match(/(?:^|\D)(\d{1,3})\s*(?:question|questions|ques|mcq|प्रश्न|सवाल)/i);
  const ordinal = /first|1st|pehla|pahla|पहला|पहली|प्रथम/i.test(latest) ? 1
    : /second|2nd|dusra|दूसरा|दूसरी|द्वितीय/i.test(latest) ? 2 : null;
  const questionNumber = numberMatch ? Number(numberMatch[1]) : ordinal;
  if (!questionNumber || questionNumber < 1 || questionNumber > 500) return null;
  const cls = extractClassFromText(context);
  const subjectMatch = context.match(/\b(science|sci|maths?|mathematics|english|social\s+science|sst|hindi)\b|विज्ञान|गणित|अंग्रेज़ी|अंग्रेजी|हिंदी|हिन्दी/i);
  let subject = "";
  if (subjectMatch) {
    const value = subjectMatch[0].toLowerCase().replace(/\s+/g, " ");
    subject = /science|sci|विज्ञान/.test(value) ? "Science"
      : /math|गणित/.test(value) ? "Maths"
      : /english|अंग्रेज/.test(value) ? "English"
      : /social|sst/.test(value) ? "Social Science" : "Hindi";
  }
  return { intent: "get_question", cls, subject, questionNumber };
}

function isPracticeNextRequest(text) {
  return /^(next|next question|agla|अगला|अगला सवाल|अगला प्रश्न|next mcq)$/i.test(String(text || "").trim());
}

module.exports = { extractClassFromText, parsePracticeContextUpdate, isPracticeChapterChangeRequest, parseRandomPracticeRequest, parseDirectGroupQuizRequest, detectGroupQuizCommand, isPracticeNextRequest, parseQuestionLookupRequest };