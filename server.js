const express = require("express");
const http = require("http");
const path = require("path");
const { Server } = require("socket.io");
const db = require("./lib/supabase");
const bot = require("./bot");
const gemini = require("./lib/gemini");
const { toDisplayState, broadcastClassroomState } = require("./lib/classroom-state");
const crypto = require("crypto");
const guestQuiz = require("./lib/guest-quiz");
const aiAssistant = require("./lib/ai-assistant");
const aiLearning = require("./lib/ai-learning");
const teacherDashboard = require("./lib/teacher-dashboard");
const gamification = require("./lib/gamification");
const teamBattleAuth = require("./lib/team-battle-auth");

const app = express();
app.disable("x-powered-by");
app.set("trust proxy", 1);
app.use((req, res, next) => {
  res.setHeader("X-Content-Type-Options", "nosniff");
  res.setHeader("Referrer-Policy", "strict-origin-when-cross-origin");
  res.setHeader("X-Frame-Options", "DENY");
  res.setHeader("Permissions-Policy", "camera=(), microphone=(self), geolocation=()");
  if (req.secure) res.setHeader("Strict-Transport-Security", "max-age=31536000; includeSubDomains");
  next();
});
const server = http.createServer(app);
const io = new Server(server, { cors: { origin: false } });
app.use(express.json({ limit: "10mb" }));
app.use(express.static(path.join(__dirname, "public")));
app.get("/quiz", (req, res) => res.sendFile(path.join(__dirname, "public", "quiz.html")));

const DEFAULT_ROOM = String(process.env.CLASSROOM_ROOM || "CLASS10").toUpperCase();
const ADMIN_KEY = process.env.CLASSROOM_ADMIN_KEY || "";
const WEBHOOK_SECRET = process.env.TELEGRAM_WEBHOOK_SECRET || "";

function safeEqual(left, right) {
  const a = Buffer.from(String(left || ""));
  const b = Buffer.from(String(right || ""));
  return a.length === b.length && a.length > 0 && crypto.timingSafeEqual(a, b);
}

function requireAdmin(req, res, next) {
  if (!safeEqual(req.get("x-admin-key"), ADMIN_KEY)) {
    return res.status(401).json({ error: "Unauthorized. Configure the classroom admin key." });
  }
  next();
}

async function broadcastQuestionBank() {
  const questions = await db.getQuestions();
  const sockets = await io.fetchSockets();
  for (const socket of sockets) {
    if (socket.data?.isAdmin) socket.emit("question-bank", questions);
  }
}

io.use((socket, next) => {
  socket.data.isAdmin = safeEqual(socket.handshake.auth?.adminKey, ADMIN_KEY);
  next();
});

app.get("/health", (req, res) => res.json({
  ok: true,
  app: "Smart Classroom",
  databaseConfigured: db.isConfigured(),
  telegramConfigured: Boolean(process.env.TELEGRAM_BOT_TOKEN),
  telegramWebhookConfigured: bot.isWebhookConfigured()
}));

// Public Guest Self-Practice API. Answers are never included in question-list responses.
const guestRateLimits = new Map();
function guestRateLimit(scope, limit, windowMs) {
  return (req, res, next) => {
    const now = Date.now();
    const key = scope + ":" + req.ip;
    let entry = guestRateLimits.get(key);
    if (!entry || entry.resetAt <= now) entry = { count: 0, resetAt: now + windowMs };
    entry.count += 1;
    guestRateLimits.set(key, entry);
    if (guestRateLimits.size > 5000) {
      for (const [storedKey, stored] of guestRateLimits) {
        if (stored.resetAt <= now) guestRateLimits.delete(storedKey);
      }
      // Bound memory even when a burst contains many distinct active IPs.
      while (guestRateLimits.size > 5000) {
        const oldestKey = guestRateLimits.keys().next().value;
        if (oldestKey === undefined) break;
        guestRateLimits.delete(oldestKey);
      }
    }
    if (entry.count > limit) {
      res.set("Retry-After", String(Math.max(1, Math.ceil((entry.resetAt - now) / 1000))));
      return res.status(429).json({ error: "बहुत अधिक requests हुई हैं। कृपया थोड़ी देर बाद प्रयास करें।" });
    }
    next();
  };
}
const guestReadLimit = guestRateLimit("read", 40, 60 * 1000);
const guestCheckLimit = guestRateLimit("check", 60, 60 * 1000);
const guestSubmitLimit = guestRateLimit("submit", 12, 10 * 60 * 1000);

const learningDoubtLimit = guestRateLimit("learning-doubt", 8, 10 * 60 * 1000);
app.post("/api/learning/doubt", learningDoubtLimit, async (req, res) => {
  try {
    const input = aiLearning.validateDoubtInput(req.body || {});
    const prompt = aiLearning.buildDoubtPrompt(input);
    const answer = await aiAssistant.answerStudyQuestion({ text: prompt, history: [] });
    res.set("Cache-Control", "no-store");
    res.json({ ok: true, answer });
  } catch (error) {
    console.error("AI doubt solver:", error.message);
    res.status(/अपना सवाल/.test(error.message || "") ? 400 : 502).json({ error: error.message || "AI doubt solve नहीं हो सका।" });
  }
});

app.get("/api/learning/revision", requireAdmin, async (req, res) => {
  try {
    if (!db.isConfigured()) return res.status(503).json({ error: "Student performance database अभी उपलब्ध नहीं है।" });
    const studentName = String(req.query.studentName || "").trim().slice(0, 60);
    const cls = String(req.query.cls || "").trim().slice(0, 40);
    if (!studentName || !cls) return res.status(400).json({ error: "विद्यार्थी का नाम और कक्षा जरूरी है।" });
    const attempts = await db.getStudentQuizAttempts({ student_name: studentName, class_name: cls });
    const chapters = aiLearning.buildRevisionPlan(attempts);
    res.set("Cache-Control", "no-store");
    res.json({
      ok: true,
      totalTests: attempts.length,
      weakChapters: chapters.filter(item => item.needs_revision),
      chapters,
      nextStep: chapters.some(item => item.needs_revision)
        ? "सबसे कम accuracy वाले chapter से Smart Practice शुरू करें।"
        : attempts.length ? "बहुत अच्छा! अभी कोई कमजोर chapter नहीं मिला।" : "पहले एक Guest Practice Test दें, फिर revision plan बनेगा।"
    });
  } catch (error) {
    console.error("AI revision plan:", error.message);
    res.status(500).json({ error: "Revision plan load नहीं हो सका।" });
  }
});


const offlinePackLimit = guestRateLimit("offline-pack", 4, 60 * 60 * 1000);
app.get("/api/guest/offline-pack", offlinePackLimit, async (req,res) => {
  try {
    if (!db.isConfigured()) return res.status(503).json({error:"Question Bank अभी उपलब्ध नहीं है।"});
    const filters={cls:String(req.query.cls||"").trim(),subject:String(req.query.subject||"").trim(),chapter:String(req.query.chapter||"").trim()};
    if(Object.values(filters).some(value=>!value)) return res.status(400).json({error:"Class, Subject और Chapter जरूरी हैं।"});
    const count=Math.max(1,Math.min(50,Number.parseInt(req.query.count,10)||50));
    const all=await db.getQuestions();
    const selected=all.filter(q=>String(q.cls)===filters.cls&&String(q.subject)===filters.subject&&String(q.chapter)===filters.chapter)
      .filter(q=>Array.isArray(q.opts)&&q.opts.length===4&&Number.isInteger(Number(q.answer))).slice(0,count);
    if(!selected.length) return res.status(404).json({error:"इस चयन में प्रश्न उपलब्ध नहीं हैं।"});
    res.set("Cache-Control","no-store");
    res.json({filters,savedAt:new Date().toISOString(),questions:selected.map(q=>({id:q.id,hi:q.hi,en:q.en,opts:q.opts,answer:Number(q.answer),explain:q.explain||""}))});
  } catch(error) { console.error("Offline pack:",error.message);res.status(500).json({error:"Offline pack नहीं बन सका।"}); }
});

