// 요리 모임 날짜 맞추기 — 공용 데이터 API
// 저장소: ① Upstash Redis REST (UPSTASH_REDIS_REST_URL/TOKEN · KV_REST_API_URL/TOKEN)
//        ② Neon/Postgres HTTP SQL (DATABASE_URL / POSTGRES_URL)

const REDIS_KEY = 'cooking-date-picker:participants:v1';
const DATE_RE = /^(2026-12-(0[1-9]|[12][0-9]|3[01])|2027-01-(0[1-9]|[12][0-9]|3[01]))$/;
const MAX_PARTICIPANTS = 60;
const MAX_NAME = 16;
const MAX_MEMO = 120;

function send(res, status, body) {
  res.statusCode = status;
  res.setHeader('Content-Type', 'application/json; charset=utf-8');
  res.setHeader('Cache-Control', 'no-store, max-age=0, must-revalidate');
  res.end(JSON.stringify(body));
}

function backend() {
  const rUrl = process.env.UPSTASH_REDIS_REST_URL || process.env.KV_REST_API_URL;
  const rTok = process.env.UPSTASH_REDIS_REST_TOKEN || process.env.KV_REST_API_TOKEN;
  if (rUrl && rTok) return { kind: 'redis', url: rUrl.replace(/\/+$/, ''), token: rTok };
  const pg = process.env.DATABASE_URL || process.env.POSTGRES_URL || process.env.NEON_DATABASE_URL;
  if (pg && /^postgres(ql)?:\/\//.test(pg)) return { kind: 'postgres', url: pg };
  return null;
}

function cleanName(v) {
  return String(v == null ? '' : v)
    .replace(/[\u0000-\u001f\u007f]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, MAX_NAME);
}

function cleanParticipant(input) {
  if (!input || typeof input !== 'object') return null;
  const name = cleanName(input.name);
  if (!name) return null;
  const okSet = new Set();
  if (Array.isArray(input.ok)) {
    for (const d of input.ok) if (typeof d === 'string' && DATE_RE.test(d)) okSet.add(d);
  }
  const noSet = new Set();
  if (Array.isArray(input.no)) {
    for (const d of input.no) if (typeof d === 'string' && DATE_RE.test(d) && !okSet.has(d)) noSet.add(d);
  }
  const memo = String(input.memo == null ? '' : input.memo)
    .replace(/[\u0000-\u001f\u007f]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, MAX_MEMO);
  return { name, ok: [...okSet].sort(), no: [...noSet].sort(), memo };
}

function normalizeStored(raw, nameFallback) {
  const p = cleanParticipant(Object.assign({ name: nameFallback }, raw || {}));
  if (!p) return null;
  const updatedAt = raw && typeof raw.updatedAt === 'string' ? raw.updatedAt : '';
  return Object.assign(p, { updatedAt });
}

function sortList(list) {
  return list.sort((a, b) => {
    const t = String(a.updatedAt).localeCompare(String(b.updatedAt));
    return t !== 0 ? t : a.name.localeCompare(b.name, 'ko');
  });
}

/* ---------------- Upstash Redis REST ---------------- */

async function redisFetch(cfg, path, payload) {
  const init = {
    method: payload === undefined ? 'GET' : 'POST',
    headers: { Authorization: `Bearer ${cfg.token}` },
    cache: 'no-store',
  };
  if (payload !== undefined) {
    init.headers['Content-Type'] = 'application/json';
    init.body = JSON.stringify(payload);
  }
  const r = await fetch(`${cfg.url}/${path}`, init);
  const text = await r.text();
  if (!r.ok) throw new Error(`redis ${r.status}: ${text.slice(0, 200)}`);
  try {
    return JSON.parse(text);
  } catch (e) {
    throw new Error('redis: invalid response');
  }
}

async function redisList(cfg) {
  const data = await redisFetch(cfg, `hgetall/${encodeURIComponent(REDIS_KEY)}`);
  const arr = (data && Array.isArray(data.result)) ? data.result : [];
  const out = [];
  for (let i = 0; i + 1 < arr.length; i += 2) {
    try {
      const parsed = JSON.parse(arr[i + 1]);
      const p = normalizeStored(parsed, arr[i]);
      if (p) out.push(p);
    } catch (e) { /* skip corrupted field */ }
  }
  return sortList(out);
}

async function redisSave(cfg, participant) {
  const record = Object.assign({}, participant, { updatedAt: new Date().toISOString() });
  const res = await redisFetch(cfg, 'pipeline', [
    ['HSET', REDIS_KEY, record.name, JSON.stringify(record)],
  ]);
  if (Array.isArray(res) && res[0] && res[0].error) throw new Error(String(res[0].error));
}

async function redisDelete(cfg, name) {
  const res = await redisFetch(cfg, 'pipeline', [['HDEL', REDIS_KEY, name]]);
  if (Array.isArray(res) && res[0] && res[0].error) throw new Error(String(res[0].error));
}

/* ---------------- Neon / Postgres HTTP SQL ---------------- */

let tableReady = false;

async function pgQuery(pgUrl, query, params) {
  const u = new URL(pgUrl);
  // HTTP SQL 엔드포인트는 풀러 호스트(-pooler)가 아닌 직접 호스트에서도 동일하게 동작한다.
  const host = u.hostname.replace('-pooler.', '.');
  const r = await fetch(`https://${host}/sql`, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      'Neon-Connection-String': pgUrl,
    },
    body: JSON.stringify({ query, params: params || [] }),
    cache: 'no-store',
  });
  const text = await r.text();
  if (!r.ok) throw new Error(`neon ${r.status}: ${text.slice(0, 200)}`);
  return JSON.parse(text);
}

