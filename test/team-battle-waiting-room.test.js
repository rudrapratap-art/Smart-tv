const test=require("node:test");
const assert=require("node:assert/strict");
const fs=require("node:fs");
const path=require("node:path");
const read=name=>fs.readFileSync(path.join(__dirname,"..",name),"utf8");
const server=read("server.js"),client=read("public/battle.js"),html=read("public/battle.html"),dashboard=read("public/app.js"),db=read("lib/supabase.js");

test("Room join is allowed while waiting and new joins are blocked after start",()=>{
 const route=server.slice(server.indexOf('app.post("/api/team-battles/join-room"'),server.indexOf('app.get("/api/team-battles/:id/room-status"'));
 assert.match(route,/\["waiting","active"\]/);
 assert.match(route,/battle\.status!=="waiting"/);
 assert.match(route,/getTeamBattleMembers/);
});
test("Students can choose a team only before quiz starts",()=>{
 assert.match(server,/app\.post\("\/api\/team-battles\/:id\/select-team"/);
 assert.match(server,/battle\.status!=="waiting"/);
 assert.match(client,/select-team/);
 assert.match(html,/data-team="Team A"/);
 assert.match(html,/data-team="Team B"/);
});
test("Waiting lobby polls room state and launches the shared exam after teacher starts",()=>{
 assert.match(client,/room-status/);
 assert.match(client,/setInterval\(refreshLobby,2500\)/);
 assert.match(client,/data\.status==="active"/);
 assert.match(client,/\/api\/team-battles\/.+\/questions\?/);
 assert.match(html,/id="battleLobby"/);
});
test("Teacher sees roster and starts only a populated waiting room with a locked question set",()=>{
 assert.match(server,/app\.get\("\/api\/team-battles\/:id\/room", requireAdmin/);
 assert.match(server,/कम-से-कम एक विद्यार्थी/);
 assert.match(server,/room_question_ids:selected\.questions\.map/);
 assert.match(dashboard,/\/room"/);
 assert.match(dashboard,/setInterval\(\(\)=>\{if\(!document\.hidden\)loadTeamBattleList\(\);\},5000\)/);
});
test("Roster lookup uses existing Supabase member-code table without schema migration",()=>{
 assert.match(db,/async function getTeamBattleMembers\(battleId\)/);
 assert.match(db,/team_battle_member_codes\?select=battle_id,student_name,team_name/);
});