app.get("/api/guest/catalog", guestReadLimit, async (req, res) => {
  try {
    if (!db.isConfigured()) return res.status(503).json({ error: "Question Bank अभी उपलब्ध नहीं है।" });
    const questions = await db.getQuestions();
    res.set("Cache-Control", "no-store");
    res.json({ catalog: guestQuiz.buildCatalog(questions) });
  } catch (error) {
    console.error("Guest quiz catalog:", error.message);
    res.status(500).json({ error: "Quiz subjects load नहीं हो सके।" });
  }
});

app.get("/api/guest/questions", guestReadLimit, async (req, res) => {
  try {
    if (!db.isConfigured()) return res.status(503).json({ error: "Question Bank अभी उपलब्ध नहीं है।" });
    const filters = {
      cls: String(req.query.cls || "").trim(),
      subject: String(req.query.subject || "").trim(),
      chapter: String(req.query.chapter || "").trim()
    };
    if (Object.values(filters).some(value => !value)) {
      return res.status(400).json({ error: "Class, Subject और Chapter चुनना जरूरी है।" });
    }
    const count = Math.max(1, Math.min(50, Number.parseInt(req.query.count, 10) || 10));
    const mode = String(req.query.mode || "practice").toLowerCase();
    if (!["practice", "exam"].includes(mode)) return res.status(400).json({ error: "Quiz mode मान्य नहीं है।" });
    const allQuestions = await db.getQuestions();
    const selected = guestQuiz.selectQuestions(allQuestions, filters, count);
    if (!selected.availableCount) return res.status(404).json({ error: "इस चयन में अभी कोई उपयोगी MCQ उपलब्ध नहीं है।" });
    const attemptId = guestQuiz.createAttempt(selected.questions, filters, mode);
    res.set("Cache-Control", "no-store");
    res.json({
      attemptId,
      mode,
      questions: selected.questions.map(guestQuiz.toPublicQuestion),
      availableCount: selected.availableCount,
      selectedCount: selected.questions.length
    });
  } catch (error) {
    console.error("Guest quiz questions:", error.message);
    res.status(500).json({ error: "Questions load नहीं हो सके।" });
  }
});

app.post("/api/guest/check", guestCheckLimit, async (req, res) => {
  try {
    const input = req.body || {};
    const questionId = String(input.questionId || "").slice(0, 100);
    const attemptId = String(input.attemptId || "");
    const selectedOption = Number(input.selectedOption);
    if (!questionId || !Number.isInteger(selectedOption) || selectedOption < 0 || selectedOption > 3) {
      return res.status(400).json({ error: "Question या selected answer मान्य नहीं है।" });
    }
    const result = guestQuiz.checkAttemptAnswer(attemptId, questionId, selectedOption);
    res.set("Cache-Control", "no-store");
    res.json(result);
  } catch (error) {
    const status = /session expired|Exam Mode|इस quiz session/.test(error.message) ? 403 : 400;
    res.status(status).json({ error: error.message });
  }
});

app.post("/api/guest/submit", guestSubmitLimit, async (req, res) => {
  try {
    const input = req.body || {};
    const attemptId = String(input.attemptId || "");
    if (!Array.isArray(input.answers) || input.answers.length < 1 || input.answers.length > 50) {
      return res.status(400).json({ error: "Test submission मान्य नहीं है।" });
    }
    const studentName = String(input.studentName || "").trim().slice(0, 60);
    if (!studentName) return res.status(400).json({ error: "विद्यार्थी का नाम जरूरी है।" });
    const activeAttempt = guestQuiz.getAttempt(attemptId);
    const result = guestQuiz.gradeAttempt(attemptId, input.answers);
    const mode = activeAttempt?.mode || "practice";
    const first = result.review[0] || {};
    const attempt = {
      attempt_id: attemptId,
      student_name: studentName,
      class_name: first.cls || "",
      subject: first.subject || "",
      chapter: first.chapter || "",
      mode,
      total: result.total,
      correct: result.correct,
      wrong: result.wrong,
      skipped: result.skipped,
      percentage: result.percentage,
      answers: result.review.map(item => ({
        question_id: item.id, question_text: item.question,
        selected_option: item.selectedOption, correct_option: item.answer,
        is_correct: item.isCorrect
      }))
    };
    let pointsAwarded = 0;
    let earnedBadges = [];
    if (db.isConfigured()) {
      await db.saveStudentQuizAttempt(attempt);
      pointsAwarded = gamification.calculateQuizPoints(result);
      await db.addGamificationPoints({
        attempt_id: attemptId, student_name: studentName, class_name: attempt.class_name,
        subject: attempt.subject, chapter: attempt.chapter, points: pointsAwarded,
        correct: result.correct, total: result.total, percentage: result.percentage
      });
      const events = await db.getGamificationPoints(attempt.class_name);
      const mine = events.filter(row => row.student_name.toLowerCase() === studentName.toLowerCase());
      const days = [...new Set(mine.map(row => String(row.created_at || "").slice(0,10)).filter(Boolean))].sort().reverse();
      let streak = 0;
      const today = new Date().toISOString().slice(0,10);
      let cursor = new Date(today + "T00:00:00Z");
      if (days[0] && days[0] !== today) cursor.setUTCDate(cursor.getUTCDate() - 1);
      for (const day of days) {
        if (day !== cursor.toISOString().slice(0,10)) break;
        streak++; cursor.setUTCDate(cursor.getUTCDate() - 1);
      }
      const stats = {
        attempts: mine.length,
        correct: mine.reduce((sum, row) => sum + Number(row.correct || 0), 0),
        streak, percentage: Number(result.percentage) || 0
      };
      earnedBadges = gamification.getEarnedBadges(stats);
      for (const badge of earnedBadges) {
        await db.addGamificationBadge({
          student_name: studentName, class_name: attempt.class_name,
          badge_code: badge.code, badge_name: badge.name
        });
      }
    }
    // Mark the attempt complete only after all cloud writes succeed. If a
    // transient Supabase error occurs above, the same attempt can be retried.
    guestQuiz.completeAttempt(attemptId);
    res.set("Cache-Control", "no-store");
    res.json({ ok: true, result, cloudSaved: db.isConfigured(), pointsAwarded, earnedBadges });
  } catch (error) {
    console.error("Guest quiz submission:", error.message);
    const clientError = /answer|question|duplicate|option|invalid|session|submit|submission/i.test(error.message);
    res.status(clientError ? 400 : 500).json({ error: clientError ? error.message : "Test result calculate नहीं हो सका।" });
  }
});


