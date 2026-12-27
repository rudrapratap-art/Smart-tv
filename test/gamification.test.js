const test = require("node:test");
const assert = require("node:assert/strict");
const { calculateQuizPoints, normalizeBattleInput, isQuestionInBattleClass, calculateBattleScore, getEarnedBadges, validateBadgeLookup } = require("../lib/gamification");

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

test("room-mode battle accepts empty team rosters and stores teacher-selected settings",()=>{
 const room=normalizeBattleInput({
  room_mode:true,class_name:"Class 10",subject:"Science",chapter:"Electricity",
  password_hash:"a".repeat(64),
  teams:[{name:"Blue",members:[]},{name:"Red",members:[]}]
 });
 assert.equal(room.room_mode,true);
 assert.equal(room.teams[0].room_subject,"Science");
 assert.equal(room.teams[0].room_chapter,"Electricity");
 assert.equal(room.teams[0].room_password_hash,"a".repeat(64));
});
test("room-mode battle rejects missing password or test chapter",()=>{
 assert.throws(()=>normalizeBattleInput({
  room_mode:true,class_name:"Class 10",subject:"Science",chapter:"",
  password_hash:"a".repeat(64),teams:[{name:"A",members:[]},{name:"B",members:[]}]
 }),/Room/);
});

test("public badge lookup requires a student name and bounds query fields", () => {
  assert.throws(() => validateBadgeLookup({}), /विद्यार्थी का नाम जरूरी/);
  assert.throws(() => validateBadgeLookup({studentName:"   "}), /विद्यार्थी का नाम जरूरी/);
  assert.deepEqual(validateBadgeLookup({studentName:"  Ravi Kumar  ",className:"Class 10"}), {
    studentName:"Ravi Kumar", className:"Class 10"
  });
  assert.equal(validateBadgeLookup({studentName:"R".repeat(80)}).studentName.length,60);
});
