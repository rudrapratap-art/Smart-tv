const test = require("node:test");
const assert = require("node:assert/strict");
const { buildRevisionPlan, validateDoubtInput, buildDoubtPrompt } = require("../lib/ai-learning");

test("revision plan aggregates chapter attempts and flags weak chapters", () => {
  const plan = buildRevisionPlan([
    {class_name:"Class 10",subject:"Science",chapter:"Electricity",total:10,correct:4,created_at:"2026-12-01"},
    {class_name:"Class 10",subject:"Science",chapter:"Electricity",total:10,correct:6,created_at:"2026-12-02"},
    {class_name:"Class 10",subject:"Maths",chapter:"Trigonometry",total:10,correct:9,created_at:"2026-12-03"}
  ]);
  assert.equal(plan.length,2);
  const weak = plan.find(item=>item.chapter==="Electricity");
  assert.equal(weak.questions,20);
  assert.equal(weak.correct,10);
  assert.equal(weak.accuracy,50);
  assert.equal(weak.needs_revision,true);
  assert.equal(plan.find(item=>item.chapter==="Trigonometry").needs_revision,false);
});

test("revision plan handles empty history", () => {
  assert.deepEqual(buildRevisionPlan([]),[]);
});

test("doubt input is validated and bounded", () => {
  assert.throws(()=>validateDoubtInput({question:"  "}),/कम-से-कम 5/);
  const value=validateDoubtInput({question:"Explain current",cls:"Class 10",subject:"Science",chapter:"Electricity",language:"en"});
  assert.equal(value.question,"Explain current");
  assert.equal(value.language,"English");
  assert.equal(validateDoubtInput({question:"What is force?",language:"other"}).language,"Hindi/Hinglish");
  assert.equal(validateDoubtInput({question:"x".repeat(1300)}).question.length,1200);
});

test("AI doubt prompt uses real line breaks and preserves the full context", () => {
  const input = validateDoubtInput({
    question: "Explain current",
    cls: "Class 10",
    subject: "Science",
    chapter: "Electricity",
    language: "en"
  });
  const prompt = buildDoubtPrompt(input);
  assert.match(prompt, /Class: Class 10\nSubject: Science\nChapter: Electricity/);
  assert.match(prompt, /Student language preference: English\nStudent doubt: Explain current/);
  assert.match(prompt, /Explain step by step/);
  assert.doesNotMatch(prompt, /\\\\n/);
});
