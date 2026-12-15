const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");

const html = fs.readFileSync(path.join(__dirname, "../public/battle.html"), "utf8");
const js = fs.readFileSync(path.join(__dirname, "../public/battle.js"), "utf8");
const server = fs.readFileSync(path.join(__dirname, "../server.js"), "utf8");
const css = fs.readFileSync(path.join(__dirname, "../public/style.css"), "utf8");

test("Team Battle join page uses a compact responsive form and clear battle states", () => {
  assert.match(html, /battle-form/);
  assert.match(html, /battleNotice/);
  assert.match(html, /battleJoin/);
  assert.match(css, /Team Battle student experience/);
  assert.match(css, /@media\(max-width:600px\)/);
});

test("Student can use the teacher's battle link without manually selecting class or battle", () => {
  assert.match(js, /new URLSearchParams\(location\.search\)\.get\("battle"\)/);
  assert.match(js, /battleClassWrap.*classList\.add\("hidden"\)/);
  assert.match(js, /battleSelectWrap.*classList\.add\("hidden"\)/);
});

test("Subject and chapter options come from the real question catalog", () => {
  assert.match(js, /\/api\/guest\/catalog/);
  assert.match(js, /function updateSubjects\(/);
  assert.match(js, /function updateChapters\(/);
  assert.match(js, /chapters\.map|fillSelect\(\$\("battleChapter"\)/);
});

test("Battle answers are tied to the quiz attempt and selected chapter", () => {
  assert.match(js, /attemptId:state\.attemptId/);
  assert.match(server, /guestQuiz\.getAttempt\(String\(req\.body\?\.attemptId/);
  assert.match(server, /attempt\.filters\.subject/);
  assert.match(server, /attempt\.filters\.chapter/);
  assert.match(server, /attempt\.questions\.some/);
});