async function pgEnsure(pgUrl) {
  if (tableReady) return;
  await pgQuery(pgUrl, 'CREATE TABLE IF NOT EXISTS cooking_participants (name TEXT PRIMARY KEY, data JSONB NOT NULL, updated_at TIMESTAMPTZ NOT NULL DEFAULT now())');
  tableReady = true;
}

async function pgList(pgUrl) {
  await pgEnsure(pgUrl);
  const data = await pgQuery(pgUrl, 'SELECT name, data, updated_at FROM cooking_participants ORDER BY updated_at ASC, name ASC');
  const rows = (data && Array.isArray(data.rows)) ? data.rows : [];
  const out = [];
  for (const row of rows) {
    let parsed = row.data;
    if (typeof parsed === 'string') {
      try { parsed = JSON.parse(parsed); } catch (e) { parsed = null; }
    }
    const p = normalizeStored(parsed, row.name);
    if (p) {
      if (row.updated_at) p.updatedAt = new Date(row.updated_at).toISOString();
      out.push(p);
    }
  }
  return out;
}

async function pgSave(pgUrl, participant) {
  await pgEnsure(pgUrl);
  const payload = JSON.stringify({ name: participant.name, ok: participant.ok, no: participant.no, memo: participant.memo });
  await pgQuery(
    pgUrl,
    `INSERT INTO cooking_participants (name, data, updated_at) VALUES ($1, $2::jsonb, now())
     ON CONFLICT (name) DO UPDATE SET data = EXCLUDED.data, updated_at = now()`,
    [participant.name, payload]
  );
}

async function pgDelete(pgUrl, name) {
  await pgEnsure(pgUrl);
  await pgQuery(pgUrl, 'DELETE FROM cooking_participants WHERE name = $1', [name]);
}

/* ---------------- handlers ---------------- */

async function listAll(be) {
  return be.kind === 'redis' ? redisList(be) : pgList(be.url);
}

module.exports = async function handler(req, res) {
  const be = backend();
  try {
    if (req.method === 'GET') {
      if (!be) return send(res, 503, { ok: false, error: 'storage_not_configured' });
      const participants = await listAll(be);
      return send(res, 200, { ok: true, participants, serverTime: new Date().toISOString() });
    }

    if (req.method === 'POST') {
      if (!be) return send(res, 503, { ok: false, error: 'storage_not_configured' });
      let body = req.body;
      if (typeof body === 'string') {
        try { body = JSON.parse(body); } catch (e) { body = null; }
      }
      if (!body || typeof body !== 'object') return send(res, 400, { ok: false, error: 'bad_json' });

      const action = String(body.action || '');

      if (action === 'save') {
        const p = cleanParticipant(body.participant || body);
        if (!p) return send(res, 400, { ok: false, error: 'invalid_name' });
        const current = await listAll(be);
        const exists = current.some((x) => x.name === p.name);
        if (!exists && current.length >= MAX_PARTICIPANTS) {
          return send(res, 400, { ok: false, error: 'too_many_participants' });
        }
        // 기존 참여자의 메모가 빈 값으로 덮이지 않도록: 클라이언트가 보낸 값을 그대로 저장한다.
        if (be.kind === 'redis') await redisSave(be, p);
        else await pgSave(be.url, p);
        const participants = await listAll(be);
        return send(res, 200, { ok: true, participants, serverTime: new Date().toISOString() });
      }

      if (action === 'delete') {
        const name = cleanName(body.name);
        if (!name) return send(res, 400, { ok: false, error: 'invalid_name' });
        if (be.kind === 'redis') await redisDelete(be, name);
        else await pgDelete(be.url, name);
        const participants = await listAll(be);
        return send(res, 200, { ok: true, participants, serverTime: new Date().toISOString() });
      }

      return send(res, 400, { ok: false, error: 'unknown_action' });
    }

    res.setHeader('Allow', 'GET, POST');
    return send(res, 405, { ok: false, error: 'method_not_allowed' });
  } catch (err) {
    return send(res, 500, { ok: false, error: 'server_error', detail: String(err && err.message || err).slice(0, 200) });
  }
};
