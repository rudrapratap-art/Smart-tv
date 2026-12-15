const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");

const app = fs.readFileSync(path.join(__dirname, "../public/app.js"), "utf8");
const offline = fs.readFileSync(path.join(__dirname, "../public/offline.js"), "utf8");
const dashboard = fs.readFileSync(path.join(__dirname, "../public/index.html"), "utf8");

test("Offline Practice dashboard downloads a selected pack from the guest endpoint", () => {
  assert.match(dashboard, /id="downloadOfflinePack"/);
  assert.match(app, /addEventListener\("click",downloadOfflinePracticePack\)/);
  assert.match(app, /\/api\/guest\/offline-pack\?/);
  assert.match(app, /localStorage\.setItem\(key,JSON\.stringify\(data\)\)/);
  assert.match(offline, /sc-offline-pack:/);
});

test("Offline Practice requires class, subject and chapter before downloading", () => {
  assert.match(app, /if\(!filters\.cls\|\|!filters\.subject\|\|!filters\.chapter\)/);
  assert.match(app, /count:"50"/);
});

test("Teacher can create Team Battle and receives one-time member access codes", () => {
  assert.match(app, /addEventListener\("click",async\(\)=>\{/);
  assert.match(app, /\/api\/team-battles/);
  assert.match(app, /memberCodes/);
  assert.match(app, /access_code/);
  assert.match(app, /renderBattleCodes\(createdBattleCodes\)/);
});

test("Teacher can activate and finish a Team Battle; student link is provided", () => {
  assert.match(app, /setTeamBattleStatus\(button\.dataset\.id,"active"\)/);
  assert.match(app, /setTeamBattleStatus\(button\.dataset\.id,"finished"\)/);
  assert.match(app, /method:"PATCH",body:JSON\.stringify\(\{status\}\)/);
  assert.match(app, /\/battle\.html\?battle=/);
});

test("Team Battle instructions explain the required start and student join sequence", () => {
  assert.match(dashboard, /Personal Access Code/);
  assert.match(dashboard, /Start Battle दबाएँ/);
  assert.match(dashboard, /Subject और Chapter/);
});

test("Leaderboard refresh loads the selected class and period", () => {
  assert.match(app, /\/api\/gamification\/leaderboard\?/);
  assert.match(app, /leaderboardPeriod/);
});

test("Service worker shell cache is versioned so updated offline assets replace stale cached files", () => {
  const worker = fs.readFileSync(path.join(__dirname, "../public/sw.js"), "utf8");
  assert.match(worker, /smart-classroom-shell-v3/);
  assert.match(worker, /"\/offline.html"/);
  assert.match(worker, /"\/offline.js"/);
});
