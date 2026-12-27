const test = require("node:test");
const assert = require("node:assert/strict");
const guestQuiz = require("../lib/guest-quiz");

const bank = [
  { id:"q1", cls:"Class 10", subject:"Science", chapter:"Electricity", hi:"प्रश्न 1", en:"Question 1", opts:["A","B","C","D"], answer:2, explain:"Explanation 1" },
  { id:"q2", cls:"Class 10", subject:"Science", chapter:"Electricity", hi:"प्रश्न 2", en:"Question 2", opts:["A","B","C","D"], answer:0, explain:"Explanation 2" },
  { id:"q3", cls:"Class 10", subject:"Science", chapter:"Electricity", hi:"प्रश्न 3", en:"Question 3", opts:["A","B","C","D"], answer:1, explain:"Explanation 3" },
  { id:"q4", cls:"Class 9", subject:"Science", chapter:"Motion", hi:"प्रश्न 4", en:"Question 4", opts:["A","B","C","D"], answer:1, explain:"Explanation 4" },
  { id:"bad", cls:"Class 10", subject:"Science", chapter:"Electricity", hi:"Bad", en:"Bad", opts:["A","B"], answer:0 }
];

test("guest catalog groups only valid questions by class, subject and chapter", () => {
  const catalog = guestQuiz.buildCatalog(bank);
  assert.deepEqual(catalog.map(item=>item.name),["Class 9","Class 10"]);
  assert.equal(catalog[1].subjects[0].chapters[0].name,"Electricity");
  assert.equal(catalog[1].subjects[0].chapters[0].count,3);
});

test("public question shape never contains answer or explanation", () => {
  const item = guestQuiz.toPublicQuestion(bank[0]);
  assert.equal(item.id,"q1");
  assert.equal("answer" in item,false);
  assert.equal("explain" in item,false);
});

test("question selection applies all three filters and requested count", () => {
  const result = guestQuiz.selectQuestions(bank,{cls:"Class 10",subject:"Science",chapter:"Electricity"},10);
  assert.equal(result.availableCount,3);
  assert.equal(result.questions.length,3);
  assert.ok(result.questions.every(item=>item.chapter==="Electricity"));
});

test("grading returns correct, wrong and skipped counts with explanations", () => {
  const result = guestQuiz.gradeQuiz(bank.slice(0,3),[
    {id:"q1",selectedOption:2},{id:"q2",selectedOption:3},{id:"q3",selectedOption:null}
  ]);
  assert.equal(result.total,3);
  assert.equal(result.correct,1);
  assert.equal(result.wrong,1);
  assert.equal(result.skipped,1);
  assert.equal(result.review[0].explain,"Explanation 1");
});

test("grading rejects duplicate IDs, invalid options and questions outside the selected chapter", () => {
  assert.throws(()=>guestQuiz.gradeQuiz(bank.slice(0,2),[{id:"q1",selectedOption:2},{id:"q1",selectedOption:1}]),/Duplicate/);
  assert.throws(()=>guestQuiz.gradeQuiz(bank.slice(0,2),[{id:"q1",selectedOption:9}]),/Invalid selected option/);
  assert.throws(()=>guestQuiz.gradeQuiz(bank.slice(0,2),[{id:"q4",selectedOption:1}]),/does not belong/);
});


test("practice attempts can check only their own questions", () => {
  const selected = bank.slice(0,2);
  const token = guestQuiz.createAttempt(selected,{cls:"Class 10",subject:"Science",chapter:"Electricity"},"practice");
  assert.equal(guestQuiz.checkAttemptAnswer(token,"q1",2).correct,true);
  assert.throws(()=>guestQuiz.checkAttemptAnswer(token,"q4",1),/इस quiz session/);
});

test("exam attempts never reveal answers before submission", () => {
  const token = guestQuiz.createAttempt(bank.slice(0,2),{cls:"Class 10",subject:"Science",chapter:"Electricity"},"exam");
  assert.throws(()=>guestQuiz.checkAttemptAnswer(token,"q1",2),/Exam Mode/);
  const result = guestQuiz.gradeAttempt(token,[{id:"q1",selectedOption:2},{id:"q2",selectedOption:0}]);
  assert.equal(result.correct,2);
  // Grading alone must not destroy the attempt before cloud persistence.
  assert.ok(guestQuiz.getAttempt(token));
  assert.equal(guestQuiz.completeAttempt(token),true);
  assert.equal(guestQuiz.getAttempt(token),null);
  assert.equal(guestQuiz.completeAttempt(token),false);
  assert.throws(()=>guestQuiz.gradeAttempt(token,[{id:"q1",selectedOption:2},{id:"q2",selectedOption:0}]),/session expired/);
});

test("attempt submission must include exactly the issued questions", () => {
  const token = guestQuiz.createAttempt(bank.slice(0,2),{cls:"Class 10",subject:"Science",chapter:"Electricity"},"practice");
  assert.throws(()=>guestQuiz.gradeAttempt(token,[{id:"q1",selectedOption:2}]),/सभी quiz questions/);
  assert.ok(guestQuiz.getAttempt(token));
});
