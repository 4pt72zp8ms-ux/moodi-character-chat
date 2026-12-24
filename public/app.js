let characters = [];
let current = null;
let visitor = localStorage.getItem("moodi_visitor");

if (!visitor) {
  visitor = crypto.randomUUID
    ? crypto.randomUUID()
    : "v" + Date.now() + Math.random().toString(36).slice(2);

  localStorage.setItem("moodi_visitor", visitor);
}

let adminPassword = sessionStorage.getItem("moodi_admin") || "";

const $ = id => document.getElementById(id);

const esc = s => String(s ?? "").replace(/[&<>"']/g, c => ({
  "&": "&amp;",
  "<": "&lt;",
  ">": "&gt;",
  '"': "&quot;",
  "'": "&#39;"
}[c]));

async function api(url, opts = {}) {
  const r = await fetch(url, {
    ...opts,
    headers: {
      "Content-Type": "application/json",
      ...(opts.headers || {})
    }
  });

  let d = {};
  try {
    d = await r.json();
  } catch {}

  if (!r.ok) throw Error(d.error || "요청을 처리하지 못했습니다.");

  return d;
}

function toast(t) {
  $("toast").textContent = t;
  $("toast").classList.add("show");
  setTimeout(() => $("toast").classList.remove("show"), 2400);
}

async function load() {
  try {
    characters = await api("/api/characters");
    render();
  } catch (e) {
    toast(e.message);
  }
}

function render() {
  const q = $("search").value.toLowerCase();
  const g = $("genre").value;

  const list = characters.filter(c =>
    (!g || c.genre === g) &&
    [c.name, c.tagline, c.genre, c.personality]
      .join(" ")
      .toLowerCase()
      .includes(q)
  );

  $("total").textContent = list.length + " CHARACTERS";

  $("cards").innerHTML = list.length
    ? list.map(c => `
      <article class="card">
        <div class="cover">
          ${c.image ? `<img src="${esc(c.image)}" alt="">` : "✧"}
          <span class="tag">${esc(c.genre)}</span>
        </div>
        <div class="card-content">
          <h3>${esc(c.name)}</h3>
          <p>${esc(c.tagline || "새로운 이야기를 시작해 보세요.")}</p>
          <div class="card-bottom">
            <small>✦ CHARACTER</small>
            <button class="start" onclick="openChat('${c.id}')">대화하기 →</button>
          </div>
        </div>
      </article>
    `).join("")
    : '<div class="empty"><b>아직 등록된 캐릭터가 없어요.</b>새로운 캐릭터가 등록되면 이곳에 표시됩니다.</div>';
}

function showAdmin() {
  $("admin").classList.add("show");
  $("loginArea").hidden = !!adminPassword;
  $("manageArea").hidden = !adminPassword;

  if (adminPassword) loadAdmin();
}

function hideAdmin() {
  $("admin").classList.remove("show");
}

async function adminLogin() {
  try {
    const p = $("adminPass").value;

    await api("/api/admin/login", {
      method: "POST",
      body: JSON.stringify({ password: p })
    });

    adminPassword = p;
    sessionStorage.setItem("moodi_admin", p);

    showAdmin();
    toast("관리자 로그인 성공");
  } catch (e) {
    toast(e.message);
  }
}

function adminLogout() {
  adminPassword = "";
  sessionStorage.removeItem("moodi_admin");

  $("loginArea").hidden = false;
  $("manageArea").hidden = true;
}

async function loadAdmin() {
  try {
    characters = await api("/api/characters");
    render();

    $("adminList").innerHTML = characters.map(c => `
      <div class="admin-item">
        <span>${esc(c.name)} · ${esc(c.genre)}</span>
        <button class="soft" onclick="editChar('${c.id}')">수정</button>
        <button class="soft" onclick="deleteChar('${c.id}')">삭제</button>
      </div>
    `).join("") || '<p class="muted">등록된 캐릭터가 없습니다.</p>';
  } catch (e) {
    toast(e.message);
  }
}

function resetForm() {
  $("charForm").reset();
  $("editId").value = "";
}

function editChar(id) {
  const c = characters.find(x => x.id === id);
  if (!c) return;

  $("editId").value = c.id;
  $("name").value = c.name;
  $("tagline").value = c.tagline;
  $("charGenre").value = c.genre;
  $("personality").value = c.personality;
  $("story").value = c.story;
  $("greeting").value = c.greeting;
  $("image").value = c.image;

  window.scrollTo(0, 0);
}

