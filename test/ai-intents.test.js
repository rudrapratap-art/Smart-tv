const test = require("node:test");
const assert = require("node:assert/strict");
const { parseRandomPracticeRequest, detectGroupQuizCommand, isPracticeNextRequest } = require("../lib/ai-intents");

test("recognizes random Class 10 Science practice without generating questions", () => {
  assert.deepEqual(parseRandomPracticeRequest("10th science ka ek random MCQ do"), {
    cls: "Class 10", subject: "Science", chapter: ""
  });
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