app.get("/api/gamification/leaderboard", guestReadLimit, async (req, res) => {
  try {
    if (!db.isConfigured()) return res.status(503).json({ error: "Leaderboard database अभी उपलब्ध नहीं है।" });
    const className = String(req.query.class || "").trim().slice(0,40);
    const period=String(req.query.period||"all");
    if (!["all","daily","weekly","monthly"].includes(period)) return res.status(400).json({error:"Leaderboard period मान्य नहीं है।"});
    const now=new Date();
    const cutoff=period==="daily"?Date.UTC(now.getUTCFullYear(),now.getUTCMonth(),now.getUTCDate())
      :period==="weekly"?Date.now()-7*24*60*60*1000
      :period==="monthly"?Date.UTC(now.getUTCFullYear(),now.getUTCMonth(),1):0;
    const rows = (await db.getGamificationPoints(className)).filter(row=>!cutoff||Date.parse(row.created_at||"")>=cutoff);
    const students = new Map();
    for (const row of rows) {
      const normalizedName = String(row.student_name || "").trim().toLocaleLowerCase();
      const normalizedClass = String(row.class_name || "").trim().toLocaleLowerCase();
      if (!normalizedName || !normalizedClass) continue;
      const key = normalizedClass + "|" + normalizedName;
      const item = students.get(key) || { student_name: row.student_name, class_name: row.class_name, points: 0, quizzes: 0, correct: 0, total: 0 };
      item.points += Number(row.points || 0); item.quizzes += 1;
      item.correct += Number(row.correct || 0); item.total += Number(row.total || 0);
      students.set(key, item);
    }
    const leaderboard = [...students.values()].map(item => ({ ...item, accuracy: Math.round(item.correct / Math.max(1,item.total) * 100) }))
      .sort((a,b) => b.points-a.points || b.accuracy-a.accuracy).slice(0,50);
    res.set("Cache-Control","no-store"); res.json({ leaderboard });
  } catch (error) { console.error("Leaderboard:",error.message); res.status(500).json({error:"Leaderboard load नहीं हो सका।"}); }
});

app.get("/api/gamification/badges", guestReadLimit, async (req,res) => {
  try {
    if (!db.isConfigured()) return res.status(503).json({error:"Badges database अभी उपलब्ध नहीं है।"});
    const lookup=gamification.validateBadgeLookup({studentName:req.query.studentName,className:req.query.class});
    res.set("Cache-Control","no-store");
    res.json({badges:await db.getGamificationBadges(lookup.studentName,lookup.className)});
  } catch(error) {
    if (/विद्यार्थी का नाम जरूरी/.test(error.message||"")) return res.status(400).json({error:error.message});
    console.error("Badges:",error.message); res.status(500).json({error:"Badges load नहीं हो सके।"});
  }
});