$("charForm").addEventListener("submit", async e => {
  e.preventDefault();

  const id = $("editId").value;

  const body = {
    name: $("name").value,
    tagline: $("tagline").value,
    genre: $("charGenre").value,
    personality: $("personality").value,
    story: $("story").value,
    greeting: $("greeting").value,
    image: $("image").value
  };

  try {
    await api(
      id ? "/api/admin/characters/" + id : "/api/admin/characters",
      {
        method: id ? "PUT" : "POST",
        headers: { "x-admin-password": adminPassword },
        body: JSON.stringify(body)
      }
    );

    resetForm();
    await loadAdmin();
    toast("저장했습니다.");
  } catch (e) {
    toast(e.message);
  }
});

async function deleteChar(id) {
  if (!confirm("이 캐릭터와 저장된 대화를 삭제할까요?")) return;

  try {
    await api("/api/admin/characters/" + id, {
      method: "DELETE",
      headers: { "x-admin-password": adminPassword }
    });

    await loadAdmin();
    toast("삭제했습니다.");
  } catch (e) {
    toast(e.message);
  }
}

// 답변을 최대 3개의 말풍선으로 분리
function splitReply(text) {
  text = String(text || "").trim();
  if (!text) return [];

  // 줄바꿈과 문장 부호를 기준으로 나누기
  const parts = text
    .split(/\n+/)
    .flatMap(line =>
      line.match(/[^.!?。！？]+[.!?。！？]+|[^.!?。！？]+$/g) || []
    )
    .map(s => s.trim())
    .filter(Boolean);

  if (parts.length <= 1) return [text];
  if (parts.length <= 3) return parts;

  // 문장들을 최대 3개 그룹으로 나누기
  const result = [];
  const groupCount = 3;
  const groupSize = Math.ceil(parts.length / groupCount);

  for (let i = 0; i < parts.length; i += groupSize) {
    result.push(parts.slice(i, i + groupSize).join(" "));
  }

  return result.slice(0, 3);
}

function addBubble(role, text) {
  const d = document.createElement("div");

  d.className = "bubble " + (role === "user" ? "user" : "assistant");
  d.textContent = text;

  $("messages").appendChild(d);
  $("messages").scrollTop = $("messages").scrollHeight;
}

// 캐릭터 답변을 여러 말풍선으로 표시
async function showAssistantReply(text) {
  const parts = splitReply(text);

  for (let i = 0; i < parts.length; i++) {
    addBubble("assistant", parts[i]);

    if (i < parts.length - 1) {
      await new Promise(resolve => setTimeout(resolve, 600));
    }
  }
}

async function openChat(id) {
  current = characters.find(c => c.id === id);
  if (!current) return;

  $("chatName").textContent = current.name;
  $("chatGenre").textContent = current.genre;

  $("chatAvatar").innerHTML = current.image
    ? `<img src="${esc(current.image)}">`
    : "✧";

  $("chat").classList.add("show");
  $("messages").innerHTML = "";

  try {
    const history = await api(
      `/api/history/${id}?visitor=${encodeURIComponent(visitor)}`
    );

    if (!history.length) {
      await showAssistantReply(
        current.greeting || "안녕. 오늘은 무슨 이야기를 해 볼까?"
      );
    } else {
      for (const m of history) {
        if (m.role === "assistant") {
          await showAssistantReply(m.content);
        } else {
          addBubble("user", m.content);
        }
      }
    }
  } catch (e) {
    toast(e.message);
  }
}

function closeChat() {
  $("chat").classList.remove("show");
  current = null;
}

async function send() {
  const text = $("chatInput").value.trim();

  if (!text || !current) return;

  $("chatInput").value = "";
  addBubble("user", text);

  const typing = document.createElement("div");
  typing.className = "typing";
  typing.textContent = current.name + " 입력 중…";

  $("messages").appendChild(typing);
  $("messages").scrollTop = $("messages").scrollHeight;

  $("chatInput").disabled = true;

  try {
    const data = await api("/api/chat", {
      method: "POST",
      body: JSON.stringify({
        visitor,
        characterId: current.id,
        message: text
      })
    });

    typing.remove();
    await showAssistantReply(data.reply);
  } catch (e) {
    typing.remove();

    addBubble(
      "assistant",
      "앗, 답장을 보내지 못했어. 잠시 후 다시 말 걸어 줘."
    );

    toast(e.message);
  } finally {
    $("chatInput").disabled = false;
    $("chatInput").focus();
  }
}

async function clearHistory() {
  if (!current || !confirm("이 캐릭터와의 대화 기록을 모두 지울까요?")) {
    return;
  }

  try {
    await api(
      `/api/history/${current.id}?visitor=${encodeURIComponent(visitor)}`,
      { method: "DELETE" }
    );

    $("messages").innerHTML = "";

    await showAssistantReply(
      current.greeting || "다시 처음부터 이야기해 볼까?"
    );

    toast("대화 기록을 초기화했어요.");
  } catch (e) {
    toast(e.message);
  }
}

load();
