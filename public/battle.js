(() => {
 const $=id=>document.getElementById(id);let battle=null,questions=[],index=0,submitted=false,accessCode="";
 const esc=value=>String(value).replace(/[&<>"']/g,c=>({"&":"&amp;","<":"&lt;",">":"&gt;",'"':"&quot;","'":"&#39;"}[c]));
 const battleId=new URLSearchParams(location.search).get("battle");
 async function join(){
  const name=$("battleStudent").value.trim(),cls=$("battleClass").value,subject=$("battleSubject").value.trim(),chapter=$("battleChapter").value.trim();
  accessCode=$("battleAccessCode").value.trim().toUpperCase();
  if(!name||!subject||!chapter||!accessCode)throw new Error("Student name, access code, Subject और Chapter भरें।");
  const bres=await fetch("/api/team-battles?class="+encodeURIComponent(cls)),bd=await bres.json();if(!bres.ok)throw new Error(bd.error||"Battle load failed");
  const selected=(bd.battles||[]).find(item=>(!battleId||item.id===battleId)&&item.status==="active");
  if(!selected)throw new Error("इस Class में अभी कोई active Team Battle नहीं है।");
  const jres=await fetch("/api/team-battles/"+selected.id+"/join",{method:"POST",headers:{"Content-Type":"application/json"},body:JSON.stringify({studentName:name,accessCode})}),jd=await jres.json();
  if(!jres.ok)throw new Error(jd.error||"Battle join नहीं हो सका।");
  battle=selected;const team=jd.team;
  const params=new URLSearchParams({cls,subject,chapter,count:"50",mode:"practice"}),qres=await fetch("/api/guest/questions?"+params),qd=await qres.json();if(!qres.ok)throw new Error(qd.error||"Questions unavailable");
  questions=qd.questions||[];if(!questions.length)throw new Error("इस Chapter में प्रश्न नहीं मिले।");
  index=0;$("battlePlay").classList.remove("hidden");$("battleTeamName").textContent=team.name+" • "+battle.title;$("battleMessage").textContent="Battle joined. सही जवाब पर 10 points मिलेंगे।";render();
 }
 function render(){
  const q=questions[index];submitted=false;$("battleQuestionCount").textContent=(index+1)+" / "+questions.length;$("battleQuestion").textContent=q.hi||q.en;$("battleFeedback").textContent="";$("battleNext").disabled=true;
  $("battleOptions").innerHTML=q.opts.map((v,i)=>'<button class="secondary offline-option" data-answer="'+i+'">'+String.fromCharCode(65+i)+'. '+esc(v)+'</button>').join("");
 }
 $("battleJoin").onclick=async()=>{try{$("battleJoin").disabled=true;await join();}catch(e){$("battleMessage").textContent=e.message;}finally{$("battleJoin").disabled=false;}};
 $("battleOptions").onclick=async e=>{
  const button=e.target.closest("[data-answer]");if(!button||submitted)return;submitted=true;
  try{
   const response=await fetch("/api/team-battles/"+battle.id+"/answer",{method:"POST",headers:{"Content-Type":"application/json"},body:JSON.stringify({studentName:$("battleStudent").value.trim(),accessCode,questionId:questions[index].id,selectedOption:Number(button.dataset.answer)})});
   const data=await response.json();if(!response.ok)throw new Error(data.error||"Answer submit failed");
   $("battleFeedback").textContent=data.isCorrect?"✓ सही जवाब! +10 points":"गलत जवाब। अगले सवाल की कोशिश करें।";
   [...$("battleOptions").querySelectorAll("button")].forEach(b=>b.disabled=true);$("battleNext").disabled=false;
  }catch(error){$("battleFeedback").textContent=error.message;submitted=false;}
 };
 $("battleNext").onclick=()=>{if(index<questions.length-1){index++;render();}else{$("battlePlay").classList.add("hidden");$("battleFinal").classList.remove("hidden");$("battleFinal").textContent="आपके सवाल पूरे हुए! Teacher से Team score देखें।";}};
 if(battleId){const url=new URL(location.href);url.searchParams.set("battle",battleId);}
})();