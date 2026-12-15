const test = require("node:test");
const assert = require("node:assert/strict");
const { calculateQuizPoints, normalizeBattleInput, isQuestionInBattleClass, calculateBattleScore, getEarnedBadges } = require("../lib/gamification");

test("points reward correct answers and perfect score bonus", () => {
  assert.equal(calculateQuizPoints({correct: 8,total: 10,percentage: 80}),85);
  assert.equal(calculateQuizPoints({correct: 10,total: 10,percentage: 100}),130);
  assert.equal(calculateQuizPoints({correct: 0,total: 0,percentage: 0}),0);
});
test("team battle requires two non-empty teams", () => {
  assert.throws(() => normalizeBattleInput({class_name:"Class 10",teams:[{name:"A",members:["R"]}]}),/कम-से-कम 2/);
  assert.equal(normalizeBattleInput({class_name:"Class 10",teams:[{name:"A",members:["R"]},{name:"B",members:["S"]}]}).teams.length,2);
});
test("battle score counts correct answers only", () => {
  assert.equal(calculateBattleScore([{is_correct:true},{is_correct:false},{is_correct:true}]),20);
});
test("badges are awarded at defined milestones", () => {
  assert.deepEqual(getEarnedBadges({attempts:1,correct:0,streak:0,percentage:0}).map(x=>x.code),["first_quiz"]);
  assert.ok(getEarnedBadges({attempts:10,correct:100,streak:7,percentage:100}).length >= 4);
});

test("a student cannot be assigned to two teams in the same battle", () => {
  assert.throws(()=>normalizeBattleInput({class_name:"Class 10",teams:[
    {name:"A",members:["Ravi"]},{name:"B",members:["ravi"]}
  ]}),/केवल एक Team/);
});

test("Team Battle rejects questions outside the battle class", () => {
  const battle = { class_name: "Class 10" };
  assert.equal(isQuestionInBattleClass(battle, { cls: "Class 10" }), true);
  assert.equal(isQuestionInBattleClass(battle, { cls: "class 10" }), true);
  assert.equal(isQuestionInBattleClass(battle, { cls: "Class 9" }), false);
  assert.equal(isQuestionInBattleClass(battle, { cls: "" }), false);
  assert.equal(isQuestionInBattleClass({}, { cls: "Class 10" }), false);
});
