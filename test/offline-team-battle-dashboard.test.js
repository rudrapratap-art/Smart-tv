const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const app=fs.readFileSync(path.join(__dirname,"../public/app.js"),"utf8");
const offline=fs.readFileSync(path.join(__dirname,"../public/offline.js"),"utf8");
const dashboard=fs.readFileSync(path.join(__dirname,"../public/index.html"),"utf8");

test("Offline Practice dashboard downloads a selected pack from the guest endpoint",()=>{
 assert.match(dashboard,/id="downloadOfflinePack"/);
 assert.match(app,/addEventListener\("click",downloadOfflinePracticePack\)/);
 assert.match(app,/\/api\/guest\/offline-pack\?/);
 assert.match(app,/localStorage\.setItem\(key,JSON\.stringify\(data\)\)/);
 assert.match(offline,/sc-offline-pack:/);
});
test("Offline Practice requires class, subject and chapter before downloading",()=>{
 assert.match(app,/if\(!filters\.cls\|\|!filters\.subject\|\|!filters\.chapter\)/);
 assert.match(app,/count:"50"/);
});
test("Teacher creates a password-protected Quiz Room and chooses the test chapter",()=>{
 assert.ok(app.includes("room_mode:true"));
 assert.ok(app.includes("room_password:password"));
 assert.ok(app.includes("battleSubject"));
 assert.ok(app.includes("battleChapter"));
 assert.ok(dashboard.includes('id="battleRoomPassword"'));
 assert.ok(!dashboard.includes("teamAMembers"));
 assert.ok(!dashboard.includes("teamBMembers"));
});
test("Teacher can start and finish a Quiz Room and share the student room page",()=>{
 assert.ok(app.includes('setTeamBattleStatus(button.dataset.id,"active")'));
 assert.ok(app.includes('setTeamBattleStatus(button.dataset.id,"finished")'));
 assert.ok(app.includes("method:\"PATCH\""));
 assert.ok(app.includes("href='/battle.html'"));
});
test("Quiz Room instructions tell students to use only the shared password",()=>{
 assert.ok(dashboard.includes("Room Password"));
 assert.ok(app.includes("Student Room Page"));
 assert.ok(dashboard.includes("Subject"));
 assert.ok(dashboard.includes("Chapter"));
});
test("Leaderboard refresh loads the selected class and period",()=>{
 assert.match(app,/\/api\/gamification\/leaderboard\?/);
 assert.match(app,/leaderboardPeriod/);
});
test("Service worker shell cache is versioned so updated offline assets replace stale cached files",()=>{
 const worker=fs.readFileSync(path.join(__dirname,"../public/sw.js"),"utf8");
 assert.match(worker,/smart-classroom-shell-v5/);
 assert.match(worker,/"\/offline.html"/);
 assert.match(worker,/"\/offline.js"/);
 assert.match(worker,/"\/ai-format.js"/);
});