app.post("/api/team-battles", requireAdmin, async (req,res) => {
  try {
    if (!db.isConfigured()) return res.status(503).json({error:"Database is not configured"});
    const input={...(req.body||{})};
    if (input.room_mode === true) {
      const password=String(input.room_password||"").trim();
      if (password.length < 4 || password.length > 40) return res.status(400).json({error:"Room password 4 से 40 characters का होना चाहिए।"});
      input.password_hash=crypto.createHash("sha256").update(password).digest("hex");
    }
    const battle=gamification.normalizeBattleInput(input);
    const {room_mode,...battleRecord}=battle;
    const saved=await db.createTeamBattle({...battleRecord,status:"waiting"});
    if (!saved?.id) throw new Error("Battle save नहीं हो सका।");
    if (battle.room_mode) {
      return res.status(201).json({ok:true,battle:{id:saved.id,title:saved.title,class_name:saved.class_name,status:saved.status,subject:battle.teams[0].room_subject,chapter:battle.teams[0].room_chapter}});
    }
    const memberCodes=[];
    for (const team of battle.teams) {
      for (const studentName of team.members) {
        const accessCode=crypto.randomBytes(8).toString("hex").toUpperCase();
        memberCodes.push({
          battle_id:saved.id, student_name:studentName, team_name:team.name,
          code_hash:crypto.createHash("sha256").update(accessCode).digest("hex"),
          access_code:accessCode
        });
      }
    }
    try {
      await db.saveTeamBattleMemberCodes(memberCodes.map(({access_code,...row})=>row));
    } catch (error) {
      await db.updateTeamBattle(saved.id,{status:"cancelled"});
      throw error;
    }
    res.status(201).json({
      ok:true,battle:saved,
      memberCodes:memberCodes.map(({student_name,team_name,access_code})=>({student_name,team_name,access_code}))
    });
  } catch(error) { res.status(/Battle|Room|जरूरी|valid password/i.test(error.message||"")?400:500).json({error:error.message||"Battle create नहीं हो सका।"}); }
});
app.get("/api/team-battles", guestReadLimit, async (req,res) => {
  try {
    if (!db.isConfigured()) return res.status(503).json({error:"Database is not configured"});
    const className=String(req.query.class||"").trim().slice(0,40);
    res.set("Cache-Control","no-store"); res.json({battles:(await db.listTeamBattles(className)).map(({teams,...battle})=>({...battle,room_mode:Boolean(teams?.[0]?.room_password_hash),subject:teams?.[0]?.room_subject||"",chapter:teams?.[0]?.room_chapter||"",teams:(teams||[]).map(team=>({name:team.name,memberCount:(team.members||[]).length}))}))});
  } catch(error) { res.status(500).json({error:"Battles load नहीं हो सके।"}); }
});
app.patch("/api/team-battles/:id", requireAdmin, async (req,res) => {
  try {
    const id=String(req.params.id).slice(0,50),status=String(req.body?.status||"");
    if (!["active","finished","cancelled"].includes(status)) return res.status(400).json({error:"Battle status मान्य नहीं है।"});
    const current=await db.getTeamBattle(id);
    if(!current) return res.status(404).json({error:"Battle नहीं मिला।"});
    if(status==="active") {
      if(current.status!=="waiting") return res.status(409).json({error:"केवल Waiting Room को Start किया जा सकता है।"});
      if(current.teams?.[0]?.room_password_hash) {
        const members=await db.getTeamBattleMembers(id);
        if(!members.length) return res.status(409).json({error:"पहले कम-से-कम एक विद्यार्थी को Waiting Room में Join करने दें।"});
      }
    }
    if(status==="finished" && current.status!=="active") return res.status(409).json({error:"केवल active Quiz Room को Finish किया जा सकता है।"});
    let changes={status,finished_at:status==="finished"?new Date().toISOString():null};
    if(status==="active" && current.teams?.[0]?.room_password_hash) {
      const settings=current.teams[0],allQuestions=await db.getQuestions();
      const selected=guestQuiz.selectQuestions(allQuestions,{cls:current.class_name,subject:settings.room_subject,chapter:settings.room_chapter},20);
      if(!selected.questions.length) return res.status(409).json({error:"इस Chapter में Quiz के लिए कोई valid प्रश्न उपलब्ध नहीं है।"});
      changes.teams=current.teams.map((team,index)=>index===0?{...team,room_question_ids:selected.questions.map(q=>String(q.id))}:team);
    }
    const battle=await db.updateTeamBattle(id,changes);
    if (!battle) return res.status(404).json({error:"Battle नहीं मिला।"});
    res.json({ok:true,battle});
  } catch(error) { res.status(500).json({error:"Battle update नहीं हो सका।"}); }
});
app.post("/api/team-battles/join-room", guestCheckLimit, async (req,res) => {
  try {
    const studentName=String(req.body?.studentName||"").trim().slice(0,60);
    const className=String(req.body?.class_name||"").trim().slice(0,40);
    const password=String(req.body?.roomPassword||"").trim();
    const requestedTeam=String(req.body?.teamName||"").trim();
    if(!studentName || !className || password.length<4 || password.length>40) return res.status(400).json({error:"Student name, Class और room password जरूरी हैं।"});
    const passwordHash=crypto.createHash("sha256").update(password).digest("hex");
    const rooms=await db.listTeamBattles(className);
    const battle=(rooms||[]).find(item=>["waiting","active"].includes(item.status) &&
      item.teams?.[0]?.room_password_hash && safeEqual(item.teams[0].room_password_hash,passwordHash));
    if(!battle) return res.status(403).json({error:"Room नहीं मिला। Class और password जाँचें या Teacher से संपर्क करें।"});
    const teams=(battle.teams||[]).filter(team=>team?.name);
    if(!teams.length) return res.status(409).json({error:"Room में Team सेट नहीं हैं।"});
    const members=await db.getTeamBattleMembers(battle.id);
    const existing=members.find(row=>String(row.student_name).trim().toLocaleLowerCase()===studentName.toLocaleLowerCase());
    const canonicalName=existing?.student_name||studentName;
    if(existing && !teamBattleAuth.verifyRoomMemberCredential(existing.code_hash,passwordHash,canonicalName)) {
      return res.status(403).json({error:"इस नाम का Room membership credential मान्य नहीं है।"});
    }
    if(!existing && battle.status!=="waiting") return res.status(409).json({error:"Quiz शुरू हो चुका है। अब नए विद्यार्थी Join नहीं कर सकते।"});
    const memberHash=teamBattleAuth.hashRoomMemberCredential(passwordHash,canonicalName);
    let teamName=existing?.team_name||requestedTeam;
    if(existing && requestedTeam && requestedTeam!==existing.team_name && battle.status==="waiting") teamName=requestedTeam;
    if(!teamName) {
      const counts=teams.map(team=>({name:team.name,count:members.filter(m=>m.team_name===team.name).length}));
      counts.sort((a,b)=>a.count-b.count);teamName=counts[0].name;
    }
    if(!teams.some(team=>team.name===teamName)) return res.status(400).json({error:"Team A या Team B में से एक चुनें।"});
    if(battle.status==="waiting" && (!existing || existing.team_name!==teamName || !safeEqual(existing.code_hash,memberHash))) {
      await db.saveTeamBattleMemberCodes([{battle_id:battle.id,student_name:canonicalName,team_name:teamName,code_hash:memberHash}]);
    }
    const roster=await db.getTeamBattleMembers(battle.id);
    res.set("Cache-Control","no-store");
    res.json({ok:true,studentName:canonicalName,battle:{id:battle.id,title:battle.title,class_name:battle.class_name,status:battle.status,subject:teams[0].room_subject,chapter:teams[0].room_chapter},
      team:{name:teamName},teams:teams.map(team=>({name:team.name,members:roster.filter(m=>m.team_name===team.name).map(m=>m.student_name)}))});
  } catch(error) { console.error("Team Battle room join:",error.message); res.status(500).json({error:"Room join नहीं हो सका।"}); }
});
app.get("/api/team-battles/:id/room-status", guestReadLimit, async (req,res) => {
  try {
    const id=String(req.params.id).slice(0,50),name=String(req.query.studentName||"").trim().slice(0,60);
    const password=String(req.query.roomPassword||"").trim();
    const battle=await db.getTeamBattle(id);
    const hash=crypto.createHash("sha256").update(password).digest("hex");
    if(!battle?.teams?.[0]?.room_password_hash || !safeEqual(battle.teams[0].room_password_hash,hash)) return res.status(403).json({error:"Room password गलत है।"});
    const members=await db.getTeamBattleMembers(id);
    const mine=members.find(row=>String(row.student_name).trim().toLocaleLowerCase()===name.toLocaleLowerCase());
    if(!mine || !teamBattleAuth.verifyRoomMemberCredential(mine.code_hash,hash,mine.student_name)) return res.status(403).json({error:"आप इस Room में Join नहीं हैं।"});
    const teams=(battle.teams||[]).filter(team=>team?.name);
    res.set("Cache-Control","no-store");
    res.json({status:battle.status,title:battle.title,subject:teams[0]?.room_subject||"",chapter:teams[0]?.room_chapter||"",
      team:mine.team_name,teams:teams.map(team=>({name:team.name,members:members.filter(m=>m.team_name===team.name).map(m=>m.student_name)}))});
  } catch(error) { res.status(500).json({error:"Waiting Room status load नहीं हुआ।"}); }
});
app.post("/api/team-battles/:id/select-team", guestCheckLimit, async (req,res) => {
  try {
    const id=String(req.params.id).slice(0,50),name=String(req.body?.studentName||"").trim().slice(0,60);
    const password=String(req.body?.roomPassword||"").trim(),teamName=String(req.body?.teamName||"").trim();
    const battle=await db.getTeamBattle(id),hash=crypto.createHash("sha256").update(password).digest("hex");
    if(!battle?.teams?.[0]?.room_password_hash || !safeEqual(battle.teams[0].room_password_hash,hash)) return res.status(403).json({error:"Room password गलत है।"});
    if(battle.status!=="waiting") return res.status(409).json({error:"Quiz शुरू हो चुका है। अब Team नहीं बदल सकते।"});
    if(!(battle.teams||[]).some(team=>team.name===teamName)) return res.status(400).json({error:"Team A या Team B चुनें।"});
    const member=await db.getTeamBattleMemberCode(id,name);
    if(!member || !teamBattleAuth.verifyRoomMemberCredential(member.code_hash,hash,member.student_name)) return res.status(403).json({error:"पहले Room Join करें।"});
    const memberHash=teamBattleAuth.hashRoomMemberCredential(hash,member.student_name);
    await db.saveTeamBattleMemberCodes([{battle_id:id,student_name:member.student_name,team_name:teamName,code_hash:memberHash}]);
    res.json({ok:true,team:teamName});
  } catch(error) { res.status(500).json({error:"Team change save नहीं हुआ।"}); }
});
app.get("/api/team-battles/:id/room", requireAdmin, async (req,res) => {
  try {
    const battle=await db.getTeamBattle(String(req.params.id).slice(0,50));
    if(!battle) return res.status(404).json({error:"Room नहीं मिला।"});
    const members=await db.getTeamBattleMembers(battle.id),teams=(battle.teams||[]).filter(team=>team?.name);
    res.set("Cache-Control","no-store");
    res.json({ok:true,battle:{id:battle.id,title:battle.title,class_name:battle.class_name,status:battle.status,subject:teams[0]?.room_subject||"",chapter:teams[0]?.room_chapter||"",
      teams:teams.map(team=>({name:team.name,members:members.filter(m=>m.team_name===team.name).map(m=>m.student_name)}))}});
  } catch(error) { res.status(500).json({error:"Room roster load नहीं हुआ।"}); }
});
app.post("/api/team-battles/:id/join", guestCheckLimit, async (req,res) => {
  try {
    const battle=await db.getTeamBattle(String(req.params.id).slice(0,50));
    if(!battle || battle.status!=="active") return res.status(409).json({error:"यह Team Battle active नहीं है।"});
    const studentName=String(req.body?.studentName||"").trim().slice(0,60);
    const accessCode=String(req.body?.accessCode||"").trim().toUpperCase();
    if(!studentName || !/^[A-F0-9]{16}$/.test(accessCode)) return res.status(400).json({error:"Student name और 16-character access code जरूरी है।"});
    const member=await db.getTeamBattleMemberCode(battle.id,studentName);
    const submittedHash=crypto.createHash("sha256").update(accessCode).digest("hex");
    if(!member || !safeEqual(member.code_hash,submittedHash)) return res.status(403).json({error:"Student name या access code गलत है।"});
    res.set("Cache-Control","no-store");
    res.json({ok:true,battle:{id:battle.id,title:battle.title,class_name:battle.class_name},team:{name:member.team_name}});
  } catch(error) { res.status(500).json({error:"Battle join नहीं हो सका।"}); }
});
app.get("/api/team-battles/:id/questions", guestCheckLimit, async (req,res) => {
  try {
    const id=String(req.params.id).slice(0,50),password=String(req.query.roomPassword||"").trim(),studentName=String(req.query.studentName||"").trim().slice(0,60);
    const battle=await db.getTeamBattle(id),settings=battle?.teams?.[0]||{};
    const hash=crypto.createHash("sha256").update(password).digest("hex");
    if(!battle || battle.status!=="active" || !settings.room_password_hash || !safeEqual(settings.room_password_hash,hash)) return res.status(403).json({error:"Active Quiz Room या password नहीं मिला।"});
    if(!studentName) return res.status(400).json({error:"Room questions खोलने के लिए पहले joined student जरूरी है।"});
    const member=await db.getTeamBattleMemberCode(id,studentName);
    if(!member || !teamBattleAuth.verifyRoomMemberCredential(member.code_hash,hash,member.student_name)) return res.status(403).json({error:"आप इस Quiz Room के joined member नहीं हैं।"});
    const ids=Array.isArray(settings.room_question_ids)?settings.room_question_ids.map(String):[];
    if(!ids.length) return res.status(409).json({error:"इस Room के लिए shared question set तैयार नहीं है।"});
    const byId=new Map((await db.getQuestions()).map(q=>[String(q.id),q]));
    const questions=ids.map(id=>byId.get(id)).filter(q=>q && String(q.cls)===String(battle.class_name) && String(q.subject)===String(settings.room_subject) && String(q.chapter)===String(settings.room_chapter));
    if(questions.length!==ids.length) return res.status(409).json({error:"Quiz के कुछ प्रश्न अब उपलब्ध नहीं हैं। Teacher से Room दोबारा बनाएँ।"});
    const filters={cls:battle.class_name,subject:settings.room_subject,chapter:settings.room_chapter};
    const attemptId=guestQuiz.createAttempt(questions,filters,"exam");
    res.set("Cache-Control","no-store");
    res.json({attemptId,mode:"exam",questions:questions.map(guestQuiz.toPublicQuestion),selectedCount:questions.length});
  } catch(error) { console.error("Team Battle shared questions:",error.message);res.status(500).json({error:"Quiz questions load नहीं हो सके।"}); }
});
app.post("/api/team-battles/:id/answer", guestCheckLimit, async (req,res) => {
  try {
    if (!db.isConfigured()) return res.status(503).json({error:"Database is not configured"});
    const battle=await db.getTeamBattle(String(req.params.id).slice(0,50));
    if (!battle || battle.status!=="active") return res.status(409).json({error:"यह Team Battle active नहीं है।"});
    const studentName=String(req.body?.studentName||"").trim().slice(0,60);
    const accessCode=String(req.body?.roomPassword!==undefined?req.body.roomPassword:req.body?.accessCode||"").trim();
    const questionId=String(req.body?.questionId||"").slice(0,100);
    const attempt=guestQuiz.getAttempt(String(req.body?.attemptId||""));
    const rawSelected=req.body?.selectedOption;
    const selected=typeof rawSelected==="number" ? rawSelected
      : typeof rawSelected==="string" && /^[0-3]$/.test(rawSelected) ? Number(rawSelected) : NaN;
    const roomMode=Boolean(battle.teams?.[0]?.room_password_hash);
    if (!studentName || (roomMode ? accessCode.length<4 || accessCode.length>40 : !/^[A-F0-9]{16}$/.test(accessCode)) || !questionId || !Number.isInteger(selected) || selected<0 || selected>3) return res.status(400).json({error:"Student, room password/access code, question और answer जरूरी हैं।"});
    const member=await db.getTeamBattleMemberCode(battle.id,studentName);
    const submittedHash=crypto.createHash("sha256").update(accessCode).digest("hex");
    const validMember=member && (roomMode
      ? teamBattleAuth.verifyRoomMemberCredential(member.code_hash,submittedHash,member.student_name)
      : safeEqual(member.code_hash,submittedHash));
    if(!validMember) return res.status(403).json({error:"Student name या access code गलत है।"});
    const roomSettings=battle.teams?.[0]||{};
    if (!attempt || attempt.mode !== "exam" || attempt.filters.cls !== battle.class_name ||
        (roomMode && (attempt.filters.subject!==roomSettings.room_subject || attempt.filters.chapter!==roomSettings.room_chapter)) ||
        !attempt.questions.some(item=>String(item.id)===questionId)) {
      return res.status(403).json({error:"यह सवाल आपके موجودہ Battle quiz کا حصہ نہیں ہے۔"});
    }
    const question=(await db.getQuestions()).find(item=>String(item.id)===questionId);
    if (!question) return res.status(404).json({error:"Question नहीं मिला।"});
    if (!gamification.isQuestionInBattleClass(battle, question) ||
        String(question.subject||"")!==attempt.filters.subject ||
        String(question.chapter||"")!==attempt.filters.chapter) {
      return res.status(403).json({error:"यह प्रश्न इस Team Battle की कक्षा का नहीं है।"});
    }
    const isCorrect=selected===Number(question.answer);
    let answer=await db.addTeamBattleAnswer({
      battle_id:battle.id,question_id:questionId,student_name:studentName,
      team_name:member.team_name,selected_option:selected,is_correct:isCorrect,points:isCorrect?10:0
    });
    const alreadySubmitted=!answer;
    if (!answer) answer=await db.getTeamBattleAnswer(battle.id,questionId,studentName);
    if (!answer) return res.status(409).json({error:"इस प्रश्न का उत्तर पहले ही submit हो चुका है।"});
    // Retry-safe recovery if the answer was stored but the points insert failed.
    await db.addGamificationPoints({
      attempt_id: "battle_" + battle.id + "_" + questionId + "_" + studentName.toLowerCase(),
      student_name: studentName, class_name: battle.class_name,
      subject: question.subject || "", chapter: question.chapter || "",
      points: Number(answer.points || 0), correct: answer.is_correct ? 1 : 0,
      total: 1, percentage: answer.is_correct ? 100 : 0
    });
    res.json({ok:true,isCorrect:Boolean(answer.is_correct),points:Number(answer.points||0),alreadySubmitted});
  } catch(error) { console.error("Team Battle answer:",error.message); res.status(500).json({error:"Answer save नहीं हो सका।"}); }
});
app.get("/api/team-battles/:id/score", guestReadLimit, async (req,res) => {
  try {
    const answers=await db.getTeamBattleAnswers(String(req.params.id).slice(0,50));
    const teams=new Map();
    for(const answer of answers){const row=teams.get(answer.team_name)||{team:answer.team_name,points:0,correct:0,answers:0};row.points+=Number(answer.points||0);row.correct+=answer.is_correct?1:0;row.answers++;teams.set(answer.team_name,row);}
    res.set("Cache-Control","no-store");res.json({teams:[...teams.values()].sort((a,b)=>b.points-a.points)});
  } catch(error) { res.status(500).json({error:"Battle score load नहीं हुआ।"}); }
});

