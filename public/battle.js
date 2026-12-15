(() => {
  const $ = id => document.getElementById(id);
  const state = { battle:null, questions:[], index:0, submitted:false, accessCode:"", catalog:[], className:"" };
  const battleId = new URLSearchParams(location.search).get("battle");
  const esc = value => String(value ?? "").replace(/[&<>"']/g, c => ({"&":"&amp;","<":"&lt;",">":"&gt;",'"':"&quot;","'":"&#39;"}[c]));
  async function api(url, options={}) {
    const response = await fetch(url, options);
    const data = await response.json().catch(() => ({}));
    if (!response.ok) throw new Error(data.error || "Request पूरा नहीं हो सका।");
    return data;
  }
  function notice(message, kind="info") {
    const el=$("battleNotice"); el.textContent=message; el.className="battle-notice "+kind;
  }
  function fillSelect(el, items, placeholder, valueOf=x=>x, labelOf=x=>x) {
    el.innerHTML='<option value="">'+esc(placeholder)+'</option>'+items.map(item=>'<option value="'+esc(valueOf(item))+'">'+esc(labelOf(item))+'</option>').join("");
  }
  function getClassCatalog() { return state.catalog.find(item=>item.name===state.className); }
  function updateSubjects() {
    const cls=getClassCatalog(), subjects=cls?.subjects||[];
    fillSelect($("battleSubject"),subjects,"Subject चुनें",x=>x.name,x=>x.name);
    $("battleSubject").disabled=!subjects.length;
    fillSelect($("battleChapter"),[],"पहले Subject चुनें");
    $("battleChapter").disabled=true;
    if(subjects.some(x=>x.name==="Science")) $("battleSubject").value="Science";
    updateChapters();
  }
  function updateChapters() {
    const cls=getClassCatalog(), subject=(cls?.subjects||[]).find(x=>x.name===$("battleSubject").value);
    const chapters=subject?.chapters||[];
    fillSelect($("battleChapter"),chapters,"Chapter चुनें",x=>x.name,x=>x.name+" ("+x.count+")");
    $("battleChapter").disabled=!chapters.length;
  }
  async function loadBattles() {
    const cls=$("battleClass").value;
    state.className=cls;
    fillSelect($("battleSelect"),[],"Active Battle चुनें");
    if(!cls) return;
    const data=await api("/api/team-battles?class="+encodeURIComponent(cls));
    const active=(data.battles||[]).filter(x=>x.status==="active");
    fillSelect($("battleSelect"),active,"Active Battle चुनें",x=>x.id,x=>x.title||"Team Battle");
    if(!active.length) notice("इस Class में अभी कोई Active Battle नहीं है। Teacher से Battle Start करवाएँ।","warn");
    else notice(active.length+" Active Battle मिला। अपना Battle चुनें।","success");
  }
  async function loadCatalog() {
    const data=await api("/api/guest/catalog");
    state.catalog=data.catalog||[];
    if(battleId) {
      const battles=await api("/api/team-battles");
      const selected=(battles.battles||[]).find(x=>String(x.id)===String(battleId));
      if(!selected) throw new Error("यह Battle नहीं मिला। Teacher से नया Join Link लें।");
      if(selected.status!=="active") throw new Error(selected.status==="waiting"?"Teacher ने अभी Battle Start नहीं किया है।":"यह Battle अब Active नहीं है।");
      state.className=selected.class_name;
      $("battleClassWrap").classList.add("hidden");
      $("battleSelectWrap").classList.add("hidden");
      $("battleClass").value=state.className;
      state.battle=selected;
      notice((selected.title||"Team Battle")+" • "+state.className+" • Active","success");
    } else {
      fillSelect($("battleClass"),["Class 6","Class 7","Class 8","Class 9","Class 10"],"Class चुनें");
    }
    updateSubjects();
  }
  async function join() {
    const name=$("battleStudent").value.trim();
    state.accessCode=$("battleAccessCode").value.trim().toUpperCase();
    if(!name) throw new Error("अपना नाम लिखें।");
    if(!/^[A-F0-9]{16}$/.test(state.accessCode)) throw new Error("Personal Access Code में 16 अक्षर/अंक होने चाहिए।");
    if(!state.battle) {
      if(!$("battleClass").value) throw new Error("अपनी Class चुनें।");
      if(!$("battleSelect").value) throw new Error("Active Battle चुनें।");
      const list=await api("/api/team-battles?class="+encodeURIComponent($("battleClass").value));
      state.battle=(list.battles||[]).find(x=>String(x.id)===$("battleSelect").value&&x.status==="active");
    }
    if(!state.battle) throw new Error("यह Battle अब Active नहीं है। Page Refresh करके दोबारा कोशिश करें।");
    const subject=$("battleSubject").value, chapter=$("battleChapter").value;
    if(!subject||!chapter) throw new Error("Subject और Chapter चुनें।");
    const joined=await api("/api/team-battles/"+encodeURIComponent(state.battle.id)+"/join",{
      method:"POST",headers:{"Content-Type":"application/json"},
      body:JSON.stringify({studentName:name,accessCode:state.accessCode})
    });
    const params=new URLSearchParams({cls:state.className,subject,chapter,count:"20",mode:"exam"});
    const quiz=await api("/api/guest/questions?"+params);
    state.questions=quiz.questions||[];
    state.attemptId=quiz.attemptId;
    if(!state.questions.length) throw new Error("इस Chapter में अभी प्रश्न उपलब्ध नहीं हैं। दूसरा Chapter चुनें।");
    state.index=0;
    $("battleJoinCard").classList.add("hidden");
    $("battlePlay").classList.remove("hidden");
    $("battleTeamName").textContent=joined.team.name+" • "+(state.battle.title||"Team Battle");
    renderQuestion();
  }
  function renderQuestion() {
    const q=state.questions[state.index], total=state.questions.length;
    state.submitted=false;
    const progress=Math.round(state.index/total*100);
    $("battleQuestionCount").textContent="Question "+(state.index+1)+" of "+total;
    $("battleProgressText").textContent=progress+"%";
    $("battleProgressBar").style.width=progress+"%";
    $("battleQuestion").textContent=q.hi||q.en||"Question";
    $("battleFeedback").textContent="";
    $("battleNext").disabled=true;
    $("battleNext").innerHTML=state.index===total-1?"Finish Battle ✓":"Next Question →";
    $("battleOptions").innerHTML=q.opts.map((option,i)=>'<button type="button" class="battle-answer" data-answer="'+i+'"><span class="battle-option-letter">'+String.fromCharCode(65+i)+'</span><span>'+esc(option)+'</span></button>').join("");
  }
  async function submitAnswer(button) {
    if(state.submitted||!state.battle) return;
    state.submitted=true;
    const buttons=[...$("battleOptions").querySelectorAll("button")];
    buttons.forEach(item=>item.disabled=true);
    button.classList.add("selected");
    try {
      const q=state.questions[state.index];
      const data=await api("/api/team-battles/"+encodeURIComponent(state.battle.id)+"/answer",{
        method:"POST",headers:{"Content-Type":"application/json"},
        body:JSON.stringify({studentName:$("battleStudent").value.trim(),accessCode:state.accessCode,questionId:q.id,attemptId:state.attemptId,selectedOption:Number(button.dataset.answer)})
      });
      $("battleFeedback").textContent=data.alreadySubmitted?"इस सवाल का जवाब पहले ही जमा हो चुका है।":data.isCorrect?"✓ सही जवाब! +"+data.points+" points":"अभी सही जवाब नहीं। अगला सवाल जारी रखें।";
      $("battleFeedback").className="battle-feedback "+(data.isCorrect?"correct":"");
      button.classList.add(data.isCorrect?"correct":"incorrect");
      $("battleNext").disabled=false;
    } catch(error) {
      $("battleFeedback").textContent=error.message;
      $("battleFeedback").className="battle-feedback error";
      buttons.forEach(item=>item.disabled=false);
      state.submitted=false;
    }
  }
  $("battleJoin").addEventListener("click",async()=>{
    const button=$("battleJoin");button.disabled=true;button.textContent="Joining…";
    try{await join();}catch(error){notice(error.message,"error");}
    finally{button.disabled=false;button.innerHTML='Join Battle <span>→</span>';}
  });
  $("battleClass").addEventListener("change",async()=>{
    state.battle=null;state.className=$("battleClass").value;updateSubjects();
    try{await loadBattles();}catch(error){notice(error.message,"error");}
  });
  $("battleSubject").addEventListener("change",updateChapters);
  $("battleOptions").addEventListener("click",event=>{
    const button=event.target.closest("[data-answer]");
    if(button) submitAnswer(button);
  });
  $("battleNext").addEventListener("click",()=>{
    if(state.index<state.questions.length-1){state.index++;renderQuestion();return;}
    $("battlePlay").classList.add("hidden");$("battleFinal").classList.remove("hidden");
    $("battleProgressBar").style.width="100%";
  });
  loadCatalog().catch(error=>notice(error.message,"error"));
})();