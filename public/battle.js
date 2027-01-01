(() => {
  const $ = id => document.getElementById(id);
  const state = { battle:null, questions:[], index:0, submitted:false, roomPassword:"", studentName:"", className:"", attemptId:"", teamName:"", pollTimer:null, starting:false };
  const esc = value => String(value ?? "").replace(/[&<>"']/g, c => ({"&":"&amp;","<":"&lt;",">":"&gt;",'"':"&quot;","'":"&#39;"}[c]));
  async function api(url, options={}) {
    const response=await fetch(url,{cache:"no-store",...options,headers:{"Content-Type":"application/json",...(options.headers||{})}});
    const data=await response.json().catch(()=>({}));
    if(!response.ok)throw new Error(data.error||"Request पूरा नहीं हो सका।");
    return data;
  }
  function notice(message,kind="info") {
    const el=$("battleNotice");el.textContent=message;el.className="battle-notice "+kind;
  }
  function renderRoster(teams=[]) {
    const a=teams.find(t=>t.name==="Team A"),b=teams.find(t=>t.name==="Team B");
    const am=a?.members||[],bm=b?.members||[];
    $("teamAMembers").innerHTML=am.length?am.map(n=>"<li>"+esc(n)+"</li>").join(""):"<li>अभी कोई नहीं</li>";
    $("teamBMembers").innerHTML=bm.length?bm.map(n=>"<li>"+esc(n)+"</li>").join(""):"<li>अभी कोई नहीं</li>";
    $("teamACount").textContent=am.length+" students";
    $("teamBCount").textContent=bm.length+" students";
    document.querySelectorAll(".room-team-choice").forEach(button=>{
      button.classList.toggle("selected",button.dataset.team===state.teamName);
      button.disabled=state.battle?.status!=="waiting";
    });
    $("myTeamLabel").textContent="आपकी Team: "+(state.teamName||"—");
  }
  async function refreshLobby() {
    if(!state.battle||state.starting)return;
    try{
      const params=new URLSearchParams({studentName:state.studentName,roomPassword:state.roomPassword});
      const data=await api("/api/team-battles/"+encodeURIComponent(state.battle.id)+"/room-status?"+params);
      state.battle.status=data.status;
      if(data.status==="waiting"){
        renderRoster(data.teams);
        $("lobbyMessage").textContent="Teacher के Quiz Start करने का इंतज़ार करें। आप Team बदल सकते हैं।";
      }else if(data.status==="active"){
        clearInterval(state.pollTimer);state.pollTimer=null;
        $("lobbyMessage").textContent="Quiz शुरू हो गया है! Questions load हो रहे हैं…";
        await startQuiz();
      }else{
        clearInterval(state.pollTimer);state.pollTimer=null;
        $("battleLobby").classList.add("hidden");$("battleFinal").classList.remove("hidden");
        $("battleFinal").querySelector("h2").textContent="Room बंद हो गया";
        $("battleFinal").querySelector("p").textContent="Teacher ने यह Quiz Room बंद कर दिया है।";
      }
    }catch(error){$("lobbyMessage").textContent=error.message;}
  }
  async function joinRoom() {
    state.studentName=$("battleStudent").value.trim();
    state.className=$("battleClass").value;
    state.roomPassword=$("battleRoomPassword").value.trim();
    if(!state.studentName)throw new Error("अपना नाम लिखें।");
    if(!state.className)throw new Error("अपनी Class चुनें।");
    if(state.roomPassword.length<4)throw new Error("Room Password सही से डालें।");
    const joined=await api("/api/team-battles/join-room",{
      method:"POST",body:JSON.stringify({studentName:state.studentName,class_name:state.className,roomPassword:state.roomPassword})
    });
    state.studentName=joined.studentName||state.studentName;state.battle=joined.battle;state.teamName=joined.team?.name||"";
    $("battleJoinCard").classList.add("hidden");$("battleLobby").classList.remove("hidden");
    $("lobbyTitle").textContent=state.battle.title||"Quiz Room";
    $("lobbyMeta").textContent=state.className+" • "+state.battle.subject+" • "+state.battle.chapter;
    renderRoster(joined.teams||[]);
    if(state.battle.status==="active"){await startQuiz();return;}
    await refreshLobby();
    if(!state.pollTimer)state.pollTimer=setInterval(refreshLobby,2500);
  }
  async function selectTeam(teamName) {
    if(!state.battle||state.battle.status!=="waiting")return;
    try{
      await api("/api/team-battles/"+encodeURIComponent(state.battle.id)+"/select-team",{
        method:"POST",body:JSON.stringify({studentName:state.studentName,roomPassword:state.roomPassword,teamName})
      });
      state.teamName=teamName;await refreshLobby();
    }catch(error){$("lobbyMessage").textContent=error.message;}
  }
  async function startQuiz() {
    if(state.starting)return;state.starting=true;
    try{
      const params=new URLSearchParams({roomPassword:state.roomPassword,studentName:state.studentName});
      const quiz=await api("/api/team-battles/"+encodeURIComponent(state.battle.id)+"/questions?"+params);
      state.questions=quiz.questions||[];state.attemptId=quiz.attemptId;
      if(!state.questions.length)throw new Error("इस Test में प्रश्न उपलब्ध नहीं हैं। Teacher से संपर्क करें।");
      state.index=0;
      $("battleLobby").classList.add("hidden");$("battlePlay").classList.remove("hidden");
      $("battleRoomTitle").textContent=state.battle.title||"Quiz Room";
      $("battleRoomMeta").textContent=state.className+" • "+state.battle.subject+" • "+state.battle.chapter;
      $("battleTeamName").textContent=state.teamName||"Your Team";
      renderQuestion();
    }catch(error){state.starting=false;$("lobbyMessage").textContent="Quiz load नहीं हुआ: "+error.message;}
  }
  function renderQuestion() {
    const q=state.questions[state.index],total=state.questions.length;
    state.submitted=false;
    const progress=Math.round(state.index/total*100);
    $("battleQuestionCount").textContent="Question "+(state.index+1)+" of "+total;
    $("battleProgressText").textContent=progress+"%";
    $("battleProgressBar").style.width=progress+"%";
    $("battleQuestion").textContent=q.hi||q.en||"Question";
    $("battleFeedback").textContent="";
    $("battleNext").disabled=true;
    $("battleNext").innerHTML=state.index===total-1?"Finish Test ✓":"Next Question →";
    $("battleOptions").innerHTML=(q.opts||[]).map((option,i)=>'<button type="button" class="battle-answer" data-answer="'+i+'"><span class="battle-option-letter">'+String.fromCharCode(65+i)+'</span><span>'+esc(option)+'</span></button>').join("");
  }
  async function submitAnswer(button) {
    if(state.submitted||!state.battle)return;
    state.submitted=true;
    const buttons=[...$("battleOptions").querySelectorAll("button")];
    buttons.forEach(item=>item.disabled=true);button.classList.add("selected");
    try{
      const q=state.questions[state.index];
      const data=await api("/api/team-battles/"+encodeURIComponent(state.battle.id)+"/answer",{
        method:"POST",body:JSON.stringify({studentName:state.studentName,roomPassword:state.roomPassword,questionId:q.id,attemptId:state.attemptId,selectedOption:Number(button.dataset.answer)})
      });
      $("battleFeedback").textContent=data.alreadySubmitted?"इस सवाल का जवाब पहले ही जमा हो चुका है।":data.isCorrect?"✓ सही जवाब! +"+data.points+" points":"अभी सही जवाब नहीं। अगला सवाल जारी रखें।";
      $("battleFeedback").className="battle-feedback "+(data.isCorrect?"correct":"");
      button.classList.add(data.isCorrect?"correct":"incorrect");$("battleNext").disabled=false;
    }catch(error){
      $("battleFeedback").textContent=error.message;$("battleFeedback").className="battle-feedback error";
      buttons.forEach(item=>item.disabled=false);state.submitted=false;
    }
  }
  $("battleJoin").addEventListener("click",async()=>{
    const button=$("battleJoin");button.disabled=true;button.textContent="Entering Room…";
    try{await joinRoom();}catch(error){notice(error.message,"error");}
    finally{button.disabled=false;button.innerHTML='Enter Quiz Room <span>→</span>';}
  });
  document.querySelectorAll(".room-team-choice").forEach(button=>button.addEventListener("click",()=>selectTeam(button.dataset.team)));
  $("battleOptions").addEventListener("click",event=>{
    const button=event.target.closest("[data-answer]");if(button)submitAnswer(button);
  });
  $("battleNext").addEventListener("click",()=>{
    if(state.index<state.questions.length-1){state.index++;renderQuestion();return;}
    $("battlePlay").classList.add("hidden");$("battleFinal").classList.remove("hidden");
    $("battleProgressBar").style.width="100%";
  });
  window.addEventListener("beforeunload",()=>{if(state.pollTimer)clearInterval(state.pollTimer);});
})();