app.post("/api/ai/image-questions", requireAdmin, async (req,res) => {
  try {
    const input=req.body||{};
    if (!String(input.cls||"").trim() || !String(input.subject||"").trim() || !String(input.chapter||"").trim()) return res.status(400).json({error:"Class, Subject और Chapter जरूरी हैं।"});
    const questions=await gemini.generateQuestionsFromImage({
      imageData:input.imageData,mimeType:input.mimeType,cls:String(input.cls).slice(0,40),
      subject:String(input.subject).slice(0,60),chapter:String(input.chapter).slice(0,100),
      count:input.count,language:input.language
    });
    res.set("Cache-Control","no-store");res.json({ok:true,questions});
  } catch(error) { console.error("Image question generation:",error.message);res.status(/जरूरी|केवल|Image size/.test(error.message||"")?400:502).json({error:error.message||"Image से प्रश्न नहीं बन सके।"}); }
});

app.get("/api/analytics", requireAdmin, async (req, res) => {
  try {
    if (!db.isConfigured()) return res.status(503).json({ error: "Database is not configured" });
    res.set("Cache-Control", "no-store");
    const [quizzes, responses, questions] = await Promise.all([
      db.getTelegramQuizHistory(),
      db.getAllTelegramQuizResponses(),
      db.getQuestions()
    ]);
    const questionById = new Map(questions.map(q => [String(q.id), q]));
    const quizById = new Map(quizzes.map(q => [String(q.id), q]));
    const students = new Map();
    const quizStats = new Map();
    for (const quiz of quizzes) quizStats.set(String(quiz.id), { id: quiz.id, room: quiz.room, question: quiz.question_text, created_at: quiz.created_at, attempts: 0, correct: 0 });
    for (const response of responses) {
      const quiz = quizById.get(String(response.quiz_id));
      if (!quiz) continue;
      const q = questionById.get(String(quiz.question_id));
      const name = String(response.display_name || "Student").slice(0, 80);
      const key = String(response.user_id);
      const student = students.get(key) || { user_id: key, name, attempts: 0, correct: 0, last_seen: response.created_at || null, subjects: {} };
      student.attempts += 1;
      if (response.is_correct) student.correct += 1;
      if (!student.last_seen || String(response.created_at || "") > String(student.last_seen)) student.last_seen = response.created_at;
      const subject = String(q?.subject || "Unknown");
      student.subjects[subject] ||= { attempts: 0, correct: 0 };
      student.subjects[subject].attempts += 1;
      if (response.is_correct) student.subjects[subject].correct += 1;
      students.set(key, student);
      const stat = quizStats.get(String(response.quiz_id));
      stat.attempts += 1;
      if (response.is_correct) stat.correct += 1;
    }
    const studentRows = [...students.values()].map(x => ({
      ...x, accuracy: Math.round(x.correct / Math.max(1, x.attempts) * 100)
    })).sort((a,b) => b.correct-a.correct || b.accuracy-a.accuracy || b.attempts-a.attempts);
    const quizRows = [...quizStats.values()].map(x => ({
      ...x, accuracy: Math.round(x.correct / Math.max(1, x.attempts) * 100)
    }));
    const totalAttempts = responses.length;
    const correct = responses.filter(x => x.is_correct).length;
    res.json({
      ok: true,
      summary: { students: studentRows.length, quizzes: quizzes.length, attempts: totalAttempts, correct, accuracy: Math.round(correct / Math.max(1, totalAttempts) * 100) },
      students: studentRows,
      quizzes: quizRows.slice(0, 100)
    });
  } catch (error) {
    console.error("Analytics API:", error.message);
    res.status(500).json({ error: "Unable to load quiz analytics" });
  }
});

