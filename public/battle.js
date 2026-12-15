(() => {
  const $ = id => document.getElementById(id);
  const state = { battle:null, questions:[], index:0, submitted:false, roomPassword:"", studentName:"", className:"", attemptId:"" };
  const esc = value => String(value ?? "").replace(/[&<>"']/g, c => ({"&":"&amp;","<":"&lt;",">":"&gt;",'"':"&quot;","'":"&#39;"}[c]));
  async function api(url, options={}) {
    const response=await fetch(url,options),data=await response.json().catch(()=>({}));
    if(!response.ok)throw new Error(data.error||"Request पूरा नहीं हो सका।");
    return data;
  }
  function notice(message,kind="info") {
    const el=$("battleNotice");el.textContent=message;el.className="battle-notice "+kind;
  }
  async function joinRoom() {
    state.studentName=$("battleStudent").value.trim();
    state.className=$("battleClass").value;
    state.roomPassword=$("battleRoomPassword").value.trim();
    if(!state.studentName)throw new Error("अपना नाम लिखें।");
    if(!state.className)throw new Error("अपनी Class चुनें।");
    if(state.roomPassword.length<4)throw new Error("Room Password सही से डालें।");
    const joined=await api("/api/team-battles/join-room",{
      method:"POST",headers:{"Content-Type":"application/json"},
      body:JSON.stringify({studentName:state.studentName,class_name:state.className,roomPassword:state.roomPassword})
    });
    state.battle=joined.battle;
    const params=new URLSearchParams({cls:state.className,subject:state.battle.subject,chapter:state.battle.chapter,count:"20",mode:"exam"});
    const quiz=await api("/api/guest/questions?"+params);
    state.questions=quiz.questions||[];
    state.attemptId=quiz.attemptId;
    if(!state.questions.length)throw new Error("इस Test में प्रश्न उपलब्ध नहीं हैं। Teacher से संपर्क करें।");
    state.index=0;
    $("battleJoinCard").classList.add("hidden");
    $("battlePlay").classList.remove("hidden");
    $("battleRoomTitle").textContent=state.battle.title||"Quiz Room";
    $("battleRoomMeta").textContent=state.className+" • "+state.battle.subject+" • "+state.battle.chapter;
    $("battleTeamName").textContent=joined.team?.name||"Your Team";
    renderQuestion();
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
    buttons.forEach(item=>item.disabled=true);
    button.classList.add("selected");
    try{
      const q=state.questions[state.index];
      const data=await api("/api/team-battles/"+encodeURIComponent(state.battle.id)+"/answer",{
        method:"POST",headers:{"Content-Type":"application/json"},
        body:JSON.stringify({studentName:state.studentName,roomPassword:state.roomPassword,questionId:q.id,attemptId:state.attemptId,selectedOption:Number(button.dataset.answer)})
      });
      $("battleFeedback").textContent=data.alreadySubmitted?"इस सवाल का जवाब पहले ही जमा हो चुका है।":data.isCorrect?"✓ सही जवाब! +"+data.points+" points":"अभी सही जवाब नहीं। अगला सवाल जारी रखें।";
      $("battleFeedback").className="battle-feedback "+(data.isCorrect?"correct":"");
      button.classList.add(data.isCorrect?"correct":"incorrect");
      $("battleNext").disabled=false;
    }catch(error){
      $("battleFeedback").textContent=error.message;
      $("battleFeedback").className="battle-feedback error";
      buttons.forEach(item=>item.disabled=false);state.submitted=false;
    }
  }
  $("battleJoin").addEventListener("click",async()=>{
    const button=$("battleJoin");button.disabled=true;button.textContent="Entering Room…";
    try{await joinRoom();}catch(error){notice(error.message,"error");}
    finally{button.disabled=false;button.innerHTML='Enter Quiz Room <span>→</span>';}
  });
  $("battleOptions").addEventListener("click",event=>{
    const button=event.target.closest("[data-answer]");if(button)submitAnswer(button);
  });
  $("battleNext").addEventListener("click",()=>{
    if(state.index<state.questions.length-1){state.index++;renderQuestion();return;}
    $("battlePlay").classList.add("hidden");$("battleFinal").classList.remove("hidden");
    $("battleProgressBar").style.width="100%";
  });
})();