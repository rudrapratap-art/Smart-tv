const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");

test("Team Battle loads the teacher-locked shared exam question set", () => {
  const source = fs.readFileSync(path.join(__dirname, "../public/battle.js"), "utf8");
  assert.match(source, /\/api\/team-battles\/.+\/questions\?/);
  assert.doesNotMatch(source, /\/api\/guest\/questions/);
});
