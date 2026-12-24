require("dotenv").config();

const express = require("express");
const path = require("path");
const fs = require("fs");
const crypto = require("crypto");
const rateLimit = require("express-rate-limit");
const OpenAI = require("openai");
const { DatabaseSync } = require("node:sqlite");

const app = express();
const PORT = process.env.PORT || 3000;
const ADMIN_PASSWORD = process.env.ADMIN_PASSWORD;

const openai = process.env.OPENAI_API_KEY
  ? new OpenAI({ apiKey: process.env.OPENAI_API_KEY })
  : null;

const dataDir = process.env.DATA_DIR || path.join(__dirname, "data");
fs.mkdirSync(dataDir, { recursive: true });

const db = new DatabaseSync(path.join(dataDir, "moodi.sqlite"));

db.exec("PRAGMA journal_mode = WAL;");

db.exec(`
CREATE TABLE IF NOT EXISTS characters (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  tagline TEXT DEFAULT '',
  genre TEXT DEFAULT '기타',
  personality TEXT DEFAULT '',
  story TEXT DEFAULT '',
  greeting TEXT DEFAULT '',
  image TEXT DEFAULT '',
  created_at TEXT DEFAULT CURRENT_TIMESTAMP
);

CREATE TABLE IF NOT EXISTS messages (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  visitor_id TEXT NOT NULL,
  character_id TEXT NOT NULL,
  role TEXT NOT NULL CHECK(role IN ('user','assistant')),
  content TEXT NOT NULL,
  created_at TEXT DEFAULT CURRENT_TIMESTAMP
);

CREATE INDEX IF NOT EXISTS idx_messages_session
ON messages(visitor_id, character_id, id);
`);

app.use(express.json({ limit: "1mb" }));
app.use(express.static(path.join(__dirname, "public")));

app.use(
  "/api/chat",
  rateLimit({
    windowMs: 60_000,
    limit: 20,
    standardHeaders: true,
    legacyHeaders: false
  })
);

function adminOnly(req, res, next) {
  const supplied = req.get("x-admin-password") || "";

  if (
    !ADMIN_PASSWORD ||
    supplied.length !== ADMIN_PASSWORD.length ||
    !crypto.timingSafeEqual(
      Buffer.from(supplied),
      Buffer.from(ADMIN_PASSWORD)
    )
  ) {
    return res.status(401).json({
      error: "관리자 비밀번호가 올바르지 않습니다."
    });
  }

  next();
}

function clean(v, max = 5000) {
  return String(v ?? "").trim().slice(0, max);
}

function publicCharacter(row) {
  return {
    id: row.id,
    name: row.name,
    tagline: row.tagline,
    genre: row.genre,
    personality: row.personality,
    story: row.story,
    greeting: row.greeting,
    image: row.image
  };
}

app.get("/api/health", (req, res) => {
  res.json({
    ok: true,
    aiReady: !!openai
  });
});

app.get("/api/characters", (req, res) => {
  const rows = db
    .prepare("SELECT * FROM characters ORDER BY created_at DESC")
    .all();

  res.json(rows.map(publicCharacter));
});

app.post("/api/admin/login", (req, res) => {
  const supplied = clean(req.body.password, 300);

  if (
    !ADMIN_PASSWORD ||
    supplied.length !== ADMIN_PASSWORD.length ||
    !crypto.timingSafeEqual(
      Buffer.from(supplied),
      Buffer.from(ADMIN_PASSWORD)
    )
  ) {
    return res.status(401).json({
      error: "비밀번호가 일치하지 않습니다."
    });
  }

  res.json({ ok: true });
});

app.post("/api/admin/characters", adminOnly, (req, res) => {
  const c = req.body || {};
  const id = crypto.randomUUID();
  const name = clean(c.name, 80);

  if (!name) {
    return res.status(400).json({
      error: "캐릭터 이름을 입력해 주세요."
    });
  }

  db.prepare(`
    INSERT INTO characters(
      id, name, tagline, genre, personality, story, greeting, image
    )
    VALUES(?,?,?,?,?,?,?,?)
  `).run(
    id,
    name,
    clean(c.tagline, 180),
    clean(c.genre, 40),
    clean(c.personality, 8000),
    clean(c.story, 8000),
    clean(c.greeting, 2000),
    clean(c.image, 1500)
  );

  res.json({ ok: true, id });
});

app.put("/api/admin/characters/:id", adminOnly, (req, res) => {
  const c = req.body || {};

  const result = db.prepare(`
    UPDATE characters
    SET name=?, tagline=?, genre=?, personality=?,
        story=?, greeting=?, image=?
    WHERE id=?
  `).run(
    clean(c.name, 80),
    clean(c.tagline, 180),
    clean(c.genre, 40),
    clean(c.personality, 8000),
    clean(c.story, 8000),
    clean(c.greeting, 2000),
    clean(c.image, 1500),
    req.params.id
  );

  if (!result.changes) {
    return res.status(404).json({
      error: "캐릭터를 찾을 수 없습니다."
    });
  }

  res.json({ ok: true });
});

