const $=id=>document.getElementById(id);
const socket=window.io?io({auth:{adminKey:localStorage.getItem("sc_admin_key")||""}}):null;
function loadJson(key,fallback){try{const value=JSON.parse(localStorage.getItem(key)||"null");return value??fallback}catch(err){console.warn("Invalid local data:",key,err);return fallback}}
let room="CLASS10", index=0, showAnswer=false, timer=null, remaining=30, editing=null, remoteReady=false;
let questions=loadJson("sc_questions",null)||[
{ id:1,cls:"Class 6",subject:"Science",chapter:"प्रकाश संश्लेषण",hi:"पौधे अपना भोजन किस प्रक्रिया से बनाते हैं?",en:"By which process do plants make their food?",opts:["श्वसन / Respiration","प्रकाश संश्लेषण / Photosynthesis","वाष्पोत्सर्जन / Transpiration","पाचन / Digestion"],answer:1,explain:"हरे पौधे सूर्य के प्रकाश की सहायता से भोजन बनाते हैं।"},
{ id:2,cls:"Class 7",subject:"Science",chapter:"मानव शरीर",hi:"मानव शरीर में रक्त को पंप कौन करता है?",en:"Which organ pumps blood in the human body?",opts:["फेफड़े / Lungs","मस्तिष्क / Brain","हृदय / Heart","गुर्दे / Kidneys"],answer:2,explain:"हृदय रक्त को पूरे शरीर में पंप करता है।"},
{ id:3,cls:"Class 8",subject:"Maths",chapter:"बीजगणित",hi:"यदि x + 5 = 12, तो x का मान क्या होगा?",en:"If x + 5 = 12, what is the value of x?",opts:["5","6","7","8"],answer:2,explain:"x = 12 - 5 = 7"},
{ id:4,cls:"Class 9",subject:"Science",chapter:"गति",hi:"वेग का SI मात्रक क्या है?",en:"What is the SI unit of velocity?",opts:["मीटर / m","मीटर/सेकंड / m/s","सेकंड / s","किलोमीटर / km"],answer:1,explain:"वेग = विस्थापन / समय, इसलिए SI मात्रक m/s है।"},
{ id:5,cls:"Class 10",subject:"Science",chapter:"विद्युत",hi:"विद्युत धारा का SI मात्रक क्या है?",en:"What is the SI unit of electric current?",opts:["वोल्ट / Volt","ओम / Ohm","एम्पियर / Ampere","वाट / Watt"],answer:2,explain:"विद्युत धारा का SI मात्रक एम्पियर है।"},
{ id:6,cls:"Class 10",subject:"Maths",chapter:"त्रिकोणमिति",hi:"sin 30° का मान कितना होता है?",en:"What is the value of sin 30°?",opts:["0","1/2","√3/2","1"],answer:1,explain:"sin 30° = 1/2"},
{ id:7,cls:"Class 8",subject:"Social Science",chapter:"भारत",hi:"भारत का संविधान कब लागू हुआ?",en:"When did the Constitution of India come into effect?",opts:["15 अगस्त 1947","26 जनवरी 1950","2 अक्टूबर 1950","26 नवंबर 1949"],answer:1,explain:"भारतीय संविधान 26 जनवरी 1950 को लागू हुआ।"},
{ id:8,cls:"Class 6",subject:"English",chapter:"Grammar",hi:"'Child' का plural क्या है?",en:"What is the plural of 'child'?",opts:["Childs","Childes","Children","Childrens"],answer:2,explain:"Child का irregular plural Children है।"}
];
if(!Array.isArray(questions))questions=[];
let selectedQuestionIds = new Set();
async function deleteRemoteQuestions(ids){
 const key=localStorage.getItem("sc_admin_key")||"";
 if(!remoteReady||!key||!ids?.length)return;
 try{
  const response=await fetch("/api/questions",{method:"DELETE",headers:{"Content-Type":"application/json","X-Admin-Key":key},body:JSON.stringify({ids})});
  const data=await response.json();if(!response.ok)throw new Error(data.error||("HTTP "+response.status));
  if($("cloudSyncStatus"))$("cloudSyncStatus").textContent="Cloud sync: Deleted "+(data.count||0)+" questions";
 }catch(error){
  console.error("Cloud question delete failed:",error);
  if($("cloudSyncStatus"))$("cloudSyncStatus").textContent="Cloud delete failed: "+error.message;
  toast("Cloud delete failed — फिर Sync करें");
 }
}
function persist(){
 localStorage.setItem("sc_questions",JSON.stringify(questions));
 $("totalCount").textContent=questions.length;
 selectedQuestionIds=new Set([...selectedQuestionIds].filter(id=>questions.some(q=>String(q.id)===id)));
 renderList();renderController();broadcast();
 if(typeof updateDashboardOverview==="function")updateDashboardOverview();
 const adminKey=localStorage.getItem("sc_admin_key")||"";
 if(remoteReady&&adminKey){
  fetch("/api/questions",{method:"PUT",headers:{"Content-Type":"application/json","X-Admin-Key":adminKey},body:JSON.stringify({questions})})
   .then(r=>{if(!r.ok)throw new Error("HTTP "+r.status);return r.json()})
   .then(data=>{if($("cloudSyncStatus"))$("cloudSyncStatus").textContent="Cloud sync: Synced "+(data.count??questions.length)+" questions";})
   .catch(err=>{console.warn("Cloud question save failed:",err);if($("cloudSyncStatus"))$("cloudSyncStatus").textContent="Cloud sync failed: "+err.message;toast("Cloud save failed — Admin Key जाँचें")});
 }
}
function toast(t){let el=$("toast");el.textContent=t;el.classList.add("show");setTimeout(()=>el.classList.remove("show"),2200)}
let controllerFilter={cls:"all",subjects:[],chapters:[]};
function getControllerQuestions(){
 return questions.filter(q=>(controllerFilter.cls==="all"||q.cls===controllerFilter.cls)&&(!controllerFilter.subjects.length||controllerFilter.subjects.includes(q.subject))&&(!controllerFilter.chapters.length||controllerFilter.chapters.includes(q.chapter)));
}
function current(){const list=getControllerQuestions();return list.length?list[Math.max(0,Math.min(index,list.length-1))]:null}
function state(){
 const list=getControllerQuestions();
 return {
  questions:list,index,showAnswer,room,
  filter:{cls:controllerFilter.cls,subjects:[...controllerFilter.subjects],chapters:[...controllerFilter.chapters]},
  language:$("displayLanguage")?.value||"both",
  progress:$("showProgress")?.checked!==false
 };
}
function broadcast(){
 if(!socket)return;
 if(!socket.auth?.adminKey){$("connectionStatus").textContent="Connected • Teacher key required";return}
 socket.emit("class-state",{room,state:state()});
}
if(socket){
 socket.on("connect",()=>{$("connectionStatus").textContent="Connected";socket.emit("join-room",room)});
 socket.on("joined",()=>{$("connectionStatus").textContent="Connected"});
 function applyIncomingState(s, includeBank){
  if(!s)return;
  if(includeBank&&Array.isArray(s.questions)){
   const merged=new Map(questions.map(q=>[String(q.id),q]));
   s.questions.forEach(q=>merged.set(String(q.id),q));
   questions=[...merged.values()];
   localStorage.setItem("sc_questions",JSON.stringify(questions));
   remoteReady=true;
   $("totalCount").textContent=questions.length;
   renderList();
   if(typeof updateDashboardOverview==="function")updateDashboardOverview();
  }
  if(s.filter&&typeof s.filter==="object"){
   controllerFilter={
    cls:s.filter.cls||"all",
    subjects:Array.isArray(s.filter.subjects)?s.filter.subjects:(s.filter.subject?[s.filter.subject]:[]),
    chapters:Array.isArray(s.filter.chapters)?s.filter.chapters:(s.filter.chapter?[s.filter.chapter]:[])
   };
  }else controllerFilter={cls:"all",subjects:[],chapters:[]};
  index=Math.max(0,Math.min(Number(s.index)||0,Math.max(0,getControllerQuestions().length-1)));
  showAnswer=!!s.showAnswer;
  renderController();
 }
 socket.on("class-state",s=>applyIncomingState(s,false));
 socket.on("admin-class-state",s=>applyIncomingState(s,true));
 socket.on("question-bank",bank=>{
  if(!Array.isArray(bank))return;
  questions=bank;localStorage.setItem("sc_questions",JSON.stringify(questions));remoteReady=true;
  $("totalCount").textContent=questions.length;renderList();renderController();
  if(typeof updateDashboardOverview==="function")updateDashboardOverview();
 });
 socket.on("write-denied",()=>{$("connectionStatus").textContent="Connected • Teacher key required"});
 socket.on("sync-error",()=>toast("Classroom sync failed"));
 socket.on("disconnect",()=>{$("connectionStatus").textContent="Offline"});
}
async function bootstrapRemote(){
 if($("cloudSyncStatus"))$("cloudSyncStatus").textContent="Cloud sync: Checking…";
 try{
  const adminKey=localStorage.getItem("sc_admin_key")||"";
  if(!adminKey){
   if($("cloudSyncStatus"))$("cloudSyncStatus").textContent="Cloud sync: Teacher Admin Key required";
   $("totalCount").textContent=questions.length;renderList();renderController();return;
  }
  const response=await fetch("/api/questions",{cache:"no-store",headers:{"X-Admin-Key":adminKey}});
  if(response.ok){
   const data=await response.json();
   if(Array.isArray(data.questions)){questions=data.questions;localStorage.setItem("sc_questions",JSON.stringify(questions))}
   remoteReady=true;
   if($("cloudSyncStatus"))$("cloudSyncStatus").textContent="Cloud sync: Connected • "+questions.length+" questions loaded";
  }else if($("cloudSyncStatus"))$("cloudSyncStatus").textContent="Cloud sync unavailable — using local data";
 }catch(error){console.warn("Cloud question load unavailable:",error);if($("cloudSyncStatus"))$("cloudSyncStatus").textContent="Cloud sync offline — using local data"}
 $("totalCount").textContent=questions.length;renderList();renderController();
 if(socket&&socket.connected)socket.emit("join-room",room);
}
async function loadStudentPerformance(){
 const status=$("studentPerformanceStatus"),key=localStorage.getItem("sc_admin_key")||"";
 if(!key){if(status)status.textContent="पहले Settings में Cloud Admin API Key सेव करें।";return}
 if(status)status.textContent="Student performance report लोड हो रही है…";
 try{
  const response=await fetch("/api/student-performance",{headers:{"X-Admin-Key":key},cache:"no-store"});
  const data=await response.json();if(!response.ok)throw new Error(data.error||("HTTP "+response.status));
  $("practiceAttempts").textContent=data.summary.attempts;
  $("practiceStudents").textContent=data.summary.students;
  $("practiceQuestions").textContent=data.summary.questions;
  $("practiceAccuracy").textContent=data.summary.accuracy+"%";
  $("practiceStudentTable").innerHTML=data.students.length
   ? "<div class='table-wrap'><table><thead><tr><th>Student</th><th>Class</th><th>Tests</th><th>Questions</th><th>Correct</th><th>Accuracy</th></tr></thead><tbody>"+data.students.map(x=>"<tr><td>"+esc(x.name)+"</td><td>"+esc(x.class_name)+"</td><td>"+x.attempts+"</td><td>"+x.total+"</td><td>"+x.correct+"</td><td>"+x.accuracy+"%</td></tr>").join("")+"</tbody></table></div>"
   : "<p class='muted'>अभी Guest Self Practice का कोई cloud result नहीं है।</p>";
  $("practiceChapterTable").innerHTML=data.chapters.length
   ? "<div class='table-wrap'><table><thead><tr><th>Class</th><th>Subject</th><th>Chapter</th><th>Tests</th><th>Accuracy</th><th>Status</th></tr></thead><tbody>"+data.chapters.map(x=>"<tr><td>"+esc(x.class_name)+"</td><td>"+esc(x.subject)+"</td><td>"+esc(x.chapter)+"</td><td>"+x.attempts+"</td><td>"+x.accuracy+"%</td><td>"+(x.needs_revision?"<b>Needs revision</b>":"Good")+"</td></tr>").join("")+"</tbody></table></div>"
   : "<p class='muted'>अभी Chapter performance उपलब्ध नहीं है।</p>";
  if(status)status.textContent="Student performance report updated.";
 }catch(error){if(status)status.textContent="Report load failed: "+error.message;console.error("Student performance:",error)}
}
if($("refreshStudentPerformance"))$("refreshStudentPerformance").onclick=loadStudentPerformance;

