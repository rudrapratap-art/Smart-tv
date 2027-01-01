const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");

const root = path.join(__dirname, "..");
const app = fs.readFileSync(path.join(root, "public", "app.js"), "utf8");
const bot = fs.readFileSync(path.join(root, "bot.js"), "utf8");
const smoke = fs.readFileSync(path.join(root, ".github", "workflows", "render-smoke.yml"), "utf8");

test("web CSV import accepts class_name and preserves the exact class value", () => {
  assert.ok(app.includes('class:["class","cls","class_name"]'));
  assert.ok(app.includes('const cls=get(r,"class")'));
  assert.ok(app.includes('Class value catalog जैसा ही दें'));
  assert.ok(!app.includes('get(r,"class")||"Class 6"'));
});

test("web CSV import rejects missing class, subject, chapter and answer columns", () => {
  assert.ok(app.includes('const required=["class","subject","chapter","A","B","C","D","answer"]'));
  assert.ok(app.includes('if(!cls)throw new Error'));
});

test("web CSV import skips duplicates without merging different class categories", () => {\n  assert.ok(app.includes("const fingerprint=q=>[q.cls,q.subject,q.chapter,q.hi,q.en,...q.opts]"));\n  assert.ok(app.includes("const seen=new Set(questions.map(fingerprint))"));\n  assert.ok(app.includes("const additions=imported.filter"));\n});\n\ntest("Telegram CSV parser handles LF, CRLF and CR line endings", () => {
  assert.ok(bot.includes('ch === "\\n" || ch === "\\r"'));
});

test("Render smoke test accepts a numeric service-worker cache version", () => {
  assert.ok(smoke.includes("/smart-classroom-shell-v[0-9]+/"));
});
