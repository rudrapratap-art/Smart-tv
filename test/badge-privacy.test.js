const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");

const root = path.join(__dirname, "..");
const server = fs.readFileSync(path.join(root, "server.js"), "utf8");
const app = fs.readFileSync(path.join(root, "public", "app.js"), "utf8");

test("student badge lookup is admin-only and the teacher UI uses authenticated API helper", () => {
  assert.ok(server.includes('app.get("/api/gamification/badges", requireAdmin'));
  assert.ok(app.includes('classroomApi("/api/gamification/badges?'));
});
