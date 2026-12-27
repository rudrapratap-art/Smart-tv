const test = require("node:test");
const assert = require("node:assert/strict");
const { parseRandomPracticeRequest, parseDirectGroupQuizRequest, detectGroupQuizCommand, isPracticeNextRequest, parseQuestionLookupRequest, isPracticeChapterChangeRequest } = require("../lib/ai-intents");

test("recognizes random Class 10 Science practice without generating questions", () => {
  assert.deepEqual(parseRandomPracticeRequest("10th science ka ek random MCQ do"), {
    cls: "Class 10", subject: "Science", chapter: ""
  });
});

test("recognizes spaced ordinal class formats and uses the latest class in context", () => {
  assert.deepEqual(parseRandomPracticeRequest("10 th science ka ek random MCQ do"), {
    cls: "Class 10", subject: "Science", chapter: ""
  });
  assert.deepEqual(parseRandomPracticeRequest("Class 10 science ka question pucho", [
    { role: "user", content: "Class 6 Science ka question pucho" }
  ]), { cls: "Class 10", subject: "Science", chapter: "" });
});

test("parses a class-only follow-up for an active practice session", () => {
  const { parsePracticeContextUpdate } = require("../lib/ai-intents");
  assert.deepEqual(parsePracticeContextUpdate("Class 10"), { cls: "Class 10" });
  assert.deepEqual(parsePracticeContextUpdate("10 th"), { cls: "Class 10" });
  assert.deepEqual(parsePracticeContextUpdate("कक्षा 9"), { cls: "Class 9" });
  assert.equal(parsePracticeContextUpdate("Class 10 Science"), null);
});

test("uses recent context for any-chapter Science practice", () => {
  assert.deepEqual(parseRandomPracticeRequest("Science ka koi bhi chapter ka koi bhi question puchho", [
    { role: "user", content: "Class 10 Science" }
  ]), { cls: "Class 10", subject: "Science", chapter: "" });
});

test("recognizes a clarification that explicitly says not to generate", () => {
  assert.deepEqual(parseRandomPracticeRequest("Generate nhi karna hai ek question puchho", [
    { role: "user", content: "10th science ka ek random MCQ do" }
  ]), { cls: "Class 10", subject: "Science", chapter: "" });
});

test("detects AI group quiz start and stop requests", () => {
  assert.equal(detectGroupQuizCommand("Class 10 Science group quiz start karo"), "start");
  assert.equal(detectGroupQuizCommand("group quiz stop karo"), "stop");
  assert.equal(detectGroupQuizCommand("Electricity chapter samjhao"), "");
});

test("recognizes next-question requests", () => {
  assert.equal(isPracticeNextRequest("Next question"), true);
  assert.equal(isPracticeNextRequest("अगला सवाल"), true);
  assert.equal(isPracticeNextRequest("Class 10 Science"), false);
});

test("parses direct group quiz settings for the confirmation preview", () => {
  assert.deepEqual(parseDirectGroupQuizRequest(
    "Class 10 Science chapter Chemical Reactions and Equations ka 25 questions ka quiz start karo, Hindi aur English mein, har question 30 seconds"
  ), {
    cls: "Class 10",
    subject: "Science",
    chapter: "Chemical Reactions and Equations",
    language: "both",
    count: 25,
    timePerQuestion: 30,
    durationMinutes: null
  });
});

test("keeps default quiz settings when count and timer are omitted", () => {
  const parsed = parseDirectGroupQuizRequest("Class 10 Science chapter Electricity quiz start karo English mein");
  assert.equal(parsed.count, null);
  assert.equal(parsed.timePerQuestion, null);
  assert.equal(parsed.language, "en");
});

test("stop request still takes precedence over quiz creation wording", () => {
  assert.equal(detectGroupQuizCommand("Quiz bnad kr do"), "");
  assert.equal(detectGroupQuizCommand("Quiz bana do"), "");
  assert.equal(detectGroupQuizCommand("quiz band kr do"), "stop");
});


test("parses a numbered saved-question lookup in Hinglish", () => {
  assert.deepEqual(parseQuestionLookupRequest("Class 6 ke science subject ka 1 question kya hai"), {
    intent: "get_question", cls: "Class 6", subject: "Science", questionNumber: 1
  });
});
test("parses a numbered lookup with question before number", () => {
  assert.deepEqual(parseQuestionLookupRequest("Class 6 Science question number 1 dikhao"), {
    intent: "get_question", cls: "Class 6", subject: "Science", questionNumber: 1
  });
});
test("uses recent context for a follow-up question lookup", () => {
  assert.deepEqual(parseQuestionLookupRequest("first question dikhao", [
    { role: "user", content: "Class 6 Science" }
  ]), { intent: "get_question", cls: "Class 6", subject: "Science", questionNumber: 1 });
});
test("does not confuse a question-count request with a numbered question lookup", () => {
  assert.equal(parseQuestionLookupRequest("Class 6 Science me kitne questions hain"), null);
});

test("recognizes requests to switch to another chapter in active practice", () => {
  assert.equal(isPracticeChapterChangeRequest("Koi aur chapter se"), true);
  assert.equal(isPracticeChapterChangeRequest("Dusre chapter se question pucho"), true);
  assert.equal(isPracticeChapterChangeRequest("Ask a question from another chapter"), true);
});
test("recognizes concise standalone quiz start and stop commands", () => {
  assert.equal(detectGroupQuizCommand("quiz band"), "stop");
  assert.equal(detectGroupQuizCommand("quiz bnd"), "stop");
  assert.equal(detectGroupQuizCommand("quiz shuru"), "start");
  assert.equal(detectGroupQuizCommand("quiz start"), "start");
  assert.equal(detectGroupQuizCommand("quiz band mat karo"), "");
  assert.equal(detectGroupQuizCommand("quiz start mat karo"), "");
});

test("parses a direct quiz command when the chapter keyword is omitted", () => {
  assert.deepEqual(parseDirectGroupQuizRequest(
    "Class 10 Science Chemical Reactions and Equations quiz start"
  ), {
    cls:"Class 10",
    subject:"Science",
    chapter:"Chemical Reactions and Equations",
    language:"both",
    count:null,
    timePerQuestion:null,
    durationMinutes:null
  });
});

test("parses direct Social Science quiz commands without confusing the subject", () => {
  const parsed = parseDirectGroupQuizRequest("Class 10 Social Science History quiz start");
  assert.equal(parsed.cls,"Class 10");
  assert.equal(parsed.subject,"Social Science");
  assert.equal(parsed.chapter,"History");
});
