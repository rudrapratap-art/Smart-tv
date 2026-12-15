function normalizeStudentInput(input = {}) {
  const full_name = String(input.full_name || "").trim().replace(/\s+/g, " ").slice(0, 100);
  const class_name = String(input.class_name || "").trim().slice(0, 40);
  const roll_number = String(input.roll_number || "").trim().slice(0, 30) || null;
  if (full_name.length < 2 || !class_name) throw new Error("विद्यार्थी का नाम और कक्षा जरूरी है।");
  return { full_name, class_name, roll_number };
}

function normalizeStudentNames(names = []) {
  if (!Array.isArray(names) || names.length > 300) throw new Error("एक बार में अधिकतम 300 नाम जोड़ सकते हैं।");
  return [...new Set(names.map(name => String(name || "").trim().replace(/\s+/g, " ").slice(0, 100)).filter(name => name.length >= 2))];
}

function isValidIsoDate(value) {
  const date = String(value || "").trim();
  if (!/^\d{4}-\d{2}-\d{2}$/.test(date)) return false;
  const parsed = new Date(date + "T00:00:00.000Z");
  return !Number.isNaN(parsed.getTime()) && parsed.toISOString().slice(0, 10) === date;
}

function isValidMonth(value) {
  const month = String(value || "").trim();
  if (!/^\d{4}-(0[1-9]|1[0-2])$/.test(month)) return false;
  const year = Number(month.slice(0, 4));
  return Number.isInteger(year) && year >= 1900 && year <= 9999;
}

function normalizeAttendanceInput(input = {}) {
  const date = String(input.date || "").trim();
  const records = input.records;
  if (!isValidIsoDate(date) || !Array.isArray(records) || records.length > 300) {
    throw new Error("Attendance date या records मान्य नहीं हैं।");
  }
  const allowed = new Set(["present", "absent", "late", "leave"]);
  const clean = records.map(row => ({
    student_id: String(row.student_id || "").slice(0, 50),
    attendance_date: date,
    status: String(row.status || ""),
    note: String(row.note || "").trim().slice(0, 160) || null
  }));
  if (clean.some(row => !/^[0-9a-f-]{36}$/i.test(row.student_id) || !allowed.has(row.status))) {
    throw new Error("हर विद्यार्थी के लिए मान्य attendance status चुनें।");
  }
  if (new Set(clean.map(row => row.student_id)).size !== clean.length) {
    throw new Error("एक ही विद्यार्थी की attendance एक बार में दो बार नहीं जोड़ सकते।");
  }
  return { date, records: clean };
}

function summarizeAttendance(records = []) {
  const students = new Map();
  for (const row of records) {
    const person = row.teacher_students || {};
    const key = row.student_id;
    const item = students.get(key) || {
      student_id: key, name: person.full_name || "Student",
      class_name: person.class_name || "", present: 0, absent: 0,
      late: 0, leave: 0, marked: 0
    };
    item[row.status] = (item[row.status] || 0) + 1;
    item.marked += 1;
    students.set(key, item);
  }
  return [...students.values()];
}

module.exports = { normalizeStudentInput, normalizeStudentNames, isValidIsoDate, isValidMonth, normalizeAttendanceInput, summarizeAttendance };
