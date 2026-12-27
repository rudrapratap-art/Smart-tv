const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");

const root = path.join(__dirname, "..");
const advanced = fs.readFileSync(path.join(root, "public", "advanced-classroom.js"), "utf8");
const app = fs.readFileSync(path.join(root, "public", "app.js"), "utf8");

test("Team Battle room UI is wired only by the main classroom app", () => {
  assert.match(app, /createTeamBattle/);
  assert.match(app, /battleRoomPassword/);
  assert.equal((app.match(/if\(\$\("battleClass"\)\)\$\("battleClass"\)\.addEventListener\("change"/g) || []).length, 1);
  assert.doesNotMatch(advanced, /createTeamBattle|teamBattleList|battleClass|battleRoomPassword|refreshLeaderboard|leaderboardList|badgeStudentName/);
  assert.match(app, /refreshLeaderboard/);
  assert.match(app, /badgeStudentName/);
});

test("Rewards badge UI reads the Supabase badge_name field", () => {
  assert.match(app, /b\.badge_name\|\|b\.name/);
  assert.match(app, /const name=\$\("badgeStudentName"\)\.value\.trim\(\),cls=\$\("leaderboardClass"\)/);
});