let cloudAnalytics = null;
async function loadCloudAnalytics(){
 const status=$("telegramAnalyticsStatus");
 const key=localStorage.getItem("sc_admin_key")||"";
 if(!key){if(status)status.textContent="पहले Settings में Cloud Admin API Key सेव करें।";return}
 if(status)status.textContent="Cloud report लोड हो रही है…";
 try{
  const response=await fetch("/api/analytics",{headers:{"X-Admin-Key":key},cache:"no-store"});
  const data=await response.json();
  if(!response.ok)throw new Error(data.error||("HTTP "+response.status));
  cloudAnalytics=data;
  $("cloudStudents").textContent=data.summary.students;
  $("cloudQuizzes").textContent=data.summary.quizzes;
  $("cloudAttempts").textContent=data.summary.attempts;
  $("cloudAccuracy").textContent=data.summary.accuracy+"%";
  $("cloudStudentReports").innerHTML=data.students.length
   ? "<h3>Individual Student Reports</h3><div class='table-wrap'><table><thead><tr><th>Student</th><th>Answers</th><th>Correct</th><th>Accuracy</th></tr></thead><tbody>"+data.students.map(student=>"<tr><td>"+esc(student.name)+"</td><td>"+student.attempts+"</td><td>"+student.correct+"</td><td>"+student.accuracy+"%</td></tr>").join("")+"</tbody></table></div>"
   : "<p class='muted'>अभी Telegram Group Quiz के कोई student answers उपलब्ध नहीं हैं।</p>";
  $("cloudQuizHistory").innerHTML=data.quizzes.length
   ? "<h3 style='margin-top:20px'>Recent Quiz History</h3><div class='table-wrap'><table><thead><tr><th>Date</th><th>Question</th><th>Answers</th><th>Accuracy</th></tr></thead><tbody>"+data.quizzes.map(q=>"<tr><td>"+esc(q.created_at?new Date(q.created_at).toLocaleString():"—")+"</td><td>"+esc(q.question||"Quiz question").slice(0,180)+"</td><td>"+q.attempts+"</td><td>"+q.accuracy+"%</td></tr>").join("")+"</tbody></table></div>"
   : "";
  if(status)status.textContent="Cloud report updated successfully.";
 }catch(error){if(status)status.textContent="Report load failed: "+error.message;console.error("Cloud analytics:",error)}
}
if($("refreshTelegramAnalytics"))$("refreshTelegramAnalytics").onclick=loadCloudAnalytics;

function showPage(id){document.querySelectorAll(".page").forEach(p=>p.classList.toggle("active",p.id===id));document.querySelectorAll(".tab").forEach(b=>b.classList.toggle("active",b.dataset.page===id));if(id==="controller")renderController();if(id==="teacher")loadTeacherDashboard();if(id==="analytics"){loadCloudAnalytics();loadStudentPerformance()}}

let teacherStudents = [];
let teacherEditingStudentId = null;
let teacherAttendanceRows = [];
function teacherAdminKey(){return localStorage.getItem("sc_admin_key")||""}
async function teacherApi(url, options = {}) {
 const key=teacherAdminKey();if(!key)throw new Error("पहले Settings में Cloud Admin API Key सेव करें।");
 const response=await fetch(url,{...options,headers:{"Content-Type":"application/json","X-Admin-Key":key,...(options.headers||{})},cache:"no-store"});
 const data=await response.json().catch(()=>({}));if(!response.ok)throw new Error(data.error||("HTTP "+response.status));return data;
}
function teacherDateToday(){const d=new Date();return d.getFullYear()+"-"+String(d.getMonth()+1).padStart(2,"0")+"-"+String(d.getDate()).padStart(2,"0")}
function renderTeacherStudents(){
 const list=$("teacherStudentList");if(!list)return;$("teacherRosterCount").textContent=teacherStudents.length+" students";
 list.innerHTML=teacherStudents.length?"<div class='table-wrap'><table><thead><tr><th>Name</th><th>Class</th><th>Roll</th><th>Actions</th></tr></thead><tbody>"+teacherStudents.map(student=>"<tr><td>"+esc(student.full_name)+"</td><td>"+esc(student.class_name)+"</td><td>"+esc(student.roll_number||"—")+"</td><td><button class='secondary teacher-edit-student' data-id='"+esc(student.id)+"' type='button'>Edit</button> <button class='secondary teacher-delete-student' data-id='"+esc(student.id)+"' type='button'>Delete</button></td></tr>").join("")+"</tbody></table></div>":"<p class='muted'>इस filter में अभी कोई विद्यार्थी नहीं है।</p>";
 list.querySelectorAll(".teacher-edit-student").forEach(button=>button.addEventListener("click",()=>editTeacherStudent(button.dataset.id)));
 list.querySelectorAll(".teacher-delete-student").forEach(button=>button.addEventListener("click",()=>deleteTeacherStudent(button.dataset.id)));
}
async function loadTeacherStudents(){const cls=$("teacherRosterClass").value;const data=await teacherApi("/api/teacher/students"+(cls?"?class="+encodeURIComponent(cls):""));teacherStudents=data.students||[];renderTeacherStudents();await loadTeacherAttendance();}
function editTeacherStudent(id){const student=teacherStudents.find(item=>item.id===id);if(!student)return;teacherEditingStudentId=id;$("teacherStudentName").value=student.full_name;$("teacherStudentClass").value=student.class_name;$("teacherStudentRoll").value=student.roll_number||"";$("teacherStudentSave").textContent="Save Changes";$("teacherStudentName").focus();}
async function deleteTeacherStudent(id){const student=teacherStudents.find(item=>item.id===id);if(!student||!confirm(student.full_name+" को roster से हटाएँ? इससे उसकी attendance records भी हट जाएँगी।"))return;try{await teacherApi("/api/teacher/students/"+encodeURIComponent(id),{method:"DELETE"});await loadTeacherStudents();toast("Student deleted")}catch(error){toast(error.message)}}
async function saveTeacherStudent(event){event.preventDefault();const payload={full_name:$("teacherStudentName").value.trim(),class_name:$("teacherStudentClass").value,roll_number:$("teacherStudentRoll").value.trim()};if(!payload.full_name||!payload.class_name)return;$("teacherStudentSave").disabled=true;try{await teacherApi(teacherEditingStudentId?"/api/teacher/students/"+encodeURIComponent(teacherEditingStudentId):"/api/teacher/students",{method:teacherEditingStudentId?"PUT":"POST",body:JSON.stringify(payload)});teacherEditingStudentId=null;$("teacherStudentForm").reset();$("teacherStudentSave").textContent="＋ Add Student";await loadTeacherStudents();toast("Student saved")}catch(error){toast(error.message)}finally{$("teacherStudentSave").disabled=false}}
function renderTeacherAttendance(){const root=$("teacherAttendanceList");if(!root)return;root.innerHTML=teacherAttendanceRows.length?"<div class='table-wrap'><table><thead><tr><th>Student</th><th>Attendance</th></tr></thead><tbody>"+teacherAttendanceRows.map(row=>"<tr><td>"+esc(row.full_name)+"<small class='teacher-roll'>"+esc(row.class_name)+(row.roll_number?" • Roll "+esc(row.roll_number):"")+"</small></td><td><select class='teacher-attendance-status' data-id='"+esc(row.id)+"'><option value='present' "+(row.attendance?.status==="present"?"selected":"")+">Present</option><option value='absent' "+(row.attendance?.status==="absent"?"selected":"")+">Absent</option><option value='late' "+(row.attendance?.status==="late"?"selected":"")+">Late</option><option value='leave' "+(row.attendance?.status==="leave"?"selected":"")+">Leave</option></select></td></tr>").join("")+"</tbody></table></div>":"<p class='muted'>इस कक्षा में कोई active student नहीं है। पहले Student Management में जोड़ें।</p>"}
async function loadTeacherAttendance(){if(!$("attendanceDate"))return;const cls=$("attendanceClass").value,date=$("attendanceDate").value||teacherDateToday(),query=new URLSearchParams({date});if(cls)query.set("class",cls);try{const data=await teacherApi("/api/teacher/attendance?"+query.toString());teacherAttendanceRows=data.students||[];renderTeacherAttendance()}catch(error){$("teacherAttendanceList").innerHTML="<p class='error-text'>"+esc(error.message)+"</p>"}}
async function saveTeacherAttendance(){const records=[...document.querySelectorAll(".teacher-attendance-status")].map(select=>({student_id:select.dataset.id,status:select.value}));if(!records.length)return toast("Attendance के लिए विद्यार्थी उपलब्ध नहीं हैं।");$("saveTeacherAttendance").disabled=true;try{const data=await teacherApi("/api/teacher/attendance",{method:"POST",body:JSON.stringify({date:$("attendanceDate").value,records})});toast(data.saved+" attendance records saved");await loadTeacherAttendance()}catch(error){toast(error.message)}finally{$("saveTeacherAttendance").disabled=false}}
function setAllAttendance(status){document.querySelectorAll(".teacher-attendance-status").forEach(select=>select.value=status)}
async function loadTeacherAttendanceReport(){const month=$("attendanceMonth").value;if(!month)return toast("महीना चुनें।");const cls=$("attendanceReportClass").value,query=new URLSearchParams({month});if(cls)query.set("class",cls);$("teacherAttendanceReport").innerHTML="<p class='muted'>Report लोड हो रही है…</p>";try{const data=await teacherApi("/api/teacher/attendance/report?"+query.toString());$("teacherAttendanceReport").innerHTML=data.students.length?"<div class='table-wrap'><table><thead><tr><th>Student</th><th>Class</th><th>Present</th><th>Absent</th><th>Late</th><th>Leave</th><th>Marked days</th></tr></thead><tbody>"+data.students.map(row=>"<tr><td>"+esc(row.name)+"</td><td>"+esc(row.class_name)+"</td><td>"+row.present+"</td><td>"+row.absent+"</td><td>"+row.late+"</td><td>"+row.leave+"</td><td>"+row.marked+"</td></tr>").join("")+"</tbody></table></div>":"<p class='muted'>इस महीने का attendance record उपलब्ध नहीं है।</p>"}catch(error){$("teacherAttendanceReport").innerHTML="<p class='error-text'>"+esc(error.message)+"</p>"}}
async function loadTeacherLive(){try{const data=await teacherApi("/api/teacher/live?room="+encodeURIComponent(room));$("teacherDisplayCount").textContent=data.connectedDisplays;$("teacherLiveRoom").textContent=data.room;$("teacherLiveQuestion").textContent=data.tv.total?data.tv.question+" / "+data.tv.total:"—";$("teacherTelegramQuizzes").textContent=data.activeTelegramQuizzes;$("teacherLiveStatus").textContent=data.tv.connected?"TV display connected":"इस room में TV display connected नहीं है";$("teacherLiveResponses").innerHTML=data.recentTelegramResponses.length?data.recentTelegramResponses.map(item=>"<div class='teacher-response'><b>"+esc(item.name)+"</b><span class='"+(item.correct?"teacher-correct":"teacher-incorrect")+"'>"+(item.correct?"Correct":"Incorrect")+"</span><small>"+esc(item.time?new Date(item.time).toLocaleTimeString():"")+"</small></div>").join(""):"<p class='muted'>Active Telegram quiz में अभी कोई नया response नहीं है।</p>"}catch(error){$("teacherLiveStatus").textContent=error.message}}
async function loadTeacherDashboard(){$("teacherLiveStatus").textContent="Live status लोड हो रहा है…";try{await Promise.all([loadTeacherStudents(),loadTeacherLive()])}catch(error){$("teacherLiveStatus").textContent=error.message;$("teacherStudentList").innerHTML="<p class='error-text'>"+esc(error.message)+"</p>"}}