app.get("/api/student-performance", requireAdmin, async (req, res) => {
  try {
    if (!db.isConfigured()) return res.status(503).json({ error: "Database is not configured" });
    const filters = {
      class_name: String(req.query.class || "").trim(),
      subject: String(req.query.subject || "").trim(),
      chapter: String(req.query.chapter || "").trim()
    };
    const attempts = await db.getStudentQuizAttempts(filters);
    const students = new Map(), chapters = new Map();
    for (const row of attempts) {
      const studentKey = [row.student_name, row.class_name].join("|");
      const student = students.get(studentKey) || {
        name: row.student_name, class_name: row.class_name, attempts: 0,
        total: 0, correct: 0, wrong: 0, skipped: 0, last_attempt: row.created_at
      };
      student.attempts += 1; student.total += Number(row.total || 0);
      student.correct += Number(row.correct || 0); student.wrong += Number(row.wrong || 0);
      student.skipped += Number(row.skipped || 0);
      if (String(row.created_at || "") > String(student.last_attempt || "")) student.last_attempt = row.created_at;
      students.set(studentKey, student);
      const chapterKey = [row.class_name, row.subject, row.chapter].join("|");
      const chapter = chapters.get(chapterKey) || {
        class_name: row.class_name, subject: row.subject, chapter: row.chapter,
        attempts: 0, total: 0, correct: 0
      };
      chapter.attempts += 1; chapter.total += Number(row.total || 0);
      chapter.correct += Number(row.correct || 0); chapters.set(chapterKey, chapter);
    }
    const studentRows = [...students.values()].map(x => ({
      ...x, accuracy: Math.round(x.correct / Math.max(1, x.total) * 100)
    })).sort((a,b) => a.accuracy-b.accuracy || b.attempts-a.attempts);
    const chapterRows = [...chapters.values()].map(x => ({
      ...x, accuracy: Math.round(x.correct / Math.max(1, x.total) * 100),
      needs_revision: x.attempts >= 1 && x.correct / Math.max(1, x.total) < 0.6
    })).sort((a,b) => a.accuracy-b.accuracy);
    const total = attempts.reduce((sum,x)=>sum+Number(x.total||0),0);
    const correct = attempts.reduce((sum,x)=>sum+Number(x.correct||0),0);
    res.set("Cache-Control", "no-store");
    res.json({
      ok: true,
      summary: {
        attempts: attempts.length, students: studentRows.length,
        questions: total, correct,
        accuracy: Math.round(correct / Math.max(1,total) * 100)
      },
      students: studentRows,
      chapters: chapterRows,
      recent: attempts.slice(0, 50)
    });
  } catch (error) {
    console.error("Student performance API:", error.message);
    res.status(500).json({ error: "Unable to load student performance" });
  }
});


app.get("/api/teacher/students", requireAdmin, async (req, res) => {
  try {
    if (!db.isConfigured()) return res.status(503).json({ error: "Database is not configured" });
    const className = String(req.query.class || "").trim().slice(0, 40);
    res.set("Cache-Control", "no-store");
    res.json({ students: await db.getTeacherStudents(className) });
  } catch (error) {
    console.error("Teacher students:", error.message);
    res.status(500).json({ error: "विद्यार्थियों की सूची लोड नहीं हो सकी।" });
  }
});


app.post("/api/teacher/students/bulk", requireAdmin, async (req, res) => {
  try {
    if (!db.isConfigured()) return res.status(503).json({ error: "Database is not configured" });
    const class_name = String(req.body?.class_name || "").trim().slice(0, 40);
    const names = req.body?.names;
    if (!class_name) return res.status(400).json({ error: "कक्षा चुनना जरूरी है।" });
    const uniqueNames = teacherDashboard.normalizeStudentNames(names);
    if (!uniqueNames.length) return res.status(400).json({ error: "कोई मान्य विद्यार्थी का नाम नहीं मिला।" });
    const students = uniqueNames.map(full_name => ({ full_name, class_name, roll_number: null, active: true }));
    const saved = await db.saveTeacherStudents(students);
    res.status(201).json({ ok: true, received: uniqueNames.length, saved: saved.length });
  } catch (error) {
    console.error("Bulk add teacher students:", error.message);
    res.status(/नाम|300|कक्षा/.test(error.message || "") ? 400 : 500).json({ error: error.message || "विद्यार्थियों की सूची सेव नहीं हो सकी।" });
  }
});

