(() => {
  const adminKey = () => localStorage.getItem("sc_admin_key") || "";
  const speak = text => {
    if (!("speechSynthesis" in window)) return;
    window.speechSynthesis.cancel();
    const utterance = new SpeechSynthesisUtterance(text);
    utterance.lang = document.documentElement.lang === "en" ? "en-IN" : "hi-IN";
    window.speechSynthesis.speak(utterance);
  };
  async function askTeacher(question) {
    const response = await fetch("/api/learning/doubt", {
      method: "POST", headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ question, language: "hi" })
    });
    const data = await response.json();
    if (!response.ok) throw new Error(data.error || "AI Teacher unavailable");
    return data.answer || data.reply || data.explanation || JSON.stringify(data);
  }
  window.SmartClassroomVoiceTeacher = {
    async ask(question) { const answer = await askTeacher(question); speak(answer); return answer; },
    speak,
    startRecognition(onText, onError) {
      const Recognition = window.SpeechRecognition || window.webkitSpeechRecognition;
      if (!Recognition) { onError?.("इस browser में Voice Recognition उपलब्ध नहीं है।"); return null; }
      const recognition = new Recognition();
      recognition.lang = "hi-IN"; recognition.interimResults = false; recognition.maxAlternatives = 1;
      recognition.onresult = event => onText?.(event.results[0][0].transcript);
      recognition.onerror = event => onError?.(event.error || "Voice recognition failed");
      recognition.start(); return recognition;
    }
  };
  if ("serviceWorker" in navigator) window.addEventListener("load", () => navigator.serviceWorker.register("/sw.js").catch(() => {}));
  window.SmartClassroomOffline = {
    async cachePractice(filters) {
      const params = new URLSearchParams({ ...filters, count: "50", mode: "practice" });
      const response = await fetch("/api/guest/questions?" + params);
      const data = await response.json();
      if (!response.ok) throw new Error(data.error || "Practice questions unavailable");
      const key = "sc-offline-questions:" + [filters.cls, filters.subject, filters.chapter].join("|");
      localStorage.setItem(key, JSON.stringify({ savedAt: Date.now(), questions: data.questions }));
      return data.questions.length;
    },
    getPractice(filters) {
      const key = "sc-offline-questions:" + [filters.cls, filters.subject, filters.chapter].join("|");
      try { return JSON.parse(localStorage.getItem(key) || "null"); } catch { return null; }
    }
  };
})();