async function bulkAddTeacherStudents(event){
 event.preventDefault();
 const names=[...new Set($("teacherBulkNames").value.split(/[\n,;]+/).map(name=>name.trim()).filter(name=>name.length>=2))];
 const class_name=$("teacherBulkClass").value;
 if(!class_name||!names.length)return toast("Class चुनें और विद्यार्थियों के नाम लिखें।");
 if(names.length>300)return toast("एक बार में अधिकतम 300 नाम जोड़ सकते हैं।");
 $("teacherBulkAdd").disabled=true;
 try{const data=await teacherApi("/api/teacher/students/bulk",{method:"POST",body:JSON.stringify({class_name,names})});$("teacherBulkNames").value="";$("teacherBulkClass").value="";await loadTeacherStudents();toast(data.saved+" विद्यार्थी सेव हुए");}
 catch(error){toast(error.message)}
 finally{$("teacherBulkAdd").disabled=false}
}
if($("teacherBulkStudentForm"))$("teacherBulkStudentForm").addEventListener("submit",bulkAddTeacherStudents);
if($("teacherStudentForm"))$("teacherStudentForm").addEventListener("submit",saveTeacherStudent);
if($("teacherRosterClass"))$("teacherRosterClass").addEventListener("change",loadTeacherStudents);
if($("attendanceClass"))$("attendanceClass").addEventListener("change",loadTeacherAttendance);
if($("attendanceDate"))$("attendanceDate").addEventListener("change",loadTeacherAttendance);
if($("attendanceAllPresent"))$("attendanceAllPresent").onclick=()=>setAllAttendance("present");
if($("attendanceAllAbsent"))$("attendanceAllAbsent").onclick=()=>setAllAttendance("absent");
if($("saveTeacherAttendance"))$("saveTeacherAttendance").onclick=saveTeacherAttendance;
if($("loadAttendanceReport"))$("loadAttendanceReport").onclick=loadTeacherAttendanceReport;
if($("refreshTeacherDashboard"))$("refreshTeacherDashboard").onclick=loadTeacherDashboard;
if($("attendanceDate"))$("attendanceDate").value=teacherDateToday();
if($("attendanceMonth"))$("attendanceMonth").value=teacherDateToday().slice(0,7);
setInterval(()=>{if($("teacher")?.classList.contains("active"))loadTeacherLive()},15000);

