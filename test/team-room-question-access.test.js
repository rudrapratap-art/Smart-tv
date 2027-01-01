const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");

const root = path.join(__dirname, "..");
const server = fs.readFileSync(path.join(root, "server.js"), "utf8");
const client = fs.readFileSync(path.join(root, "public", "battle.js"), "utf8");

test("Quiz Room question endpoint verifies the joined student's membership credential", () => {
  const start = server.indexOf('app.get("/api/team-battles/:id/questions"');
  const end = server.indexOf('app.post("/api/team-battles/:id/answer"', start);
  assert.ok(start >= 0 && end > start);
  const route = server.slice(start, end);
  assert.match(route, /req\.query\.studentName/);
  assert.match(route, /getTeamBattleMemberCode\(id,studentName\)/);
  assert.match(route, /verifyRoomMemberCredential/);
  assert.match(client, /new URLSearchParams\(\{roomPassword:state\.roomPassword,studentName:state\.studentName\}\)/);
});
