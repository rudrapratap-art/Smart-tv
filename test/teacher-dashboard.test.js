const test = require("node:test");
const assert = require("node:assert/strict");
const { normalizeStudentInput, normalizeStudentNames, isValidIsoDate, normalizeAttendanceInput, summarizeAttendance } = require("../lib/teacher-dashboard");

test("student details are normalized and validated", () => {
  assert.deepEqual(normalizeStudentInput({full_name:"  A   Kumar ",class_name:"Class 10",roll_number:" 12 "}), {
    full_name:"A Kumar",class_name:"Class 10",roll_number:"12"
  });
  assert.throws(()=>normalizeStudentInput({full_name:"A",class_name:""}),/नाम और कक्षा/);
});

test("attendance accepts only real ISO calendar dates", () => {
  assert.equal(isValidIsoDate("2026-12-14"),true);
  assert.equal(isValidIsoDate("2026-02-30"),false);
  assert.equal(isValidIsoDate("14-12-2026"),false);
});

test("attendance payload validates ids and status", () => {
  const id="123e4567-e89b-12d3-a456-426614174000";
  const payload=normalizeAttendanceInput({date:"2026-12-14",records:[{student_id:id,status:"present"}]});
  assert.equal(payload.records[0].attendance_date,"2026-12-14");
  assert.throws(()=>normalizeAttendanceInput({date:"2026-12-14",records:[{student_id:id,status:"unknown"}]}),/मान्य attendance status/);
});

test("monthly attendance report aggregates status counts per student", () => {
  const report=summarizeAttendance([
    {student_id:"s1",status:"present",teacher_students:{full_name:"A",class_name:"Class 10"}},
    {student_id:"s1",status:"absent",teacher_students:{full_name:"A",class_name:"Class 10"}},
    {student_id:"s2",status:"late",teacher_students:{full_name:"B",class_name:"Class 9"}}
  ]);
  assert.equal(report.length,2);
  assert.deepEqual({present:report[0].present,absent:report[0].absent,marked:report[0].marked},{present:1,absent:1,marked:2});
});

test("bulk student names are trimmed, deduplicated and capped", () => {
  assert.deepEqual(normalizeStudentNames([" A  Kumar ", "A Kumar", "", "Bo"]), ["A Kumar", "Bo"]);
  assert.throws(() => normalizeStudentNames(new Array(301).fill("Student")), /300/);
});

test("attendance rejects duplicate student IDs in one batch", () => {
  const id="123e4567-e89b-12d3-a456-426614174000";
  assert.throws(()=>normalizeAttendanceInput({date:"2026-12-14",records:[
    {student_id:id,status:"present"},{student_id:id,status:"absent"}
  ]}),/दो बार/);
});

test("attendance report month must be a real calendar month", () => {
  const {isValidMonth}=require("../lib/teacher-dashboard");
  assert.equal(isValidMonth("2026-12"),true);
  assert.equal(isValidMonth("2026-13"),false);
  assert.equal(isValidMonth("2026-00"),false);
  assert.equal(isValidMonth("2026-1"),false);
});