app.post("/api/teacher/students", requireAdmin, async (req, res) => {
  try {
    if (!db.isConfigured()) return res.status(503).json({ error: "Database is not configured" });
    const studentInput = teacherDashboard.normalizeStudentInput(req.body || {});
    const student = await db.saveTeacherStudent({ ...studentInput, active: true });
    res.status(201).json({ ok: true, student });
  } catch (error) {
    console.error("Add teacher student:", error.message);
    res.status(/जरूरी/.test(error.message || "") ? 400 : 500).json({ error: error.message || "विद्यार्थी सेव नहीं हो सका।" });
  }
});

app.put("/api/teacher/students/:id", requireAdmin, async (req, res) => {
  try {
    if (!db.isConfigured()) return res.status(503).json({ error: "Database is not configured" });
    const studentInput = teacherDashboard.normalizeStudentInput(req.body || {});
    const student = await db.updateTeacherStudent(String(req.params.id).slice(0, 50), studentInput);
    if (!student) return res.status(404).json({ error: "विद्यार्थी नहीं मिला।" });
    res.json({ ok: true, student });
  } catch (error) {
    console.error("Update teacher student:", error.message);
    res.status(/जरूरी/.test(error.message || "") ? 400 : 500).json({ error: error.message || "विद्यार्थी अपडेट नहीं हो सका।" });
  }
});

app.delete("/api/teacher/students/:id", requireAdmin, async (req, res) => {
  try {
    if (!db.isConfigured()) return res.status(503).json({ error: "Database is not configured" });
    const deleted = await db.deleteTeacherStudent(String(req.params.id).slice(0, 50));
    res.json({ ok: true, deleted });
  } catch (error) {
    console.error("Delete teacher student:", error.message);
    res.status(500).json({ error: "विद्यार्थी हटाया नहीं जा सका।" });
  }
});

app.get("/api/teacher/attendance", requireAdmin, async (req, res) => {
  try {
    if (!db.isConfigured()) return res.status(503).json({ error: "Database is not configured" });
    const className = String(req.query.class || "").trim().slice(0, 40);
    const date = String(req.query.date || "").trim();
    if (!teacherDashboard.isValidIsoDate(date)) {
      return res.status(400).json({ error: "Attendance की सही तारीख चुनें।" });
    }
    res.set("Cache-Control", "no-store");
    res.json({ date, students: await db.getAttendance(className, date) });
  } catch (error) {
    console.error("Teacher attendance:", error.message);
    res.status(500).json({ error: "Attendance लोड नहीं हो सकी।" });
  }
});

app.post("/api/teacher/attendance", requireAdmin, async (req, res) => {
  try {
    if (!db.isConfigured()) return res.status(503).json({ error: "Database is not configured" });
    const normalized = teacherDashboard.normalizeAttendanceInput(req.body || {});
    const saved = await db.saveAttendance(normalized.records);
    res.json({ ok: true, saved: saved.length });
  } catch (error) {
    console.error("Save attendance:", error.message);
    res.status(/मान्य|चुनें/.test(error.message || "") ? 400 : 500).json({ error: error.message || "Attendance सेव नहीं हो सकी।" });
  }
});

app.get("/api/teacher/attendance/report", requireAdmin, async (req, res) => {
  try {
    if (!db.isConfigured()) return res.status(503).json({ error: "Database is not configured" });
    const month = String(req.query.month || "").trim();
    const className = String(req.query.class || "").trim().slice(0, 40);
    if (!teacherDashboard.isValidMonth(month)) return res.status(400).json({ error: "महीना YYYY-MM format में चुनें।" });
    const fromDate = month + "-01";
    const toDate = new Date(Date.UTC(Number(month.slice(0,4)), Number(month.slice(5,7)), 0)).toISOString().slice(0,10);
    const records = await db.getAttendanceReport(className, fromDate, toDate);
    const students = teacherDashboard.summarizeAttendance(records);
    res.set("Cache-Control", "no-store");
    res.json({ month, records: records.length, students });
  } catch (error) {
    console.error("Attendance report:", error.message);
    res.status(500).json({ error: "Attendance report नहीं बन सकी।" });
  }
});

app.get("/api/teacher/live", requireAdmin, async (req, res) => {
  try {
    if (!db.isConfigured()) return res.status(503).json({ error: "Database is not configured" });
    const room = String(req.query.room || DEFAULT_ROOM).toUpperCase().slice(0, 24);
    const sockets = await io.fetchSockets();
    const displays = sockets.filter(item => item.data?.room === room && item.data?.role === "display").length;
    const state = await db.getClassroomState(room);
    const [activeSessions, activeQuizzes, responses] = await Promise.all([
      db.getActiveTelegramQuizSessions(),
      db.getTelegramQuizHistory(),
      db.getRecentTelegramQuizResponses(25)
    ]);
    const active = activeQuizzes.filter(item => item.active);
    const activeIds = new Set(active.map(item => String(item.id)));
    const recentResponses = responses.filter(item => activeIds.has(String(item.quiz_id))).slice(0, 12);
    res.set("Cache-Control", "no-store");
    res.json({
      room, connectedDisplays: displays,
      tv: state ? { connected: displays > 0, question: Number(state.index || 0) + 1, total: Array.isArray(state.questions) ? state.questions.length : 0, showAnswer: Boolean(state.showAnswer), updatedAt: state.updated_at || null } : { connected: displays > 0, question: 0, total: 0, showAnswer: false },
      activeTelegramSessions: activeSessions.length,
      activeTelegramQuizzes: active.length,
      recentTelegramResponses: recentResponses.map(item => ({ name: item.display_name || "Student", correct: Boolean(item.is_correct), time: item.created_at }))
    });
  } catch (error) {
    console.error("Teacher live monitor:", error.message);
    res.status(500).json({ error: "Live monitoring डेटा लोड नहीं हो सका।" });
  }
});

app.get("/api/student-scores", requireAdmin, async (req, res) => {
  try {
    if (!db.isConfigured()) return res.status(503).json({ error: "Database is not configured" });
    res.set("Cache-Control", "no-store");
    res.json({ scores: await db.getClassroomStudentScores() });
  } catch (error) {
    console.error("Student scores API:", error.message);
    res.status(500).json({ error: "Unable to load student scores" });
  }
});
app.delete("/api/student-scores", requireAdmin, async (req, res) => {
  try {
    if (!db.isConfigured()) return res.status(503).json({ error: "Database is not configured" });
    res.json({ ok: true, deleted: await db.deleteAllClassroomStudentScores() });
  } catch (error) {
    console.error("Clear student scores API:", error.message);
    res.status(500).json({ error: "Unable to clear student scores" });
  }
});

