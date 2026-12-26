(() => {
  const $ = id => document.getElementById(id);
  const state = {
    catalog: [], questions: [], filters: {}, attemptId: "", mode: "practice", index: 0,
    answers: new Map(), checked: new Set(), checkResult: null,
    timerId: null, deadline: 0, durationSeconds: 0, submitting: false, lastResult: null
  };
  const letters = ["A", "B", "C", "D"];
  const escapeHtml = value => String(value ?? "").replace(/[&<>"']/g, char => ({ "&":"&amp;","<":"&lt;",">":"&gt;",'"':"&quot;","'":"&#39;" }[char]));
  const getHistory = () => { try { return JSON.parse(localStorage.getItem("sc_guest_history") || "[]").slice(0,20); } catch { return []; } };
  const saveHistory = item => {
    const history = [item, ...getHistory()].slice(0,20);
    try { localStorage.setItem("sc_guest_history", JSON.stringify(history)); } catch {}
    renderHistory();
  };
  async function api(url, options = {}) {
    const response = await fetch(url, { cache:"no-store", ...options, headers:{ "Content-Type":"application/json", ...(options.headers || {}) } });
    const data = await response.json().catch(() => ({}));
    if (!response.ok) throw new Error(data.error || "Request पूरा नहीं हो सका।");
    return data;
  }
  function toast(message) {
    $("toast").textContent = message;
    $("toast").classList.add("show");
    setTimeout(() => $("toast").classList.remove("show"), 2400);
  }
  function setOptions(select, items, placeholder, selectedValue = "") {
    select.innerHTML = "";
    const first = document.createElement("option");
    first.value = ""; first.textContent = placeholder; select.append(first);
    items.forEach(item => {
      const option = document.createElement("option");
      option.value = item.value; option.textContent = item.label; select.append(option);
    });
    if (items.some(item => item.value === selectedValue)) select.value = selectedValue;
  }
  function currentClass() { return state.catalog.find(item => item.name === $("classSelect").value); }
  function currentSubject() { return currentClass()?.subjects.find(item => item.name === $("subjectSelect").value); }
  function updateSubjects() {
    const cls = currentClass();
    setOptions($("subjectSelect"), (cls?.subjects || []).map(item => ({value:item.name,label:item.name})), cls ? "विषय चुनें" : "पहले कक्षा चुनें");
    $("subjectSelect").disabled = !cls;
    updateChapters();
  }
  function updateChapters() {
    const subject = currentSubject();
    setOptions($("chapterSelect"), (subject?.chapters || []).map(item => ({value:item.name,label:item.name+" ("+item.count+")"})), subject ? "अध्याय चुनें" : "पहले विषय चुनें");
    $("chapterSelect").disabled = !subject;
    updateAvailable();
  }
  function updateAvailable() {
    const subject = currentSubject();
    const chapter = subject?.chapters.find(item => item.name === $("chapterSelect").value);
    $("availableInfo").textContent = chapter ? chapter.count+" प्रश्न उपलब्ध हैं। आपकी चुनी संख्या उपलब्ध प्रश्नों के अनुसार रखी जाएगी।" : "Question Bank से अध्याय के प्रश्न उपलब्ध होंगे।";
    $("startBtn").disabled = !($("studentName").value.trim() && currentClass() && subject && chapter);
  }
  function renderHistory() {
    const history = getHistory();
    $("historyList").innerHTML = history.length ? history.map(item => {
      const date = new Date(item.date);
      return '<div class="history-row"><div><b>'+escapeHtml(item.chapter)+'</b><small>'+escapeHtml(item.name)+' • '+escapeHtml(item.cls)+' • '+escapeHtml(item.subject)+' • '+(Number.isNaN(date.getTime())?"":date.toLocaleString())+'</small></div><div><small>'+escapeHtml(item.mode === "exam" ? "Exam Mode" : "Practice Mode")+'</small><small>'+item.correct+'/'+item.total+' सही</small></div><div class="history-score">'+item.percentage+'%</div></div>';
    }).join("") : '<p class="empty-state">अभी कोई टेस्ट नहीं दिया गया है।</p>';
  }
  function showPanel(panel) {
    ["setupPanel","historyPanel","testPanel","resultPanel"].forEach(id => $(id).classList.toggle("hidden", id !== panel));
    $("learningPanel").classList.toggle("hidden", panel === "testPanel");
  }
  function selectedMode() { return document.querySelector('input[name="mode"]:checked')?.value || "practice"; }
  function updateModeUI() {
    state.mode = selectedMode();
    document.querySelectorAll(".mode-option").forEach(label => label.classList.toggle("selected", label.querySelector("input").checked));
    $("durationField").classList.toggle("hidden", state.mode !== "exam");
  }
  async function startTest(event) {
    event.preventDefault();
    $("setupError").textContent = "";
    const name = $("studentName").value.trim().slice(0,60);
    const cls = $("classSelect").value, subject = $("subjectSelect").value, chapter = $("chapterSelect").value;
    if (!name || !cls || !subject || !chapter) return;
    const count = Number($("countSelect").value);
    $("startBtn").disabled = true; $("startBtn").textContent = "Questions लोड हो रहे हैं…";
    try {
      const mode = selectedMode();
      const query = new URLSearchParams({cls,subject,chapter,count:String(count),mode});
      const data = await api("/api/guest/questions?"+query.toString());
      state.questions = data.questions || [];
      state.attemptId = String(data.attemptId || "");
      if (!state.attemptId) throw new Error("Quiz session create नहीं हो सका। फिर कोशिश करें।");
      if (!state.questions.length) throw new Error("इस अध्याय में अभी प्रश्न उपलब्ध नहीं हैं।");
      state.filters = {cls,subject,chapter};
      state.mode = selectedMode();
      state.index = 0; state.answers = new Map(); state.checked = new Set(); state.checkResult = null; state.submitting = false; state.lastResult = null;
      const actualName = name;
      try { localStorage.setItem("sc_guest_profile", JSON.stringify({name:actualName,cls})); } catch {}
      $("testModeLabel").textContent = state.mode === "exam" ? "EXAM MODE" : "PRACTICE MODE";
      $("testTitle").textContent = subject+" Test";
      $("testSubtitle").textContent = cls+" • "+chapter+" • "+state.questions.length+" Questions";
      $("timerChip").classList.toggle("hidden", state.mode !== "exam");
      $("checkAnswer").classList.toggle("hidden", state.mode !== "practice");
      $("questionNav").classList.toggle("hidden", state.mode !== "exam");
      $("submitTest").classList.toggle("hidden", state.mode !== "exam");
      $("nextQuestion").classList.add("hidden");
      showPanel("testPanel");
      renderQuestion();
      if (state.mode === "exam") startTimer(Number($("durationSelect").value)*60);
    } catch (error) {
      $("setupError").textContent = error.message;
    } finally {
      $("startBtn").disabled = false; $("startBtn").innerHTML = 'टेस्ट शुरू करें <span>→</span>';
      updateAvailable();
    }
  }
  function renderQuestion() {
    const question = state.questions[state.index];
    if (!question) return;
    $("questionCounter").textContent = "Question "+(state.index+1)+" of "+state.questions.length;
    $("questionNumber").textContent = String(state.index+1).padStart(2,"0");
    $("answeredCounter").textContent = state.answers.size+" answered";
    $("progressFill").style.width = ((state.index+1)/state.questions.length*100)+"%";
    $("questionHi").textContent = question.hi || question.en || "Question";
    $("questionEn").textContent = question.hi && question.en ? question.en : "";
    $("questionEn").classList.toggle("hidden", !question.hi || !question.en);
    $("optionsList").innerHTML = "";
    question.opts.forEach((option,index) => {
      const button = document.createElement("button");
      button.type = "button"; button.className = "option-btn";
      button.innerHTML = '<span class="option-letter">'+letters[index]+'</span><span>'+escapeHtml(option)+'</span>';
      const selected = state.answers.get(String(question.id));
      if (selected === index) button.classList.add("selected");
      if (state.mode === "practice" && state.checked.has(String(question.id))) {
        button.disabled = true;
        if (state.checkResult && state.checkResult.answer === index) button.classList.add("correct");
        else if (selected === index && state.checkResult && !state.checkResult.correct) button.classList.add("wrong");
      }
      button.addEventListener("click", () => chooseOption(index));
      $("optionsList").append(button);
    });
    $("feedbackBox").className = "feedback-box hidden";
    $("feedbackBox").textContent = "";
    if (state.mode === "practice" && state.checked.has(String(question.id)) && state.checkResult) {
      $("feedbackBox").className = "feedback-box "+(state.checkResult.correct?"good":"bad");
      $("feedbackBox").textContent = (state.checkResult.correct ? "✓ सही जवाब! " : "✕ सही जवाब: "+letters[state.checkResult.answer]+". ") + (state.checkResult.explain || "अच्छा प्रयास जारी रखें।");
    }
    $("checkAnswer").classList.toggle("hidden", state.mode !== "practice" || state.checked.has(String(question.id)));
    $("nextQuestion").classList.toggle("hidden", state.mode !== "practice" || !state.checked.has(String(question.id)));
    $("skipQuestion").classList.toggle("hidden", state.mode !== "practice" || state.checked.has(String(question.id)));
    $("prevQuestion").classList.toggle("hidden", state.mode !== "exam" || state.index === 0);
    $("submitTest").textContent = state.index === state.questions.length-1 ? "Test Submit करें" : "Submit Test";
    renderQuestionNav();
  }
  function chooseOption(index) {
    const question = state.questions[state.index];
    if (state.mode === "practice" && state.checked.has(String(question.id))) return;
    state.answers.set(String(question.id), index);
    renderQuestion();
  }
  async function checkAnswer() {
    const question = state.questions[state.index];
    const selected = state.answers.get(String(question.id));
    if (selected === undefined) return toast("पहले एक विकल्प चुनें।");
    $("checkAnswer").disabled = true;
    try {
      const result = await api("/api/guest/check", {method:"POST",body:JSON.stringify({attemptId:state.attemptId,questionId:question.id,selectedOption:selected})});
      state.checkResult = result; state.checked.add(String(question.id));
      renderQuestion();
    } catch (error) { toast(error.message); }
    finally { $("checkAnswer").disabled = false; }
  }
  function nextQuestion() {
    state.checkResult = null;
    if (state.index < state.questions.length-1) { state.index += 1; renderQuestion(); }
    else finishTest();
  }
  function renderQuestionNav() {
    if (state.mode !== "exam") return;
    $("questionNav").innerHTML = "";
    state.questions.forEach((question,index) => {
      const button = document.createElement("button");
      button.type = "button"; button.className = "nav-dot"+(index===state.index?" current":"")+(state.answers.has(String(question.id))?" done":"");
      button.textContent = String(index+1); button.title = "Question "+(index+1);
      button.addEventListener("click",()=>{state.index=index;renderQuestion()});
      $("questionNav").append(button);
    });
  }
  function startTimer(seconds) {
    stopTimer(); state.durationSeconds = seconds; state.deadline = Date.now()+seconds*1000;
    updateTimer();
    state.timerId = setInterval(() => {
      const remaining = Math.max(0,Math.ceil((state.deadline-Date.now())/1000));
      $("timerText").textContent = String(Math.floor(remaining/60)).padStart(2,"0")+":"+String(remaining%60).padStart(2,"0");
      if (remaining <= 0) { stopTimer(); toast("समय पूरा हुआ। Test submit हो रहा है।"); finishTest(); }
    },250);
  }
  function updateTimer() {
    const remaining = Math.max(0,Math.ceil((state.deadline-Date.now())/1000));
    $("timerText").textContent = String(Math.floor(remaining/60)).padStart(2,"0")+":"+String(remaining%60).padStart(2,"0");
  }
  function stopTimer() { if (state.timerId) clearInterval(state.timerId); state.timerId = null; }
  async function finishTest() {
    if (state.submitting || !state.questions.length) return;
    state.submitting = true; stopTimer();
    $("submitTest").disabled = true; $("nextQuestion").disabled = true; $("checkAnswer").disabled = true;
    const answers = state.questions.map(question => ({
      id:String(question.id),
      selectedOption:state.answers.has(String(question.id)) ? state.answers.get(String(question.id)) : null
    }));
    try {
      const profile = (()=>{try{return JSON.parse(localStorage.getItem("sc_guest_profile")||"{}")}catch{return {}}})();
      const data = await api("/api/guest/submit", {method:"POST",body:JSON.stringify({attemptId:state.attemptId,answers,studentName:profile.name||"Student",mode:state.mode})});
      state.lastResult = data.result;
      state.lastRewards = { pointsAwarded: data.pointsAwarded || 0, earnedBadges: data.earnedBadges || [] };
      saveHistory({
        name:profile.name||"Student",cls:state.filters.cls,subject:state.filters.subject,chapter:state.filters.chapter,
        mode:state.mode,total:data.result.total,correct:data.result.correct,percentage:data.result.percentage,date:new Date().toISOString()
      });
      renderResult(data.result);
      showPanel("resultPanel");
      loadRevisionPlan();
    } catch (error) {
      toast(error.message); state.submitting = false;
      if (state.mode === "exam") startTimer(Math.max(1,Math.ceil((state.deadline-Date.now())/1000)));
    } finally {
      $("submitTest").disabled = false; $("nextQuestion").disabled = false; $("checkAnswer").disabled = false;
    }
  }
  function renderResult(result) {
    $("resultHeading").textContent = result.percentage >= 80 ? "शानदार प्रदर्शन!" : result.percentage >= 50 ? "अच्छी कोशिश!" : "अभ्यास जारी रखें!";
    $("resultSubtitle").textContent = state.filters.cls+" • "+state.filters.subject+" • "+state.filters.chapter;
    $("scorePercent").textContent = result.percentage+"%";
    $("resultTotal").textContent = result.total; $("resultCorrect").textContent = result.correct;
    $("resultWrong").textContent = result.wrong; $("resultSkipped").textContent = result.skipped;
    const rewards=state.lastRewards||{pointsAwarded:0,earnedBadges:[]};
    const rewardBox=$("rewardSummary");
    if(rewardBox) rewardBox.innerHTML='<b>⭐ +'+Number(rewards.pointsAwarded||0)+' Points</b>'+(rewards.earnedBadges?.length?'<div>'+rewards.earnedBadges.map(badge=>'<span class="badge-chip">🏅 '+escapeHtml(badge.name)+'</span>').join(" ")+'</div>':'<small>अभ्यास जारी रखें और नए Badges कमाएँ।</small>');
    $("reviewList").innerHTML = result.review.map((item,index) => {
      const status = item.isCorrect ? "सही जवाब" : item.selectedOption === null ? "छोड़ा गया" : "गलत जवाब";
      return '<article class="review-item '+(item.isCorrect?"good":"bad")+'"><h4>'+(index+1)+'. '+escapeHtml(item.questionHi||item.questionEn)+'</h4>'+(item.questionHi&&item.questionEn?'<p>'+escapeHtml(item.questionEn)+'</p>':'')+'<p class="review-status">'+status+'</p><p>आपका जवाब: '+(item.selectedOption===null?"नहीं दिया":letters[item.selectedOption]+". "+escapeHtml(item.opts[item.selectedOption]))+'</p><p>सही जवाब: <b>'+letters[item.answer]+". "+escapeHtml(item.opts[item.answer])+'</b></p>'+(item.explain?'<p>Explanation: '+escapeHtml(item.explain)+'</p>':'')+'</article>';
    }).join("");
  }
  function exitTest() {
    if (!confirm("क्या आप टेस्ट छोड़ना चाहते हैं? अभी तक के जवाब सेव नहीं होंगे।")) return;
    stopTimer(); state.questions=[]; state.attemptId=""; state.submitting=false; showPanel("setupPanel"); $("historyPanel").classList.remove("hidden");
  }
  function resetToSetup() {
    stopTimer(); state.questions=[]; state.attemptId=""; state.submitting=false; showPanel("setupPanel"); $("historyPanel").classList.remove("hidden");
    window.scrollTo({top:0,behavior:"smooth"});
  }
  let revisionPlanCache = [];
  async function loadRevisionPlan() {
    const name = $("studentName").value.trim().slice(0,60);
    const cls = $("classSelect").value;
    if (!name || !cls) { toast("पहले विद्यार्थी का नाम और कक्षा भरें।"); return; }
    const adminKey = localStorage.getItem("sc_admin_key") || "";
    if (!adminKey) {
      revisionPlanCache = [];
      $("revisionPlan").innerHTML = '<p class="empty-state">Student performance report देखने के लिए Teacher को Admin Key से access देना होगा।</p>';
      $("smartPracticeBtn").classList.add("hidden");
      return;
    }
    $("revisionPlan").innerHTML = '<p class="learning-loading">आपका performance देखा जा रहा है…</p>';
    $("loadRevisionBtn").disabled = true;
    try {
      const query = new URLSearchParams({studentName:name,cls});
      const data = await api("/api/learning/revision?"+query.toString(), {headers:{"X-Admin-Key":adminKey}});
      revisionPlanCache = data.weakChapters || [];
      const rows = data.chapters || [];
      $("revisionPlan").innerHTML = rows.length
        ? rows.map((item,index) => '<div class="revision-row"><div><b>'+escapeHtml(item.chapter)+'</b><small>'+escapeHtml(item.subject)+' • '+item.tests+' test</small></div><strong class="'+(item.needs_revision?'revision-weak':'revision-good')+'">'+item.accuracy+'%</strong></div>').join("")
        : '<p class="empty-state">'+escapeHtml(data.nextStep)+'</p>';
      if (!rows.length) $("revisionPlan").innerHTML = '<p class="empty-state">'+escapeHtml(data.nextStep)+'</p>';
      $("smartPracticeBtn").classList.toggle("hidden", !revisionPlanCache.length);
      if (data.totalTests === 0) $("revisionPlan").innerHTML = '<p class="empty-state">'+escapeHtml(data.nextStep)+'</p>';
    } catch (error) {
      $("revisionPlan").innerHTML = '<p class="error-text">'+escapeHtml(error.message)+'</p>';
      $("smartPracticeBtn").classList.add("hidden");
    } finally { $("loadRevisionBtn").disabled = false; }
  }
  async function startSmartPractice() {
    const target = revisionPlanCache[0];
    if (!target) return;
    $("classSelect").value = target.class_name;
    updateSubjects();
    $("subjectSelect").value = target.subject;
    updateChapters();
    $("chapterSelect").value = target.chapter;
    $("countSelect").value = "10";
    document.querySelector('input[name="mode"][value="practice"]').checked = true;
    updateModeUI(); updateAvailable();
    await startTest({preventDefault(){}});
  }
  async function askAiDoubt(event) {
    event.preventDefault();
    const question = $("doubtQuestion").value.trim();
    if (!question) return;
    const cls = $("classSelect").value, subject = $("subjectSelect").value, chapter = $("chapterSelect").value;
    $("askDoubtBtn").disabled = true;
    $("doubtAnswer").textContent = "AI आपके सवाल को समझ रहा है…";
    try {
      const data = await api("/api/learning/doubt", {method:"POST",body:JSON.stringify({
        question, cls, subject, chapter, language:$("doubtLanguage").value
      })});
      $("doubtAnswer").classList.add("ai-rich-answer");
      $("doubtAnswer").innerHTML = window.SmartClassroomAIFormat ? window.SmartClassroomAIFormat.renderMarkdown(data.answer || "AI ने उत्तर नहीं दिया।") : escapeHtml(data.answer || "AI ने उत्तर नहीं दिया।");
    } catch (error) {
      $("doubtAnswer").textContent = error.message;
    } finally { $("askDoubtBtn").disabled = false; }
  }

  async function init() {
    try {
      const data = await api("/api/guest/catalog");
      state.catalog = data.catalog || [];
      setOptions($("classSelect"),state.catalog.map(item=>({value:item.name,label:item.name})),"कक्षा चुनें");
      try {
        const profile = JSON.parse(localStorage.getItem("sc_guest_profile")||"{}");
        if (profile.name) $("studentName").value = profile.name;
        if (profile.cls) $("classSelect").value = profile.cls;
      } catch {}
      updateSubjects(); updateAvailable();
      if ($("classSelect").value) updateSubjects();
      $("startBtn").disabled = true;
    } catch (error) {
      $("setupError").textContent = error.message;
    }
    renderHistory();
    if ($("studentName").value.trim() && $("classSelect").value) loadRevisionPlan();
  }
  $("setupForm").addEventListener("submit",startTest);
  $("classSelect").addEventListener("change",updateSubjects);
  $("subjectSelect").addEventListener("change",updateChapters);
  $("chapterSelect").addEventListener("change",updateAvailable);
  $("studentName").addEventListener("input",updateAvailable);
  document.querySelectorAll('input[name="mode"]').forEach(input=>input.addEventListener("change",updateModeUI));
  $("checkAnswer").addEventListener("click",checkAnswer);
  $("nextQuestion").addEventListener("click",nextQuestion);
  $("skipQuestion").addEventListener("click",nextQuestion);
  $("prevQuestion").addEventListener("click",()=>{if(state.index>0){state.index-=1;renderQuestion()}});
  $("submitTest").addEventListener("click",()=>{if(confirm("क्या आप अपना टेस्ट submit करना चाहते हैं?"))finishTest()});
  $("exitTest").addEventListener("click",exitTest);
  $("retryTest").addEventListener("click",()=>{if(state.lastResult){$("classSelect").value=state.filters.cls;updateSubjects();$("subjectSelect").value=state.filters.subject;updateChapters();$("chapterSelect").value=state.filters.chapter;$("studentName").value=(JSON.parse(localStorage.getItem("sc_guest_profile")||"{}").name||"");updateAvailable();$("countSelect").value=String(state.questions.length);startTest(new Event("submit",{cancelable:true}))}});
  $("newTest").addEventListener("click",resetToSetup);
  $("clearHistory").addEventListener("click",()=>{if(confirm("इस ब्राउज़र की पूरी test history साफ करें?")){localStorage.removeItem("sc_guest_history");renderHistory()}});
  $("doubtForm").addEventListener("submit",askAiDoubt);
  $("loadRevisionBtn").addEventListener("click",loadRevisionPlan);
  $("smartPracticeBtn").addEventListener("click",startSmartPractice);
  updateModeUI(); init();
})();
