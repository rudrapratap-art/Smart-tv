const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");

test("Team Battle creates an exam-mode question session so pre-submit answer checks stay disabled", () => {
  const source = fs.readFileSync(path.join(__dirname, "../public/battle.js"), "utf8");
  assert.match(source, /count:"20",mode:"exam"/);
  assert.doesNotMatch(source, /count:"20",mode:"practice"/);
});
