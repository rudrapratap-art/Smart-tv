(() => {
  const $ = id => document.getElementById(id);
  const adminKey = () => localStorage.getItem("sc_admin_key") || "";
  const esc = value => String(value ?? "").replace(/[&<>"']/g, c => ({"&":"&amp;","<":"&lt;",">":"&gt;",'"':"&quot;","'":"&#39;"}[c]));
  const authHeaders = () => ({ "Content-Type":"application/json", "X-Admin-Key":adminKey() });
  const speak = text => {
    if (!("speechSynthesis" in window)) return;
    window.speechSynthesis.cancel();
    const utterance = new SpeechSynthesisUtterance(text);
    utterance.lang = "hi-IN"; window.speechSynthesis.speak(utterance);
  };
  async function askTeacher(question) {
    const response = await fetch("/api/learning/doubt", { method:"POST", headers:{"Content-Type":"application/json"}, body:JSON.stringify({question,language:"hi"}) });
    const data = await response.json(); if (!response.ok) throw new Error(data.error || "AI Teacher unavailable");
    return data.answer || "";
  }
  if ($("askVoiceTeacher")) $("askVoiceTeacher").onclick = async () => {
    const question=$("voiceTeacherQuestion").value.trim(); if(question.length<5){$("voiceTeacherStatus").textContent="कम-से-कम 5 अक्षरों का सवाल लिखें।";return;}
    $("askVoiceTeacher").disabled=true;$("voiceTeacherStatus").textContent="AI Teacher जवाब तैयार कर रहा है…";
    try{const answer=await askTeacher(question);$("voiceTeacherAnswer").classList.add("ai-rich-answer");$("voiceTeacherAnswer").innerHTML=window.SmartClassroomAIFormat?window.SmartClassroomAIFormat.renderMarkdown(answer):esc(answer);$("voiceTeacherStatus").textContent="जवाब तैयार है।";speak(window.SmartClassroomAIFormat?window.SmartClassroomAIFormat.toPlainText(answer):answer);}
    catch(error){$("voiceTeacherStatus").textContent=error.message;}finally{$("askVoiceTeacher").disabled=false;}
  };
  if ($("startVoiceInput")) $("startVoiceInput").onclick = () => {
    const Recognition=window.SpeechRecognition||window.webkitSpeechRecognition;
    if(!Recognition){$("voiceTeacherStatus").textContent="इस browser में Speech Recognition उपलब्ध नहीं है। Chrome/Edge में प्रयास करें।";return;}
    const recognition=new Recognition();recognition.lang="hi-IN";recognition.interimResults=false;recognition.maxAlternatives=1;
    recognition.onresult=event=>{$("voiceTeacherQuestion").value=event.results[0][0].transcript;$("voiceTeacherStatus").textContent="आवाज पहचान ली गई। अब Ask AI Teacher दबाएँ।";};
    recognition.onerror=event=>$("voiceTeacherStatus").textContent="Voice error: "+event.error;
    recognition.start();$("voiceTeacherStatus").textContent="सुन रहा हूँ…";
  };
  let imageQuestions=[];
  if ($("generateImageQuestions")) $("generateImageQuestions").onclick=async()=>{
    const file=$("questionImage").files[0];if(!file){$("imageQuestionStatus").textContent="पहले image चुनें।";return;}
    if(file.size>5*1024*1024){$("imageQuestionStatus").textContent="Image अधिकतम 5 MB होनी चाहिए।";return;}
    if(!adminKey()){ $("imageQuestionStatus").textContent="पहले Settings में Admin Key सेव करें।";return;}
    $("generateImageQuestions").disabled=true;$("imageQuestionStatus").textContent="Image AI को भेजी जा रही है…";
    try{
      const imageData=await new Promise((resolve,reject)=>{const reader=new FileReader();reader.onload=()=>resolve(reader.result);reader.onerror=reject;reader.readAsDataURL(file);});
      const response=await fetch("/api/ai/image-questions",{method:"POST",headers:authHeaders(),body:JSON.stringify({imageData,mimeType:file.type,cls:$("imageQuestionClass").value,subject:$("imageQuestionSubject").value,chapter:$("imageQuestionChapter").value,count:Number($("imageQuestionCount").value),language:"both"})});
      const data=await response.json();if(!response.ok)throw new Error(data.error||"Image generation failed");
      imageQuestions=data.questions||[];
      $("imageQuestionPreview").innerHTML=imageQuestions.map((q,i)=>'<article class="q-row"><div><b>'+(i+1)+'. '+esc(q.hi||q.en)+'</b><small>'+esc(q.en||"")+'</small><small>'+q.opts.map((v,j)=>String.fromCharCode(65+j)+'. '+esc(v)).join(" · ")+'</small></div></article>').join("");
      $("imageQuestionStatus").textContent=imageQuestions.length+" प्रश्न तैयार हुए। Save करने से पहले जाँच लें।";$("saveImageQuestions").classList.remove("hidden");
    }catch(error){$("imageQuestionStatus").textContent=error.message;}finally{$("generateImageQuestions").disabled=false;}
  };
  if ($("saveImageQuestions")) $("saveImageQuestions").onclick=async()=>{
    if(!imageQuestions.length)return;
    try{
      const saved=await fetch("/api/questions/append",{method:"POST",headers:authHeaders(),body:JSON.stringify({questions:imageQuestions})});
      const result=await saved.json();if(!saved.ok)throw new Error(result.error||"Save failed");
      $("imageQuestionStatus").textContent=result.count+" नए प्रश्न Question Bank में save हुए।";$("saveImageQuestions").classList.add("hidden");imageQuestions=[];
    }catch(error){$("imageQuestionStatus").textContent=error.message;}
  };
  if ($("downloadOfflinePack")) $("downloadOfflinePack").onclick=async()=>{
    const filters={cls:$("offlineClass").value,subject:$("offlineSubject").value.trim(),chapter:$("offlineChapter").value.trim()};
    if(!filters.subject||!filters.chapter){$("offlinePackStatus").textContent="Subject और Chapter भरें।";return;}
    $("downloadOfflinePack").disabled=true;$("offlinePackStatus").textContent="Practice pack डाउनलोड हो रहा है…";
    try{
      const params=new URLSearchParams({...filters,count:"50"});const response=await fetch("/api/guest/offline-pack?"+params);const data=await response.json();if(!response.ok)throw new Error(data.error||"Download failed");
      const key="sc-offline-pack:"+[filters.cls,filters.subject,filters.chapter].join("|");localStorage.setItem(key,JSON.stringify(data));
      $("offlinePackStatus").textContent=data.questions.length+" questions इस device में सेव हुए। अब Internet बंद करके Offline Practice खोल सकते हैं।";
    }catch(error){$("offlinePackStatus").textContent=error.message;}finally{$("downloadOfflinePack").disabled=false;}
  };
  async function loadLeaderboard(){
    if(!$("leaderboardList"))return;
    $("leaderboardList").innerHTML="<p class='muted'>Leaderboard loading…</p>";
    try{
      const cls=$("leaderboardClass").value,period=$("leaderboardPeriod")?.value||"all";const filters={period};if(cls)filters.class=cls;const response=await fetch("/api/gamification/leaderboard?"+new URLSearchParams(filters));const data=await response.json();if(!response.ok)throw new Error(data.error||"Load failed");
      $("leaderboardList").innerHTML=data.leaderboard.length?'<table class="reward-table"><thead><tr><th>Rank</th><th>Student</th><th>Class</th><th>Points</th><th>Accuracy</th></tr></thead><tbody>'+data.leaderboard.map((row,i)=>'<tr><td>'+(i+1)+'</td><td>'+esc(row.student_name)+'</td><td>'+esc(row.class_name)+'</td><td><b>'+row.points+'</b></td><td>'+row.accuracy+'%</td></tr>').join("")+'</tbody></table>':"<p class='muted'>अभी कोई points नहीं हैं। पहला Practice Quiz शुरू करें।</p>";
    }catch(error){$("leaderboardList").textContent=error.message;}
  }
  async function loadBadges(){
    const name=$("badgeStudentName").value.trim();if(!name)return;
    try{const params=new URLSearchParams({studentName:name});const response=await fetch("/api/gamification/badges?"+params);const data=await response.json();if(!response.ok)throw new Error(data.error||"Badges unavailable");
      $("studentBadges").innerHTML="<h3>🏅 "+esc(name)+" के Badges</h3>"+(data.badges.length?data.badges.map(b=>'<span class="badge-chip">🏅 '+esc(b.badge_name)+'</span>').join(" "):"<p class='muted'>अभी कोई Badge नहीं मिला।");
    }catch(error){$("studentBadges").textContent=error.message;}
  }
  if($("refreshLeaderboard"))$("refreshLeaderboard").onclick=loadLeaderboard;
  if($("leaderboardClass"))$("leaderboardClass").onchange=loadLeaderboard;if($("leaderboardPeriod"))$("leaderboardPeriod").onchange=loadLeaderboard;
  if($("badgeStudentName"))$("badgeStudentName").onchange=loadBadges;
  if($("leaderboardList"))loadLeaderboard();
  if("serviceWorker" in navigator)window.addEventListener("load",()=>navigator.serviceWorker.register("/sw.js").catch(()=>{}));
})();
