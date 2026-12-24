const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const html=fs.readFileSync(path.join(__dirname,"../public/battle.html"),"utf8");
const js=fs.readFileSync(path.join(__dirname,"../public/battle.js"),"utf8");
const server=fs.readFileSync(path.join(__dirname,"../server.js"),"utf8");
const css=fs.readFileSync(path.join(__dirname,"../public/style.css"),"utf8");

test("Student room entry asks only for name, class and room password",()=>{
 assert.match(html,/id="battleStudent"/);
 assert.match(html,/id="battleClass"/);
 assert.match(html,/id="battleRoomPassword"/);
 assert.doesNotMatch(html,/battleAccessCode|battleSubject|battleChapter|battleSelect/);
 assert.match(css,/room-entry-form/);
 assert.match(css,/@media/);
});
test("Student joins the waiting room and gets the teacher-selected chapter",()=>{
 assert.ok(js.includes("/api/team-battles/join-room"));
 assert.ok(js.includes("roomPassword:state.roomPassword"));
 assert.ok(js.includes("state.battle.subject"));
 assert.ok(js.includes("state.battle.chapter"));
 assert.ok(js.includes("/questions?"));
 assert.ok(server.includes("room_question_ids"));
});
test("Student answer is tied to room password, exam attempt and teacher-selected chapter",()=>{
 assert.ok(js.includes("roomPassword:state.roomPassword"));
 assert.ok(server.includes("req.body?.roomPassword"));
 assert.ok(server.includes("roomSettings.room_subject"));
 assert.ok(server.includes("roomSettings.room_chapter"));
 assert.ok(server.includes("attempt.questions.some"));
});
test("Teacher can create rooms without pre-registering individual students",()=>{
 const dashboard=fs.readFileSync(path.join(__dirname,"../public/index.html"),"utf8");
 const app=fs.readFileSync(path.join(__dirname,"../public/app.js"),"utf8");
 assert.ok(dashboard.includes('id="battleRoomPassword"'));
 assert.ok(app.includes("room_mode:true"));
 assert.ok(app.includes("room_password:password"));
 assert.ok(!dashboard.includes("teamAMembers"));
 assert.ok(!dashboard.includes("teamBMembers"));
 assert.ok(!dashboard.includes("teamAName"));
 assert.ok(!dashboard.includes("teamBName"));
 assert.ok(app.includes('teams:[{name:"Team A",members:[]},{name:"Team B",members:[]}]'));
});