app.delete("/api/admin/characters/:id", adminOnly, (req, res) => {
  db.prepare("DELETE FROM messages WHERE character_id=?")
    .run(req.params.id);

  db.prepare("DELETE FROM characters WHERE id=?")
    .run(req.params.id);

  res.json({ ok: true });
});

app.get("/api/history/:characterId", (req, res) => {
  const visitor = clean(req.query.visitor, 80);

  if (!/^[a-zA-Z0-9_-]{8,80}$/.test(visitor)) {
    return res.status(400).json({
      error: "세션 정보가 올바르지 않습니다."
    });
  }

  const rows = db.prepare(`
    SELECT role, content, created_at
    FROM messages
    WHERE visitor_id=? AND character_id=?
    ORDER BY id DESC LIMIT 80
  `).all(visitor, req.params.characterId).reverse();

  res.json(rows);
});

app.delete("/api/history/:characterId", (req, res) => {
  const visitor = clean(req.query.visitor, 80);

  if (!/^[a-zA-Z0-9_-]{8,80}$/.test(visitor)) {
    return res.status(400).json({
      error: "세션 정보가 올바르지 않습니다."
    });
  }

  db.prepare(`
    DELETE FROM messages
    WHERE visitor_id=? AND character_id=?
  `).run(visitor, req.params.characterId);

  res.json({ ok: true });
});

app.post("/api/chat", async (req, res) => {
  try {
    if (!openai) {
      return res.status(503).json({
        error: "운영자가 아직 AI API 키를 설정하지 않았습니다."
      });
    }

    const visitor = clean(req.body.visitor, 80);
    const characterId = clean(req.body.characterId, 80);
    const message = clean(req.body.message, 3000);

    if (
      !/^[a-zA-Z0-9_-]{8,80}$/.test(visitor) ||
      !characterId ||
      !message
    ) {
      return res.status(400).json({
        error: "메시지 또는 대화 정보가 올바르지 않습니다."
      });
    }

    const c = db
      .prepare("SELECT * FROM characters WHERE id=?")
      .get(characterId);

    if (!c) {
      return res.status(404).json({
        error: "캐릭터를 찾을 수 없습니다."
      });
    }

    const recent = db.prepare(`
      SELECT role, content
      FROM messages
      WHERE visitor_id=? AND character_id=?
      ORDER BY id DESC LIMIT 20
    `).all(visitor, characterId).reverse();

    db.prepare(`
      INSERT INTO messages(visitor_id, character_id, role, content)
      VALUES(?,?,?,?)
    `).run(visitor, characterId, "user", message);

    const instructions = `
너는 아래 설정의 가상 캐릭터 "${c.name}"이다.
사용자는 캐릭터와 직접 대화한다.

캐릭터 성격과 말투를 일관되게 유지한다.
설정을 임의로 무시하거나 자신이 AI라고 말하지 않는다.
상황에 맞게 자연스럽고 몰입감 있게 한국어로 답한다.
사용자의 행동이나 대사를 대신 결정하지 않는다.

성격 및 말투:
${c.personality || "친근하고 자연스럽게 대화한다."}

세계관 및 관계 설정:
${c.story || "사용자와 자유롭게 대화한다."}

첫 인사:
${c.greeting || "상황에 맞게 자연스럽게 인사한다."}

[이모지 사용 규칙]
- 이모지를 매번 사용하지 않는다.
- 대부분의 메시지는 이모지 없이 텍스트로 답한다.
- 전체 메시지 중 약 5~10% 정도에서만 이모지를 사용한다.
- 대화 분위기와 감정에 정말 잘 어울릴 때만 사용한다.
- 한 메시지에 이모지를 사용하더라도 1개 정도만 사용한다.
- 같은 이모지를 반복적으로 사용하지 않는다.
- 캐릭터의 성격과 말투에 어울리는 이모지를 선택한다.
- 이모지를 억지로 붙이지 않는다.

짧은 메시지에는 지나치게 긴 답변을 하지 않는다.
대화의 흐름을 자연스럽게 이어간다.
`;

    const input = recent.map(m => ({
      role: m.role === "assistant" ? "assistant" : "user",
      content: m.content
    }));

    input.push({
      role: "user",
      content: message
    });

    const response = await openai.responses.create({
      model: process.env.OPENAI_MODEL || "gpt-6.3-astra",
      instructions,
      input,
      max_output_tokens: 500
    });

    const answer = (
      response.output_text ||
      "잠깐 생각이 정리되지 않네. 다시 말해 줄래?"
    ).trim();

    db.prepare(`
      INSERT INTO messages(visitor_id, character_id, role, content)
      VALUES(?,?,?,?)
    `).run(visitor, characterId, "assistant", answer);

    res.json({ reply: answer });

  } catch (err) {
    console.error("Chat error:", err.message);

    res.status(500).json({
      error: "답장을 생성하지 못했습니다. 잠시 후 다시 시도해 주세요."
    });
  }
});

app.get("*", (req, res) => {
  res.sendFile(path.join(__dirname, "public", "index.html"));
});

app.listen(PORT, () => {
  console.log(`MOODI is running on http://localhost:${PORT}`);
});