document.querySelectorAll("[data-page]").forEach(b=>b.addEventListener("click",()=>showPage(b.dataset.page)));
if($("quickAi"))$("quickAi").onclick=()=>showPage("ai");
function move(n){
 const list=getControllerQuestions();
 if(n>0&&$("questionOrder")?.value==="random"&&list.length>1){let next=index;while(next===index)next=Math.floor(Math.random()*list.length);index=next}
 else index=Math.max(0,Math.min(list.length-1,index+n));
 showAnswer=false;renderController();broadcast();resetTimer()
}
function fillSelect(select,values,placeholder,selected=[]){
 if(!select)return;
 const previous=selected.length?selected:Array.from(select.selectedOptions||[]).map(o=>o.value);
 select.innerHTML=(select.multiple?"":'<option value="all">'+placeholder+'</option>')+values.map(v=>'<option value="'+esc(v)+'">'+esc(v)+'</option>').join("");
 if(select.multiple){Array.from(select.options).forEach(o=>o.selected=previous.includes(o.value))}
 else select.value=values.includes(previous[0])?previous[0]:"all";
}
function updateControllerOptions(){
 const cls=$("controllerClass"),subs=$("controllerSubjects"),chaps=$("controllerChapters");
 if(!cls||!subs||!chaps)return;
 const oldClass=cls.value||controllerFilter.cls;
 const classes=[...new Set(questions.map(q=>q.cls).filter(Boolean))].sort((a,b)=>a.localeCompare(b,undefined,{numeric:true}));
 fillSelect(cls,classes,"All Classes",[oldClass]);
 controllerFilter.cls=cls.value||"all";
 const scoped=questions.filter(q=>controllerFilter.cls==="all"||q.cls===controllerFilter.cls);
 const subjects=[...new Set(scoped.map(q=>q.subject).filter(Boolean))].sort();
 fillSelect(subs,subjects,"",controllerFilter.subjects);
 const activeSubjects=Array.from(subs.selectedOptions).map(o=>o.value);
 const chapters=[...new Set(scoped.filter(q=>!activeSubjects.length||activeSubjects.includes(q.subject)).map(q=>q.chapter).filter(Boolean))].sort();
 fillSelect(chaps,chapters,"",controllerFilter.chapters);
 controllerFilter.subjects=activeSubjects;
 controllerFilter.chapters=Array.from(chaps.selectedOptions).map(o=>o.value);
}
function renderController(){
 updateControllerOptions();
 const list=getControllerQuestions(),q=current();
 if(!q){$("controllerQuestion").textContent="इस selection में कोई प्रश्न नहीं है। Class, Subject या Chapter बदलें।";$("currentNumber").textContent="0 / 0";$("revealBtn").textContent="Show Answer";$("roomCode").value=room;$("controllerFilterSummary").textContent="No matching questions";return}
 index=Math.max(0,Math.min(index,list.length-1));
 $("controllerQuestion").textContent=[q.hi,q.en].filter(Boolean).join(" / ");
 $("currentNumber").textContent=(index+1)+" / "+list.length;
 $("revealBtn").textContent=showAnswer?"Answer Shown":"Show Answer";
 $("roomCode").value=room;
 $("controllerFilterSummary").textContent=list.length+" questions selected • "+(controllerFilter.cls==="all"?"All classes":controllerFilter.cls)+" • "+(controllerFilter.subjects.length?controllerFilter.subjects.join(", "):"All subjects")+" • "+(controllerFilter.chapters.length?controllerFilter.chapters.join(", "):"All chapters");
}
$("controllerClass").onchange=()=>{controllerFilter.cls=$("controllerClass").value;controllerFilter.subjects=[];controllerFilter.chapters=[];updateControllerOptions();renderController()};
$("controllerSubjects").onchange=()=>{controllerFilter.subjects=Array.from($("controllerSubjects").selectedOptions).map(o=>o.value);controllerFilter.chapters=[];updateControllerOptions();renderController()};
$("controllerChapters").onchange=()=>{controllerFilter.chapters=Array.from($("controllerChapters").selectedOptions).map(o=>o.value);renderController()};
$("applyControllerFilter").onclick=()=>{controllerFilter.cls=$("controllerClass").value;controllerFilter.subjects=Array.from($("controllerSubjects").selectedOptions).map(o=>o.value);controllerFilter.chapters=Array.from($("controllerChapters").selectedOptions).map(o=>o.value);index=0;showAnswer=false;renderController();broadcast();resetTimer();toast(getControllerQuestions().length+" questions loaded on TV")};
$("resetControllerFilter").onclick=()=>{controllerFilter={cls:"all",subjects:[],chapters:[]};$("controllerClass").value="all";Array.from($("controllerSubjects").options).forEach(o=>o.selected=false);Array.from($("controllerChapters").options).forEach(o=>o.selected=false);index=0;showAnswer=false;renderController();broadcast();resetTimer()};
$("prevBtn").onclick=()=>move(-1);$("nextBtn").onclick=()=>move(1);$("revealBtn").onclick=()=>{showAnswer=true;renderController();broadcast()};$("resetBtn").onclick=()=>{showAnswer=false;renderController();broadcast()};
function updateFilterOptions(){
 const classSelect=$("classFilter"),subjectSelect=$("subjectFilter"),chapterSelect=$("chapterFilter");
 if(!classSelect||!subjectSelect||!chapterSelect)return;
 const currentClass=classSelect.value||"all",currentSubject=subjectSelect.value||"all",currentChapter=chapterSelect.value||"all";
 const classes=[...new Set(questions.map(q=>String(q.cls||"").trim()).filter(Boolean))].sort((a,b)=>a.localeCompare(b,undefined,{numeric:true}));
 const subjects=[...new Set(questions.filter(q=>currentClass==="all"||q.cls===currentClass).map(q=>String(q.subject||"").trim()).filter(Boolean))].sort();
 const chapters=[...new Set(questions.filter(q=>(currentClass==="all"||q.cls===currentClass)&&(currentSubject==="all"||q.subject===currentSubject)).map(q=>String(q.chapter||"").trim()).filter(Boolean))].sort();
 classSelect.innerHTML='<option value="all">All Classes</option>'+classes.map(v=>'<option value="'+esc(v)+'">'+esc(v)+'</option>').join("");
 subjectSelect.innerHTML='<option value="all">All Subjects</option>'+subjects.map(v=>'<option value="'+esc(v)+'">'+esc(v)+'</option>').join("");
 chapterSelect.innerHTML='<option value="all">All Chapters</option>'+chapters.map(v=>'<option value="'+esc(v)+'">'+esc(v)+'</option>').join("");
 classSelect.value=classes.includes(currentClass)?currentClass:"all";
 subjectSelect.value=subjects.includes(currentSubject)?currentSubject:"all";
 chapterSelect.value=chapters.includes(currentChapter)?currentChapter:"all";
}
function getFilteredQuestions(){
 const c=$("classFilter")?.value||"all", s=$("subjectFilter")?.value||"all";
 const term=($("searchQuestion")?.value||"").trim().toLocaleLowerCase();
 const chapter=$("chapterFilter")?.value||"all";
 return questions.filter(q=>{
  const haystack=[q.hi,q.en,q.chapter,q.subject,...(Array.isArray(q.opts)?q.opts:(Array.isArray(q.options)?q.options:[]))].join(" ").toLocaleLowerCase();
  return (c==="all"||q.cls===c)&&(s==="all"||q.subject===s)&&(!term||haystack.includes(term))&&(chapter==="all"||String(q.chapter||"")===chapter);
 });
}
function renderList(){
 updateFilterOptions();
 const filtered=getFilteredQuestions().slice();
 const sort=$("questionSort")?.value||"recent";
 const textCompare=(a,b)=>String(a||"").localeCompare(String(b||""),undefined,{numeric:true,sensitivity:"base"});
 const createdAt=q=>{const time=Date.parse(q.created_at||"");return Number.isFinite(time)?time:(/^\\d+$/.test(String(q.id))?Number(q.id):0)};
 filtered.sort((a,b)=>sort==="oldest"?createdAt(a)-createdAt(b):sort==="class"?textCompare(a.cls,b.cls)||textCompare(a.subject,b.subject):sort==="subject"?textCompare(a.subject,b.subject)||textCompare(a.chapter,b.chapter):sort==="chapter"?textCompare(a.chapter,b.chapter)||textCompare(a.subject,b.subject):createdAt(b)-createdAt(a));
 const list=$("questionList");
 if(!list)return;
 if($("questionResultCount"))$("questionResultCount").textContent="Showing "+filtered.length+" of "+questions.length+" questions";
 const selectedVisible=filtered.filter(q=>selectedQuestionIds.has(String(q.id))).length;
 const allVisibleSelected=filtered.length>0&&selectedVisible===filtered.length;
 const bulk=$("bulkActions");
 if(bulk){
  bulk.classList.toggle("hidden",filtered.length===0);
  $("selectedCount").textContent=selectedQuestionIds.size+" selected";
 }
 $("selectAllFiltered").checked=allVisibleSelected;
 $("selectAllFiltered").indeterminate=selectedVisible>0&&!allVisibleSelected;
 list.innerHTML=filtered.map(q=>`<div class="q-row"><label class="row-select"><input type="checkbox" data-select="${esc(q.id)}" ${selectedQuestionIds.has(String(q.id))?"checked":""} aria-label="Select question"></label><div class="q-main"><b>${esc(q.hi||q.en||"Untitled question")}</b><small>${esc(q.cls)} • ${esc(q.subject)} • ${esc(q.chapter)}</small></div><div class="q-actions"><button data-edit="${esc(q.id)}">Edit</button><button data-del="${esc(q.id)}">Delete</button></div></div>`).join("")||"<p class='empty-state'>No questions found. फ़िल्टर बदलकर देखें या नया प्रश्न जोड़ें।</p>";
 list.querySelectorAll("[data-select]").forEach(b=>b.onchange=()=>{
  const id=String(b.dataset.select);if(b.checked)selectedQuestionIds.add(id);else selectedQuestionIds.delete(id);renderList();
 });
 list.querySelectorAll("[data-del]").forEach(b=>b.onclick=()=>{
  const id=String(b.dataset.del);if(!confirm("क्या आप यह प्रश्न delete करना चाहते हैं?"))return;
  questions=questions.filter(q=>String(q.id)!==id);selectedQuestionIds.delete(id);index=Math.min(index,Math.max(0,questions.length-1));persist();deleteRemoteQuestions([id]);
 });
 list.querySelectorAll("[data-edit]").forEach(b=>b.onclick=()=>editQuestion(b.dataset.edit));
}
function esc(s){return String(s||"").replace(/[&<>"']/g,c=>({"&":"&amp;","<":"&lt;",">":"&gt;",'"':"&quot;","'":"&#39;"}[c]))}
["classFilter","subjectFilter","questionSort"].forEach(id=>$(id)?.addEventListener("change",renderList));
$("searchQuestion").addEventListener("input",renderList);
$("chapterFilter").addEventListener("change",renderList);
if($("clearFilters"))$("clearFilters").onclick=()=>{
 $("classFilter").value="all";$("subjectFilter").value="all";$("chapterFilter").value="all";$("searchQuestion").value="";if($("questionSort"))$("questionSort").value="recent";
 selectedQuestionIds.clear();renderList();
};
if($("selectAllFiltered"))$("selectAllFiltered").onchange=e=>{getFilteredQuestions().forEach(q=>{const id=String(q.id);if(e.target.checked)selectedQuestionIds.add(id);else selectedQuestionIds.delete(id)});renderList()};
if($("deleteSelected"))$("deleteSelected").onclick=()=>{const ids=new Set(selectedQuestionIds);if(!ids.size)return;if(!confirm(`${ids.size} selected questions delete करें? यह action वापस नहीं होगा।`))return;questions=questions.filter(q=>!ids.has(String(q.id)));selectedQuestionIds.clear();index=Math.min(index,Math.max(0,questions.length-1));persist();deleteRemoteQuestions([...ids]);toast("Selected questions deleted")};
function clearForm(){editing=null;["qChapter","qHi","qEn","optA","optB","optC","optD","qExplanation"].forEach(id=>$(id).value="");$("qAnswer").value="0";$("editorTitle").textContent="Add Question"}
function setSelectValue(select,value){
 const v=String(value||"");
 if(v&&!Array.from(select.options).some(o=>o.value===v)){
  const opt=document.createElement("option");opt.value=v;opt.textContent=v;select.appendChild(opt);
 }
 select.value=v||select.options[0]?.value||"";
}
function editQuestion(id){
 let q=questions.find(x=>String(x.id)===String(id));if(!q)return;
 editing=q.id;
 setSelectValue($("qClass"),q.cls||"Class 6");setSelectValue($("qSubject"),q.subject||"Science");$("qChapter").value=q.chapter||"";$("qHi").value=q.hi||"";$("qEn").value=q.en||"";
 // Support both current and older question-bank field names.
 const opts=Array.isArray(q.opts)?q.opts:(Array.isArray(q.options)?q.options:[q.A,q.B,q.C,q.D]);
 ["optA","optB","optC","optD"].forEach((field,i)=>$(field).value=String(opts[i]??""));
 $("qAnswer").value=String(Number.isInteger(+q.answer)?Math.max(0,Math.min(3,+q.answer)):0);$("qExplanation").value=q.explain||q.explanation||"";
 $("editorTitle").textContent="Edit Question";$("editor").classList.remove("hidden");$("editor").scrollIntoView({behavior:"smooth"});
}
$("addQuestion").onclick=()=>{$("editor").classList.remove("hidden");clearForm()};$("closeEditor").onclick=()=>$("editor").classList.add("hidden");
$("saveQuestion").onclick=()=>{
 const q={id:editing||Date.now(),cls:$("qClass").value.trim(),subject:$("qSubject").value.trim(),chapter:$("qChapter").value.trim(),hi:$("qHi").value.trim(),en:$("qEn").value.trim(),opts:["optA","optB","optC","optD"].map(id=>$(id).value.trim()),answer:+$("qAnswer").value,explain:$("qExplanation").value.trim()};
 if(!q.hi&&!q.en){toast("Question लिखें");return}
 if(!q.chapter){toast("Chapter का नाम भरें");$("qChapter").focus();return}
 const missing=q.opts.findIndex(v=>!v);if(missing>=0){const field="opt"+String.fromCharCode(65+missing);toast("Option "+String.fromCharCode(65+missing)+" खाली है");$(field).focus();return}
 const fingerprint=v=>[v.cls,v.subject,v.chapter,(v.hi||v.en).trim().toLocaleLowerCase()].join("|");
 const duplicate=questions.find(v=>String(v.id)!==String(editing)&&fingerprint(v)===fingerprint(q));
 if(duplicate){toast("यह question पहले से मौजूद है");return}
 if(editing)questions=questions.map(x=>String(x.id)===String(editing)?q:x);else questions.push(q);
 index=Math.max(0,getControllerQuestions().length-1);persist();$("editor").classList.add("hidden");toast(editing?"Question updated":"Question saved")
}
function openTv(){window.open("/tv.html","_blank","noopener")}
$("startTv").onclick=openTv;$("quickTv").onclick=openTv;$("openController").onclick=()=>showPage("controller");$("quickController").onclick=()=>showPage("controller");
$("joinRoom").onclick=()=>{room=$("roomCode").value.trim().toUpperCase()||"CLASS10";if(socket)socket.emit("join-room",room);$("roomStatus").textContent="Room: "+room;broadcast();toast("Room connected: "+room)};
function resetTimer(){remaining=+$("duration").value;renderTimer()}
function renderTimer(){$("timerDisplay").textContent="00:"+String(remaining).padStart(2,"0")}
$("duration").onchange=resetTimer;
$("timerStart").onclick=()=>{if(timer)return;timer=setInterval(()=>{remaining--;renderTimer();if(remaining<=0){if(!showAnswer){showAnswer=true;renderController();broadcast();remaining=5;renderTimer()}else{move(1);return}}},1000)};
$("timerPause").onclick=()=>{clearInterval(timer);timer=null};$("timerReset").onclick=()=>{clearInterval(timer);timer=null;resetTimer()};resetTimer();
async function syncQuestionsNow(){
 const key=localStorage.getItem("sc_admin_key")||"";
 if(!remoteReady){toast("Cloud Question Bank load होने के बाद ही Sync करें");if($("cloudSyncStatus"))$("cloudSyncStatus").textContent="Cloud sync: Load the remote bank before replacing it";return}
 if(!remoteReady){toast("Cloud Question Bank load होने के बाद ही Sync करें");if($("cloudSyncStatus"))$("cloudSyncStatus").textContent="Cloud sync: Load the remote bank before replacing it";return}
 if(!key){toast("पहले Settings में Admin Key सेव करें");if($("cloudSyncStatus"))$("cloudSyncStatus").textContent="Cloud sync: Admin Key required";return}
 if($("cloudSyncStatus"))$("cloudSyncStatus").textContent="Cloud sync: Uploading…";
 try{
  const response=await fetch("/api/questions",{method:"PUT",headers:{"Content-Type":"application/json","X-Admin-Key":key},body:JSON.stringify({questions})});
  const data=await response.json();if(!response.ok)throw new Error(data.error||("HTTP "+response.status));
  remoteReady=true;if($("cloudSyncStatus"))$("cloudSyncStatus").textContent="Cloud sync: Synced "+(data.count??questions.length)+" questions";toast("Cloud sync complete");
 }catch(error){if($("cloudSyncStatus"))$("cloudSyncStatus").textContent="Cloud sync failed: "+error.message;toast("Cloud sync failed")}
}
if($("syncNow"))$("syncNow").onclick=syncQuestionsNow;
$("saveSettings").onclick=()=>{
 localStorage.setItem("sc_language",$("displayLanguage").value);
 localStorage.setItem("sc_order",$("questionOrder").value);
 const dark=!!$("darkMode")?.checked;document.body.classList.toggle("dark-mode",dark);localStorage.setItem("sc_dark_mode",dark?"1":"0");
 const adminKey=$("adminApiKey")?.value.trim()||"";
 if(adminKey)localStorage.setItem("sc_admin_key",adminKey);else localStorage.removeItem("sc_admin_key");
 if(socket){socket.auth={adminKey};if(socket.connected)socket.disconnect();socket.connect();}
 broadcast();toast("Settings saved");
};
$("displayLanguage").value=localStorage.getItem("sc_language")||"both";$("questionOrder").value=localStorage.getItem("sc_order")||"normal";if($("adminApiKey"))$("adminApiKey").value=localStorage.getItem("sc_admin_key")||"";const darkModeEnabled=localStorage.getItem("sc_dark_mode")==="1";document.body.classList.toggle("dark-mode",darkModeEnabled);if($("darkMode"))$("darkMode").checked=darkModeEnabled;
window.addEventListener("keydown",e=>{if(document.activeElement.matches("input,textarea,select"))return;if(e.key==="ArrowRight")move(1);if(e.key==="ArrowLeft")move(-1);if(e.key==="Enter"||e.key===" ") {showAnswer=!showAnswer;broadcast();}});
renderList();renderController();bootstrapRemote();
// Upgrade v2: CSV import/export and student performance
const TWO_MONTHS_MS=60*24*60*60*1000;
let scores=loadJson("sc_scores",[]).filter(x=>Date.parse(x.time||"")>=Date.now()-TWO_MONTHS_MS);
localStorage.setItem("sc_scores",JSON.stringify(scores));
async function loadCloudStudentScores(){
 const key=localStorage.getItem("sc_admin_key")||"";if(!key)return;
 try{
  const response=await fetch("/api/student-scores",{headers:{"X-Admin-Key":key},cache:"no-store"});
  if(!response.ok)return;
  const data=await response.json(),merged=new Map(scores.map(x=>[String(x.id||""),x]));
  (data.scores||[]).forEach(row=>merged.set(String(row.id),{id:row.id,name:row.student_name,correct:row.is_correct,question:row.question_text,class:row.class_name,subject:row.subject,chapter:row.chapter,time:row.created_at}));
  scores=[...merged.values()].filter(x=>Date.parse(x.time||"")>=Date.now()-TWO_MONTHS_MS);
  localStorage.setItem("sc_scores",JSON.stringify(scores));renderScores();
 }catch(error){console.warn("Cloud student score load failed:",error.message)}
}
function updateDashboardOverview(){
 const classes=new Set(questions.map(q=>String(q.cls||"").trim()).filter(Boolean));
 const correct=scores.filter(x=>x.correct).length;
 if($("dashboardClassCount"))$("dashboardClassCount").textContent=classes.size;
 if($("dashboardAttempts"))$("dashboardAttempts").textContent=scores.length;
 if($("dashboardAccuracy"))$("dashboardAccuracy").textContent=(scores.length?Math.round(correct/scores.length*100):0)+"%";
 if($("dashboardRecent")){
  const recent=[...scores].sort((a,b)=>String(b.time||"").localeCompare(String(a.time||""))).slice(0,5);
  $("dashboardRecent").innerHTML=recent.length?recent.map(x=>"<div class=\"recent-row\"><span><b>"+esc(x.name||"Student")+"</b><small>"+esc(x.question||"Question attempt")+"</small></span><strong class=\""+(x.correct?"is-correct":"is-wrong")+"\">"+(x.correct?"Correct":"Incorrect")+"</strong></div>").join(""):"<p class=\"muted\">अभी कोई activity नहीं है। Controller में score दर्ज करें।</p>";
 }
}
function saveScores(){localStorage.setItem("sc_scores",JSON.stringify(scores));renderScores()}
function renderScores(){
 const period=$("scorePeriod")?.value||"all",cutoff=period==="all"?0:Date.now()-Number(period)*86400000;
 const cls=$("reportClass")?.value||"all",subject=$("reportSubject")?.value||"all",chapter=$("reportChapter")?.value||"all";
 const visible=scores.filter(x=>(!cutoff||Date.parse(x.time||"")>=cutoff)&&(cls==="all"||x.class===cls)&&(subject==="all"||x.subject===subject)&&(chapter==="all"||x.chapter===chapter));
 const correct=visible.filter(x=>x.correct).length,wrong=visible.length-correct;
 if($("attemptCount"))$("attemptCount").textContent=visible.length;
 if($("correctCount"))$("correctCount").textContent=correct;
 if($("wrongCount"))$("wrongCount").textContent=wrong;
 if($("accuracyCount"))$("accuracyCount").textContent=(visible.length?Math.round(correct/visible.length*100):0)+"%";
 const grouped={};visible.forEach(x=>{const k=x.name||"Unnamed";grouped[k]??={correct:0,wrong:0,total:0};grouped[k][x.correct?"correct":"wrong"]++;grouped[k].total++});
 if($("scoreboard"))$("scoreboard").innerHTML=Object.keys(grouped).length?'<div class="table-wrap"><table><thead><tr><th>Student</th><th>Correct</th><th>Incorrect</th><th>Accuracy</th><th>Certificate</th></tr></thead><tbody>'+Object.entries(grouped).map(([n,v])=>'<tr><td>'+esc(n)+'</td><td>'+v.correct+'</td><td>'+v.wrong+'</td><td>'+Math.round(v.correct/Math.max(1,v.total)*100)+'%</td><td><button class="secondary local-certificate" data-student="'+esc(n)+'">Print / PDF</button></td></tr>').join("")+'</tbody></table></div>':"<p class='muted'>इस Class / Subject / Chapter में अभी कोई score नहीं है।</p>";
 const bySubject={};visible.forEach(x=>{const key=x.subject||"Uncategorized";bySubject[key]??={correct:0,total:0};bySubject[key].total++;if(x.correct)bySubject[key].correct++});
 if($("subjectPerformance"))$("subjectPerformance").innerHTML=Object.entries(bySubject).map(([name,v])=>"<p>"+esc(name)+" — <b>"+Math.round(v.correct/v.total*100)+"%</b> <small>("+v.correct+"/"+v.total+")</small></p>").join("")||"<p class=\"muted\">No subject data yet.</p>";
 updateDashboardOverview();
}
let studentRoster=loadJson("sc_student_roster",[]).map(x=>String(x||"").trim()).filter(Boolean);
const rosterSavedAt=Number(localStorage.getItem("sc_student_roster_saved_at")||0);if(rosterSavedAt&&Date.now()-rosterSavedAt>TWO_MONTHS_MS){studentRoster=[];localStorage.removeItem("sc_student_roster");}else if(!rosterSavedAt)localStorage.setItem("sc_student_roster_saved_at",String(Date.now()));
function renderStudentRoster(){const select=$("studentName");if(!select)return;const selected=select.value;select.innerHTML="<option value=\"\">Select Student</option>"+studentRoster.map(name=>"<option value=\""+esc(name)+"\">"+esc(name)+"</option>").join("");if(studentRoster.includes(selected))select.value=selected;if($("studentRosterCount"))$("studentRosterCount").textContent=studentRoster.length+" students added";}
function addStudents(){const raw=$("studentNamesInput")?.value||"";const names=raw.split(/[\n,;]+/).map(x=>x.trim()).filter(Boolean);const known=new Set(studentRoster.map(x=>x.toLocaleLowerCase()));const added=names.filter(name=>{const key=name.toLocaleLowerCase();if(known.has(key))return false;known.add(key);return true});studentRoster.push(...added);localStorage.setItem("sc_student_roster",JSON.stringify(studentRoster));localStorage.setItem("sc_student_roster_saved_at",String(Date.now()));renderStudentRoster();$("studentNamesInput").value="";toast(added.length?added.length+" students added":"नया नाम नहीं मिला / नाम पहले से मौजूद हैं");}
if($("addStudents"))$("addStudents").onclick=addStudents;
if($("removeStudent"))$("removeStudent").onclick=()=>{const name=$("studentName").value;if(!name){toast("पहले विद्यार्थी चुनें");return}if(!confirm(name+" को Student List से हटाएँ? पुराने score सुरक्षित रहेंगे।"))return;studentRoster=studentRoster.filter(x=>x!==name);localStorage.setItem("sc_student_roster",JSON.stringify(studentRoster));localStorage.setItem("sc_student_roster_saved_at",String(Date.now()));renderStudentRoster();toast("Student removed from list")};
async function recordScore(correct){
 const name=$("studentName")?.value.trim();if(!name){toast("पहले Student List से विद्यार्थी चुनें");return}
 const q=current();if(!q){toast("पहले एक question चुनें");return}
 const score={id:window.crypto?.randomUUID?crypto.randomUUID():"score_"+Date.now()+"_"+Math.random().toString(36).slice(2),name,correct,question:q.hi||q.en||"",class:q.cls||"Unknown",subject:q.subject||"Unknown",chapter:q.chapter||"Uncategorized",time:new Date().toISOString()};
 scores.push(score);saveScores();updateDashboardOverview();
 const key=localStorage.getItem("sc_admin_key")||"";
 if(!key){toast("Local save हुआ। Cloud/Telegram report के लिए Admin Key सेट करें");return}
 try{
  const response=await fetch("/api/student-scores",{method:"POST",headers:{"Content-Type":"application/json","X-Admin-Key":key},body:JSON.stringify({id:score.id,student_name:name,class_name:score.class,subject:score.subject,chapter:score.chapter,question_text:score.question,is_correct:correct,created_at:score.time})});
  const data=await response.json();if(!response.ok)throw new Error(data.error||"Cloud save failed");
  toast(correct?"सही जवाब दर्ज और Cloud में save हुआ":"गलत जवाब दर्ज और Cloud में save हुआ");
 }catch(error){console.error("Cloud score save:",error);toast("Local save हुआ, Cloud save failed: "+error.message)}
}
function printLocalStudentCertificate(name){
 const cls=$("reportClass")?.value||"all",subject=$("reportSubject")?.value||"all",chapter=$("reportChapter")?.value||"all";
 if(cls==="all"||subject==="all"||chapter==="all"){toast("Certificate के लिए Class, Subject और Chapter चुनें");return}
 const records=scores.filter(x=>x.name===name&&x.class===cls&&x.subject===subject&&x.chapter===chapter);
 if(!records.length){toast("इस chapter में विद्यार्थी का score नहीं है");return}
 const correct=records.filter(x=>x.correct).length,accuracy=Math.round(correct/records.length*100);
 if(accuracy<40){toast("Certificate के लिए कम-से-कम 40% accuracy जरूरी है");return}
 const popup=window.open("","_blank","width=900,height=700");if(!popup){toast("Certificate popup blocked — browser में pop-ups allow करें");return}
 const date=new Date().toLocaleDateString();
 popup.document.write("<!doctype html><html><head><meta charset=\"utf-8\"><title>Smart Classroom Certificate</title><style>body{font-family:Georgia,serif;background:#f4f4f4;padding:35px}.certificate{background:white;border:12px double #243b53;padding:50px;text-align:center;max-width:850px;margin:auto}.name{font-size:42px;margin:28px 0;color:#17324d}.score{font-size:25px;margin:24px}.footer{margin-top:55px;display:flex;justify-content:space-between}button{padding:12px 24px;margin:18px}@media print{button{display:none}body{background:white;padding:0}.certificate{border-color:#111}}</style></head><body><button onclick=\"window.print()\">Print / Save as PDF</button><div class=\"certificate\"><h1>SMART CLASSROOM</h1><h2>Certificate of Achievement</h2><p>This certificate is proudly presented to</p><div class=\"name\">"+esc(name)+"</div><p>For achievement in chapter-wise assessment.</p><p>"+esc(cls)+" · "+esc(subject)+" · "+esc(chapter)+"</p><div class=\"score\">"+correct+" / "+records.length+" correct · "+accuracy+"% accuracy</div><div class=\"footer\"><span>Date: "+date+"</span><span><div style=\"font-family:cursive;font-size:28px\">Rudra Pratap Kumar</div>Teacher / Smart Classroom</span></div></div></body></html>");
 popup.document.close();
}
if($("scoreboard"))$("scoreboard").addEventListener("click",event=>{const button=event.target.closest(".local-certificate");if(button)printLocalStudentCertificate(button.dataset.student)});
renderStudentRoster();
if($("markCorrect"))$("markCorrect").onclick=()=>recordScore(true);
if($("markWrong"))$("markWrong").onclick=()=>recordScore(false);
if($("clearScores"))$("clearScores").onclick=async()=>{
 if(!confirm("Teacher Controller के सभी manual score records हटाएँ? Telegram Group Quiz responses अलग रहेंगे।"))return;
 const key=localStorage.getItem("sc_admin_key")||"";
 if(!key){toast("Cloud scores delete करने के लिए Settings में Admin Key सेव करें");return}
 try{const response=await fetch("/api/student-scores",{method:"DELETE",headers:{"X-Admin-Key":key}});const data=await response.json();if(!response.ok)throw new Error(data.error||"Cloud delete failed");}
 catch(error){toast("Cloud records delete नहीं हुए: "+error.message);return}
 scores=[];saveScores();updateReportFilters();toast("Manual score records cleared");
};
function updateReportFilters(){
 const cls=$("reportClass"),sub=$("reportSubject"),chap=$("reportChapter");if(!cls||!sub||!chap)return;
 const oldClass=cls.value,oldSub=sub.value,oldChap=chap.value;
 const classes=[...new Set([...questions.map(q=>q.cls),...scores.map(x=>x.class)].filter(Boolean))].sort();
 cls.innerHTML='<option value="all">All Classes</option>'+classes.map(x=>'<option value="'+esc(x)+'">'+esc(x)+'</option>').join("");cls.value=classes.includes(oldClass)?oldClass:"all";
 const subjects=[...new Set([...questions.filter(q=>cls.value==="all"||q.cls===cls.value).map(q=>q.subject),...scores.filter(x=>cls.value==="all"||x.class===cls.value).map(x=>x.subject)].filter(Boolean))].sort();
 sub.innerHTML='<option value="all">All Subjects</option>'+subjects.map(x=>'<option value="'+esc(x)+'">'+esc(x)+'</option>').join("");sub.value=subjects.includes(oldSub)?oldSub:"all";
 const chapters=[...new Set([...questions.filter(q=>(cls.value==="all"||q.cls===cls.value)&&(sub.value==="all"||q.subject===sub.value)).map(q=>q.chapter),...scores.filter(x=>(cls.value==="all"||x.class===cls.value)&&(sub.value==="all"||x.subject===sub.value)).map(x=>x.chapter)].filter(Boolean))].sort();
 chap.innerHTML='<option value="all">All Chapters</option>'+chapters.map(x=>'<option value="'+esc(x)+'">'+esc(x)+'</option>').join("");chap.value=chapters.includes(oldChap)?oldChap:"all";
}
["reportClass","reportSubject","reportChapter"].forEach(id=>{if($(id))$(id).onchange=()=>{if(id==="reportClass"){$("reportSubject").value="all";$("reportChapter").value="all"}if(id==="reportSubject")$("reportChapter").value="all";updateReportFilters();renderScores()}});
if($("scorePeriod"))$("scorePeriod").onchange=renderScores;
if($("exportScores"))$("exportScores").onclick=()=>{const period=$("scorePeriod")?.value||"all";const cutoff=period==="all"?0:Date.now()-Number(period)*86400000;const report=scores.filter(x=>!cutoff||!Number.isFinite(Date.parse(x.time||""))||Date.parse(x.time)>=cutoff);const rows=[["Student","Correct","Question","Class","Subject","Chapter","Time"],...report.map(x=>[x.name,x.correct?"Yes":"No",x.question,x.class,x.subject,x.chapter,x.time])];const csv=rows.map(r=>r.map(csvCell).join(",")).join("\r\n");const url=URL.createObjectURL(new Blob([csv],{type:"text/csv;charset=utf-8"}));const link=document.createElement("a");link.href=url;link.download="smart-classroom-performance.csv";link.click();URL.revokeObjectURL(url)};
function csvCell(v){return '"'+String(v??"").replace(/"/g,'""')+'"'}
if($("exportCsv"))$("exportCsv").onclick=()=>{
 const header=["class","subject","chapter","hi","en","A","B","C","D","answer","explain"];
 const rows=[header,...questions.map(q=>{
  const opts=Array.isArray(q.opts)?q.opts:(Array.isArray(q.options)?q.options:[q.A,q.B,q.C,q.D]);
  return [q.cls,q.subject,q.chapter,q.hi,q.en,...[0,1,2,3].map(i=>opts[i]??""),q.answer,q.explain??q.explanation??""];
 })];
 const csv="\uFEFF"+rows.map(r=>r.map(csvCell).join(",")).join("\r\n");
 const a=document.createElement("a"),url=URL.createObjectURL(new Blob([csv],{type:"text/csv;charset=utf-8"}));
 a.href=url;a.download="smart-classroom-questions.csv";a.click();URL.revokeObjectURL(url);
};
function parseCsv(text){
 const rows=[];let row=[],cell="",quoted=false;
 text=String(text||"").replace(/^\uFEFF/,"");
 for(let i=0;i<text.length;i++){
  const c=text[i];
  if(c==='"'&&quoted&&text[i+1]==='"'){cell+='"';i++}
  else if(c==='"'){quoted=!quoted}
  else if(c===','&&!quoted){row.push(cell);cell=""}
  else if((c==='\n'||c==='\r')&&!quoted){if(c==='\r'&&text[i+1]==='\n')i++;row.push(cell);if(row.some(x=>String(x).trim()))rows.push(row);row=[];cell=""}
  else cell+=c;
 }
 row.push(cell);if(row.some(x=>String(x).trim()))rows.push(row);
 if(quoted)throw new Error("CSV में double quote बंद नहीं है");
 return rows;
}
if($("importCsvBtn"))$("importCsvBtn").onclick=()=>$("importCsv").click();
if($("importCsv"))$("importCsv").onchange=async e=>{
 const file=e.target.files[0];if(!file)return;
 try{
  const rows=parseCsv(await file.text());if(rows.length<2)throw new Error("CSV में प्रश्न नहीं मिले");
  const headers=rows.shift().map(x=>String(x).replace(/^\uFEFF/,"").trim().toLowerCase().replace(/[\s-]+/g,"_"));
  const col=name=>headers.indexOf(name);
  const aliases={class:["class","cls","class_name"],subject:["subject"],chapter:["chapter","topic"],hi:["hi","question_hi","question_hindi","hindi"],en:["en","question_en","question_english","english"],A:["a","option_a","option1"],B:["b","option_b","option2"],C:["c","option_c","option3"],D:["d","option_d","option4"],answer:["answer","correct_answer"],explain:["explain","explanation","solution"]};
  const findCol=name=>{for(const key of aliases[name]||[name]){const i=col(key);if(i>=0)return i}return -1};
  const get=(r,name)=>{const i=findCol(name);return i>=0?String(r[i]??"").trim():""};
  const required=["class","subject","chapter","A","B","C","D","answer"],missing=required.filter(k=>findCol(k)<0);
  if(missing.length)throw new Error("CSV headers missing: "+missing.join(", ")+". Class value catalog जैसा ही दें (जैसे 10); blank class को default category में नहीं डाला जाएगा।");
  const imported=rows.map((r,i)=>{
   const rawAnswer=get(r,"answer");let answer=Number(rawAnswer);
   const answerText=String(rawAnswer).trim().toUpperCase();
   if(!answerText)throw new Error(`Row ${i+2}: answer खाली है; A/B/C/D या 0–3 भरें`);
   if(["A","B","C","D"].includes(answerText))answer=["A","B","C","D"].indexOf(answerText);
   else if(!Number.isFinite(answer)||!Number.isInteger(answer)||answer<0||answer>3)
    throw new Error(`Row ${i+2}: answer 0–3 या A/B/C/D होना चाहिए`);
   const cls=get(r,"class"),subject=get(r,"subject"),chapter=get(r,"chapter"),hi=get(r,"hi"),en=get(r,"en");
   if(!cls)throw new Error(`Row ${i+2}: class खाली है; catalog में मौजूद exact value (जैसे 10) भरें`);
   if(!subject||!chapter)throw new Error(`Row ${i+2}: subject और chapter खाली नहीं हो सकते`);
   if(!hi&&!en)throw new Error(`Row ${i+2}: Hindi या English question text जरूरी है`);
   return {id:"csv-"+Date.now().toString(36)+"-"+i+"-"+Math.random().toString(36).slice(2,10),cls,subject,chapter,hi,en,opts:["A","B","C","D"].map(k=>get(r,k)),answer,explain:get(r,"explain")};
  });
  if(!imported.length)throw new Error("CSV में valid questions नहीं मिले");
  const emptyOptions=imported.filter(q=>q.opts.some(v=>!v));
  if(emptyOptions.length)throw new Error(emptyOptions.length+" प्रश्नों में कुछ options खाली हैं। CSV header A, B, C, D जाँचें।");
  const fingerprint=q=>[q.cls,q.subject,q.chapter,q.hi,q.en,...q.opts].map(value=>String(value||"").trim().toLowerCase()).join("|");
   const seen=new Set(questions.map(fingerprint));
   const additions=imported.filter(q=>{const key=fingerprint(q);if(seen.has(key))return false;seen.add(key);return true});
   if(!additions.length)throw new Error("सभी questions पहले से मौजूद हैं; कोई duplicate add नहीं किया गया।");
   questions.push(...additions);persist();toast(additions.length+" questions imported; "+(imported.length-additions.length)+" duplicates skipped");
 }catch(err){toast("Import failed: "+err.message);console.error(err)}finally{e.target.value=""}
};
renderScores();
updateDashboardOverview();
updateReportFilters();
loadCloudStudentScores();

/* OpenRouter AI question generator */
let aiGeneratedQuestions = [];
if ($("aiGenerate")) $("aiGenerate").onclick = async () => {
 const status=$("aiStatus"), preview=$("aiPreview"), button=$("aiGenerate");
 const adminKey=localStorage.getItem("sc_admin_key")||"";
 if(!adminKey){toast("पहले Settings में Cloud Admin API Key सेव करें");showPage("settings");return}
 const payload={cls:$("aiClass").value,subject:$("aiSubject").value.trim(),chapter:$("aiChapter").value.trim(),count:+$("aiCount").value,difficulty:$("aiDifficulty").value,language:$("aiLanguage").value};
 if(!payload.subject||!payload.chapter){toast("Subject और Chapter भरें");return}
 button.disabled=true;button.textContent="Generating...";status.textContent="OpenRouter AI सवाल तैयार कर रहा है...";preview.innerHTML="";$("aiSave").classList.add("hidden");
 try{
  const response=await fetch("/api/ai/generate",{method:"POST",headers:{"Content-Type":"application/json","X-Admin-Key":adminKey},body:JSON.stringify(payload)});
  const data=await response.json();if(!response.ok)throw new Error(data.error||"Generation failed");
  aiGeneratedQuestions=data.questions||[];
  preview.innerHTML=aiGeneratedQuestions.map((q,i)=>"<article class='q-row'><div><b>"+(i+1)+". "+esc(q.hi||q.en)+"</b><small>"+esc(q.en||"")+"</small><small>"+q.opts.map((o,j)=>String.fromCharCode(65+j)+". "+esc(o)).join(" · ")+"</small><small>Correct: "+String.fromCharCode(65+q.answer)+" — "+esc(q.explain)+"</small></div></article>").join("");
  status.textContent=aiGeneratedQuestions.length+" सवाल तैयार हैं। Save करने से पहले Preview जाँच लें।";
  $("aiSave").classList.remove("hidden");
 }catch(error){status.textContent=error.message;toast("AI Generator: "+error.message)}
 finally{button.disabled=false;button.textContent="✨ Generate Questions"}
};
if ($("aiSave")) $("aiSave").onclick = async () => {
 if(!aiGeneratedQuestions.length)return;
 const existing=new Set(questions.map(q=>[q.cls,q.subject,q.chapter,(q.hi||q.en).trim().toLowerCase()].join("|")));
 const additions=aiGeneratedQuestions.filter(q=>{const key=[q.cls,q.subject,q.chapter,(q.hi||q.en).trim().toLowerCase()].join("|");if(existing.has(key))return false;existing.add(key);return true});
 if(!additions.length){toast("ये सभी सवाल पहले से मौजूद हैं");return}
 questions.push(...additions);index=questions.length-1;persist();
 $("aiStatus").textContent=additions.length+" नए सवाल Question Bank में जोड़ दिए गए।";
 $("aiPreview").innerHTML="";$("aiSave").classList.add("hidden");aiGeneratedQuestions=[];
 toast(additions.length+" AI questions added");
};



/* Offline Practice + Team Battle dashboard workflows */
function classroomAdminHeaders(extra = {}) {
 const key=localStorage.getItem("sc_admin_key")||"";
 if(!key)throw new Error("पहले Settings में Cloud Admin API Key सेव करें।");
 return {"Content-Type":"application/json","X-Admin-Key":key,...extra};
}
async function classroomApi(url, options = {}) {
 const response=await fetch(url,{...options,headers:classroomAdminHeaders(options.headers||{}),cache:"no-store"});
 const data=await response.json().catch(()=>({}));
 if(!response.ok)throw new Error(data.error||("HTTP "+response.status));
 return data;
}
function classroomEscape(value) {
 return String(value??"").replace(/[&<>"']/g,c=>({"&":"&amp;","<":"&lt;",">":"&gt;",'"':"&quot;","'":"&#39;"}[c]));
}
function offlinePackKey(filters) {
 return "sc-offline-pack:"+[filters.cls,filters.subject,filters.chapter].map(encodeURIComponent).join(":");
}
async function downloadOfflinePracticePack() {
 const button=$("downloadOfflinePack"),status=$("offlinePackStatus");
 const filters={cls:$("offlineClass")?.value.trim()||"",subject:$("offlineSubject")?.value.trim()||"",chapter:$("offlineChapter")?.value.trim()||""};
 if(!filters.cls||!filters.subject||!filters.chapter){if(status)status.textContent="Class, Subject और Chapter भरना जरूरी है।";return;}
 if(button){button.disabled=true;button.textContent="Downloading…";}
 if(status)status.textContent="Question Bank से Practice Pack डाउनलोड हो रहा है…";
 try{
  const params=new URLSearchParams({...filters,count:"50"});
  const response=await fetch("/api/guest/offline-pack?"+params.toString(),{cache:"no-store"});
  const data=await response.json().catch(()=>({}));
  if(!response.ok)throw new Error(data.error||("HTTP "+response.status));
  if(!Array.isArray(data.questions)||!data.questions.length)throw new Error("इस Chapter में कोई valid question नहीं मिला।");
  const key=offlinePackKey(filters);
  localStorage.setItem(key,JSON.stringify(data));
  if(status)status.textContent="✓ "+data.questions.length+" प्रश्न इस device/browser में सेव हुए। अब Open Offline Practice दबाएँ।";
  toast(data.questions.length+" Offline questions saved");
 }catch(error){if(status)status.textContent="Download failed: "+error.message;toast("Offline Pack: "+error.message);}
 finally{if(button){button.disabled=false;button.textContent="⬇ Download Offline Pack";}}
}
if($("downloadOfflinePack"))$("downloadOfflinePack").addEventListener("click",downloadOfflinePracticePack);

let createdBattleCodes=[];
let currentTeacherBattleId="";
function parseBattleMembers(value){return [...new Set(String(value||"").split(/[\n,;]+/).map(x=>x.trim()).filter(Boolean))];}
function renderBattleCodes(codes){
 const root=$("teamBattleList");if(!root)return;
 if(!codes.length){root.innerHTML="";return;}
 root.innerHTML="<h4>विद्यार्थियों के Personal Access Codes — अभी सुरक्षित कर लें</h4><p class='muted'>ये codes केवल Battle बनाते समय एक बार दिखते हैं। हर विद्यार्थी को उसका code अलग से दें।</p><div class='table-wrap'><table><thead><tr><th>Student</th><th>Team</th><th>Access Code</th></tr></thead><tbody>"+codes.map(row=>"<tr><td>"+classroomEscape(row.student_name)+"</td><td>"+classroomEscape(row.team_name)+"</td><td><code>"+classroomEscape(row.access_code)+"</code> <button type='button' class='secondary copy-battle-code' data-code='"+classroomEscape(row.access_code)+"'>Copy</button></td></tr>").join("")+"</tbody></table></div>";
 root.querySelectorAll(".copy-battle-code").forEach(button=>button.addEventListener("click",()=>{if(navigator.clipboard?.writeText){navigator.clipboard.writeText(button.dataset.code).then(()=>toast("Access code copied")).catch(()=>toast("Copy failed"));}else toast("Code manually copy करें");}));
}
let battleCatalog=[];
function fillBattleSelect(el,items,placeholder,valueOf=x=>x,labelOf=x=>x){
 if(!el)return;
 el.innerHTML='<option value="">'+classroomEscape(placeholder)+'</option>'+items.map(item=>'<option value="'+classroomEscape(valueOf(item))+'">'+classroomEscape(labelOf(item))+'</option>').join("");
}
async function loadBattleCatalog(){
 const subject=$("battleSubject"),chapter=$("battleChapter");if(!subject||!chapter)return;
 try{
  const data=await classroomApi("/api/guest/catalog",{headers:{}});
  battleCatalog=data.catalog||[];
  updateBattleRoomSubjects();
 }catch(error){fillBattleSelect(subject,[],"Subject load नहीं हुआ");}
}
function updateBattleRoomSubjects(){
 const cls=$("battleClass")?.value||"",row=battleCatalog.find(x=>x.name===cls),subjects=row?.subjects||[];
 fillBattleSelect($("battleSubject"),subjects,"Subject चुनें",x=>x.name,x=>x.name);
 updateBattleRoomChapters();
}
function updateBattleRoomChapters(){
 const cls=$("battleClass")?.value||"",subject=$("battleSubject")?.value||"";
 const row=battleCatalog.find(x=>x.name===cls),item=(row?.subjects||[]).find(x=>x.name===subject),chapters=item?.chapters||[];
 fillBattleSelect($("battleChapter"),chapters,"Chapter चुनें",x=>x.name,x=>x.name+" ("+x.count+")");
 if($("battleChapter"))$("battleChapter").disabled=!chapters.length;
}
async function loadTeamBattleList(){
 const root=$("teamBattleList");if(!root)return;
 try{
  const cls=$("battleClass")?.value||"";
  const data=await classroomApi("/api/team-battles?class="+encodeURIComponent(cls),{headers:{}});
  const rows=data.battles||[];
  const details=await Promise.all(rows.filter(b=>b.room_mode).map(async b=>{
   try{const result=await classroomApi("/api/team-battles/"+encodeURIComponent(b.id)+"/room",{headers:{}});return [b.id,result.battle];}
   catch{return [b.id,null];}
  }));
  const rosterById=new Map(details);
  const html=rows.length?rows.map(b=>{
   const id=classroomEscape(b.id),status=classroomEscape(b.status),title=classroomEscape(b.title),room=rosterById.get(b.id);
   const controls=b.status==="waiting"?"<button type='button' class='primary battle-activate' data-id='"+id+"'>▶ Start Quiz</button>":b.status==="active"?"<button type='button' class='secondary battle-finish' data-id='"+id+"'>Finish Room</button>":"";
   const teams=room?.teams||[];
   const teamHtml=teams.length?"<div class='room-roster-grid teacher-room-roster'>"+teams.map(t=>{
    const members=t.members||[];
    const memberRows=members.length?members.map(n=>"<li>"+classroomEscape(n)+"</li>").join(""):"<li>अभी कोई विद्यार्थी नहीं</li>";
    return "<div><b>"+classroomEscape(t.name)+" ("+members.length+")</b><ul>"+memberRows+"</ul></div>";
   }).join("")+"</div>":"<p class='muted'>Roster load करने के लिए Refresh दबाएँ।</p>";
   return "<article class='control-card room-list-card' style='margin-top:12px'><div><b>"+title+"</b><span class='room-status "+status+"'>"+status.toUpperCase()+"</span></div><p class='muted'>"+classroomEscape(b.class_name)+" • "+classroomEscape(b.subject||"")+" • "+classroomEscape(b.chapter||"")+"</p>"+teamHtml+"<p class='muted'>कुल विद्यार्थी: "+teams.reduce((n,t)=>n+(t.members||[]).length,0)+"</p>"+controls+" <a class='secondary' href='/battle.html' target='_blank' rel='noopener'>Student Room Page ↗</a> <button type='button' class='secondary battle-score' data-id='"+id+"'>View Score</button></article>";
  }).join(""):"<p class='muted'>इस Class में अभी कोई Quiz Room नहीं है।</p>";
  let cards=root.querySelector(".team-battle-cards");if(!cards){cards=document.createElement("div");cards.className="team-battle-cards";root.appendChild(cards);}cards.innerHTML=html;
  root.querySelectorAll(".battle-activate").forEach(button=>button.addEventListener("click",()=>setTeamBattleStatus(button.dataset.id,"active")));
  root.querySelectorAll(".battle-finish").forEach(button=>button.addEventListener("click",()=>setTeamBattleStatus(button.dataset.id,"finished")));
  root.querySelectorAll(".battle-score").forEach(button=>button.addEventListener("click",()=>showTeamBattleScore(button.dataset.id)));
 }catch(error){root.innerHTML="<p class='muted'>Room list load नहीं हुई: "+classroomEscape(error.message)+"</p>";}
}
async function setTeamBattleStatus(id,status){
 const label=status==="active"?"Start":"Finish";
 if(status==="active"&&!confirm("Quiz अभी शुरू करें? सभी joined students और उनकी teams lock हो जाएँगी। इसके बाद नए students join नहीं कर सकेंगे।"))return;
 try{await classroomApi("/api/team-battles/"+encodeURIComponent(id),{method:"PATCH",body:JSON.stringify({status})});toast("Quiz Room "+(status==="active"?"started":"finished"));await loadTeamBattleList();}
 catch(error){toast(label+" failed: "+error.message);}
}
async function showTeamBattleScore(id){
 try{
  const data=await classroomApi("/api/team-battles/"+encodeURIComponent(id)+"/score",{headers:{}});
  const lines=(data.teams||[]).map(row=>row.team+": "+row.points+" points ("+row.correct+" correct / "+row.answers+" answers)").join("\n");
  alert(lines||"अभी कोई answer submit नहीं हुआ है।");
 }catch(error){toast("Score load failed: "+error.message);}
}
if($("createTeamBattle"))$("createTeamBattle").addEventListener("click",async()=>{
 const button=$("createTeamBattle"),status=$("battleStatus");
 const password=$("battleRoomPassword")?.value||"";
 const payload={
  room_mode:true,room_password:password,
  title:$("battleTitle")?.value.trim()||"Quiz Room",
  class_name:$("battleClass")?.value||"",
  subject:$("battleSubject")?.value||"",chapter:$("battleChapter")?.value||"",
  teams:[{name:"Team A",members:[]},{name:"Team B",members:[]}]
 };
 if(password.trim().length<4){if(status)status.textContent="Room Password कम-से-कम 4 characters का रखें।";return;}
 if(!payload.subject||!payload.chapter){if(status)status.textContent="पहले Subject और Chapter चुनें।";return;}
 if(button){button.disabled=true;button.textContent="Creating Room…";}
 if(status)status.textContent="Quiz Room बनाया जा रहा है…";
 try{
  const data=await classroomApi("/api/team-battles",{method:"POST",body:JSON.stringify(payload)});
  currentTeacherBattleId=data.battle?.id||"";
  if(status)status.innerHTML="✓ Room बन गया! <b>"+classroomEscape(payload.class_name)+" / "+classroomEscape(payload.subject)+" / "+classroomEscape(payload.chapter)+"</b><br>Room Password: <b>"+classroomEscape(password)+"</b><br>अब नीचे Start Room दबाएँ। Students को यह Password और <a href='/battle.html' target='_blank' rel='noopener'>Join Page</a> दें।";
  toast("Quiz Room created");
  await loadTeamBattleList();
 }catch(error){if(status)status.textContent="Create failed: "+error.message;toast("Quiz Room: "+error.message);}
 finally{if(button){button.disabled=false;button.textContent="＋ Create Quiz Room";}}
});
if($("battleClass"))$("battleClass").addEventListener("change",()=>{updateBattleRoomSubjects();loadTeamBattleList();});
if($("battleSubject"))$("battleSubject").addEventListener("change",updateBattleRoomChapters);
loadBattleCatalog();
if($("refreshLeaderboard"))$("refreshLeaderboard").addEventListener("click",async()=>{
 const root=$("leaderboardList");if(root)root.textContent="Leaderboard loading…";
 try{
  const params=new URLSearchParams({class:$("leaderboardClass")?.value||"",period:$("leaderboardPeriod")?.value||"all"});
  const data=await classroomApi("/api/gamification/leaderboard?"+params.toString(),{headers:{}});
  const rows=data.leaderboard||[];
  if(root)root.innerHTML=rows.length?"<div class='table-wrap'><table><thead><tr><th>#</th><th>Student</th><th>Class</th><th>Points</th><th>Accuracy</th></tr></thead><tbody>"+rows.map((r,i)=>"<tr><td>"+(i+1)+"</td><td>"+classroomEscape(r.student_name)+"</td><td>"+classroomEscape(r.class_name)+"</td><td>"+r.points+"</td><td>"+r.accuracy+"%</td></tr>").join("")+"</tbody></table></div>":"<p class='muted'>अभी कोई points उपलब्ध नहीं हैं। Quiz या Team Battle के बाद यहाँ दिखेंगे।</p>";
 }catch(error){if(root)root.textContent="Leaderboard load failed: "+error.message;}
});
if($("leaderboardClass"))$("leaderboardClass").addEventListener("change",()=>{if($("refreshLeaderboard"))$("refreshLeaderboard").click();});
if($("leaderboardPeriod"))$("leaderboardPeriod").addEventListener("change",()=>{if($("refreshLeaderboard"))$("refreshLeaderboard").click();});
if($("refreshLeaderboard"))$("refreshLeaderboard").click();
if($("badgeStudentName"))$("badgeStudentName").addEventListener("change",async()=>{
 const name=$("badgeStudentName").value.trim(),cls=$("leaderboardClass")?.value||"";
 const root=$("studentBadges");if(!root||!name)return;
 try{
  const params=new URLSearchParams({studentName:name,class:cls});
  const data=await classroomApi("/api/gamification/badges?"+params.toString(),{headers:{}});
  root.textContent=(data.badges||[]).map(b=>b.badge_name||b.name||b.badge_code||"Badge").join(" • ")||"अभी कोई badge नहीं मिला।";
 }catch(error){root.textContent="Badges load failed: "+error.message;}
});
if($("teamBattleList")){loadTeamBattleList();setInterval(()=>{if(!document.hidden)loadTeamBattleList();},5000);}
