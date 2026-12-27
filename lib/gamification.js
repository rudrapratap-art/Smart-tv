const BADGES = [
  { code: "first_quiz", name: "First Step", description: "पहला Quiz पूरा किया", threshold: 1, metric: "attempts" },
  { code: "quiz_ace", name: "Quiz Ace", description: "10 Quiz पूरे किए", threshold: 10, metric: "attempts" },
  { code: "century", name: "Century Club", description: "100 सही उत्तर", threshold: 100, metric: "correct" },
  { code: "streak_7", name: "7-Day Streak", description: "लगातार 7 दिन अभ्यास", threshold: 7, metric: "streak" },
  { code: "perfect_score", name: "Perfect Score", description: "एक Quiz में 100% अंक", threshold: 100, metric: "percentage" }
];

function calculateQuizPoints(result = {}) {
  const correct = Math.max(0, Math.min(100, Number(result.correct) || 0));
  const total = Math.max(0, Math.min(100, Number(result.total) || 0));
  const completed = total > 0;
  return completed ? correct * 10 + (Number(result.percentage) === 100 ? 25 : 0) + 5 : 0;
}

function normalizeBattleInput(input = {}) {
  const title = String(input.title || "Team Battle").trim().slice(0, 80);
  const class_name = String(input.class_name || "").trim().slice(0, 40);
  const roomMode = input.room_mode === true;
  const teams = Array.isArray(input.teams) ? input.teams.slice(0, 4).map((team, index) => ({
    name: String(team?.name || "Team " + (index + 1)).trim().slice(0, 40),
    members: Array.isArray(team?.members) ? [...new Set(team.members.map(x => String(x || "").trim().slice(0, 60)).filter(Boolean))].slice(0, 30) : []
  })) : [];
  if (!class_name || teams.length < 2 || teams.some(team => !team.name || (!roomMode && !team.members.length))) {
    throw new Error(roomMode ? "Room के लिए Class और दो Team names जरूरी हैं।" : "Battle के लिए Class, कम-से-कम 2 Teams और हर Team में एक विद्यार्थी जरूरी है।");
  }
  const allMembers = teams.flatMap(team => team.members.map(name => name.toLocaleLowerCase()));
  if (new Set(allMembers).size !== allMembers.length) {
    throw new Error("एक विद्यार्थी को एक Battle में केवल एक Team में रखा जा सकता है।");
  }
  const result = { title, class_name, teams, room_mode: roomMode };
  if (roomMode) {
    result.teams[0].room_subject = String(input.subject || "").trim().slice(0, 60);
    result.teams[0].room_chapter = String(input.chapter || "").trim().slice(0, 120);
    result.teams[0].room_password_hash = String(input.password_hash || "").trim();
    if (!result.teams[0].room_subject || !result.teams[0].room_chapter || !/^[a-f0-9]{64}$/.test(result.teams[0].room_password_hash)) {
      throw new Error("Room के लिए Subject, Chapter और valid password जरूरी हैं।");
    }
  }
  return result;
}

function isQuestionInBattleClass(battle = {}, question = {}) {
  const battleClass = String(battle.class_name || "").trim().toLocaleLowerCase();
  const questionClass = String(question.cls || "").trim().toLocaleLowerCase();
  return Boolean(battleClass && questionClass && battleClass === questionClass);
}

function calculateBattleScore(answers = []) {
  return answers.reduce((sum, answer) => sum + (answer.is_correct ? 10 : 0), 0);
}

function getEarnedBadges(stats = {}) {
  return BADGES.filter(badge => Number(stats[badge.metric] || 0) >= badge.threshold);
}

function validateBadgeLookup(input = {}) {
  const studentName = String(input.studentName || "").trim().slice(0, 60);
  const className = String(input.className || "").trim().slice(0, 40);
  if (!studentName) throw new Error("विद्यार्थी का नाम जरूरी है।");
  return { studentName, className };
}

module.exports = { BADGES, calculateQuizPoints, normalizeBattleInput, isQuestionInBattleClass, calculateBattleScore, getEarnedBadges, validateBadgeLookup };