app.post("/api/student-scores", requireAdmin, async (req, res) => {
  try {
    if (!db.isConfigured()) return res.status(503).json({ error: "Database is not configured" });
    const input = req.body || {};
    if (["student_name","class_name","subject","chapter"].some(k => !String(input[k] || "").trim())) {
      return res.status(400).json({ error: "Student, Class, Subject और Chapter जरूरी हैं।" });
    }
    const score = {
      id: String(input.id || crypto.randomUUID()).slice(0, 80),
      student_name: String(input.student_name).trim().slice(0, 100),
      class_name: String(input.class_name).trim().slice(0, 40),
      subject: String(input.subject).trim().slice(0, 80),
      chapter: String(input.chapter).trim().slice(0, 120),
      question_text: String(input.question_text || "").slice(0, 2000),
      is_correct: input.is_correct === true,
      created_at: input.created_at && Number.isFinite(Date.parse(input.created_at)) ? new Date(input.created_at).toISOString() : new Date().toISOString()
    };
    res.status(201).json({ ok: true, score: await db.saveClassroomStudentScore(score) });
  } catch (error) {
    console.error("Save student score API:", error.message);
    res.status(500).json({ error: "Unable to save student score" });
  }
});

app.get("/api/questions", requireAdmin, async (req, res) => {
  try {
    if (!db.isConfigured()) return res.status(503).json({ error: "Database is not configured" });
    res.set("Cache-Control", "no-store");
    res.json({ questions: await db.getQuestions() });
  } catch (error) {
    console.error("Questions API:", error.message);
    res.status(500).json({ error: "Unable to load questions" });
  }
});

app.post("/api/ai/generate", requireAdmin, async (req, res) => {
  try {
    const { cls, subject, chapter, count, difficulty, language } = req.body || {};
    if (!String(cls || "").trim() || !String(subject || "").trim() || !String(chapter || "").trim()) {
      return res.status(400).json({ error: "Class, Subject और Chapter जरूरी हैं।" });
    }
    const questions = await gemini.generateQuestions({ cls: String(cls).slice(0,40), subject: String(subject).slice(0,60), chapter: String(chapter).slice(0,100), count, difficulty, language });
    res.set("Cache-Control", "no-store");
    res.json({ ok: true, questions });
  } catch (error) {
    console.error("Gemini generation:", error.message);
    res.status(502).json({ error: error.message || "Question generation failed" });
  }
});

app.post("/api/questions/append", requireAdmin, async (req,res) => {
  try {
    if (!db.isConfigured()) return res.status(503).json({error:"Database is not configured"});
    if (!Array.isArray(req.body?.questions) || req.body.questions.length < 1 || req.body.questions.length > 100) {
      return res.status(400).json({error:"questions array में 1–100 प्रश्न जरूरी हैं।"});
    }
    const questions=await db.appendQuestions(req.body.questions);
    await broadcastQuestionBank();
    res.status(201).json({ok:true,count:questions.length});
  } catch(error) {
    console.error("Append questions API:",error.message);
    res.status(500).json({error:"नए प्रश्न Question Bank में save नहीं हो सके।"});
  }
});

app.put("/api/questions", requireAdmin, async (req, res) => {
  try {
    if (!db.isConfigured()) return res.status(503).json({ error: "Database is not configured" });
    if (!Array.isArray(req.body?.questions)) return res.status(400).json({ error: "questions must be an array" });
    if (req.body.questions.length > 5000) return res.status(413).json({ error: "Question limit exceeded" });
    const questions = await db.saveQuestions(req.body.questions);
    await broadcastQuestionBank();
    res.json({ ok: true, count: questions.length });
  } catch (error) {
    console.error("Save questions API:", error.message);
    res.status(500).json({ error: "Unable to save questions" });
  }
});

app.delete("/api/questions", requireAdmin, async (req, res) => {
  try {
    if (!db.isConfigured()) return res.status(503).json({ error: "Database is not configured" });
    const ids = req.body?.ids;
    if (!Array.isArray(ids) || ids.length < 1 || ids.length > 5000) {
      return res.status(400).json({ error: "ids must be an array containing 1–5000 question IDs" });
    }
    const count = await db.deleteQuestions(ids);
    await broadcastQuestionBank();
    res.json({ ok: true, count });
  } catch (error) {
    console.error("Delete questions API:", error.message);
    res.status(500).json({ error: "Unable to delete questions" });
  }
});

app.post("/telegram/webhook", async (req, res) => {
  if (!WEBHOOK_SECRET || req.get("x-telegram-bot-api-secret-token") !== WEBHOOK_SECRET) {
    return res.sendStatus(401);
  }
  res.sendStatus(200);
  try {
    await bot.handleUpdate(req.body, io);
  } catch (error) {
    console.error("Telegram update failed:", error.message);
  }
});

io.on("connection", socket => {
  socket.on("join-room", async roomValue => {
    const room = String(roomValue || DEFAULT_ROOM).toUpperCase().slice(0, 24);
    for (const joinedRoom of socket.rooms) {
      if (joinedRoom !== socket.id) socket.leave(joinedRoom);
    }
    socket.join(room);
    socket.data.room = room;
    socket.data.role = socket.data.isAdmin ? "teacher" : "display";
    socket.emit("joined", room);
    try {
      const questions = db.isConfigured() ? await db.getQuestions() : [];
      const saved = db.isConfigured() ? await db.getClassroomState(room) : null;
      let state;
      if (saved) {
        const filter = saved.filter || {};
        state = {
          ...saved,
          room,
          questions: questions.filter(q =>
            (!filter.cls || filter.cls === "all" || String(q.cls) === String(filter.cls)) &&
            (!filter.subject || String(q.subject) === String(filter.subject)) &&
            (!filter.chapter || String(q.chapter) === String(filter.chapter)) &&
            (!Array.isArray(filter.subjects) || !filter.subjects.length || filter.subjects.includes(String(q.subject))) &&
            (!Array.isArray(filter.chapters) || !filter.chapters.length || filter.chapters.includes(String(q.chapter)))
          )
        };
        if (!Number.isInteger(state.index) || state.index < 0 || state.index >= state.questions.length) state.index = 0;
      } else {
        state = { questions, index: 0, showAnswer: false, room, language: "both", progress: true };
      }
      socket.emit("class-state", toDisplayState(state));
      if (socket.data.isAdmin) socket.emit("admin-class-state", state);
    } catch (error) {
      console.error("Room initialization:", error.message);
    }
  });

  socket.on("class-state", async payload => {
    if (!socket.data.isAdmin) {
      socket.emit("write-denied", { error: "Teacher admin key required for classroom controls." });
      return;
    }
    if (!payload || typeof payload !== "object" || !payload.state || typeof payload.state !== "object") return;
    const room = String(payload.room || payload.state.room || DEFAULT_ROOM).toUpperCase().slice(0, 24);
    if (!socket.rooms.has(room)) return;
    const state = { ...payload.state, room };
    if (!Array.isArray(state.questions)) return;
    state.index = Math.max(0, Math.min(Number(state.index) || 0, Math.max(0, state.questions.length - 1)));
    try {
      if (db.isConfigured()) await db.saveClassroomState(room, state);
      await broadcastClassroomState(io, room, state);
    } catch (error) {
      console.error("Class state sync:", error.message);
      socket.emit("sync-error", { error: "Classroom state could not be saved." });
    }
  });
});

const port = process.env.PORT || 3000;
server.listen(port, "0.0.0.0", async () => {
  console.log(`Smart Classroom running on ${port}`);
  if (!db.isConfigured()) console.warn("Supabase is not configured; set SUPABASE_URL and SUPABASE_SERVICE_ROLE_KEY.");
  try { await bot.configureWebhook(); }
  catch (error) { console.error("Telegram webhook setup failed:", error.message); }
  try { await bot.recoverActiveQuizRuns(); }
  catch (error) { console.error("Telegram quiz recovery failed:", error.message); }
});
