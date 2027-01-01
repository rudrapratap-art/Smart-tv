const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");

const root = path.join(__dirname, "..");
const setup = fs.readFileSync(path.join(root, "supabase", "gamification_advanced.sql"), "utf8");
const migration = fs.readFileSync(path.join(root, "supabase", "migrations", "20270101101500_add_student_attendance_two_month_retention.sql"), "utf8");

test("two-month retention also removes old attendance history but keeps the active teacher roster", () => {
  const cleanup = "delete from public.student_attendance where attendance_date < current_date - interval '2 months';";
  assert.ok(setup.includes(cleanup));
  assert.ok(migration.includes(cleanup));
  assert.ok(!setup.includes("delete from public.teacher_students"));
  assert.ok(!migration.includes("delete from public.teacher_students"));
});
