const http = require('http');
const crypto = require('crypto');

const PORT = process.env.PORT || 3000;
const KEY = process.env.AGNES_API_KEY || '';
const NOVAI_KEY = process.env.NOVAI_API_KEY || '';
const VMODEL_KEY = process.env.VMODEL_API_KEY || '';
const KIE_KEY = process.env.KIE_API_KEY || '';
const PIAPI_KEY = process.env.PIAPI_API_KEY || '';
const WAVESPEED_KEY = process.env.WAVESPEED_API_KEY || '';
const EMIX_KEY = process.env.EMIX_API_KEY || '';
const BASE = 'https://apihub.agnes-ai.com';
const GOOGLE_CLIENT_ID = process.env.GOOGLE_CLIENT_ID || '';
const AUTH_SECRET = process.env.AUTH_SECRET || 'maof-studio-secret-change-me';
let pool = null;
if (process.env.DATABASE_URL) {
  try {
    const { Pool } = require('pg');
    pool = new Pool({ connectionString: process.env.DATABASE_URL, ssl: /render\.com|neon\.tech|sslmode=require/.test(process.env.DATABASE_URL) ? { rejectUnauthorized: false } : undefined });
    pool.query(`CREATE TABLE IF NOT EXISTS maof_creations (id SERIAL PRIMARY KEY, email TEXT NOT NULL, type TEXT NOT NULL, title TEXT, content TEXT, created_at TIMESTAMPTZ DEFAULT now())`).catch(e => console.error('db creations', e.message));
    pool.query(`CREATE TABLE IF NOT EXISTS maof_users (id SERIAL PRIMARY KEY, name TEXT NOT NULL, email TEXT UNIQUE NOT NULL, pass_hash TEXT, picture TEXT, provider TEXT DEFAULT 'email', created_at TIMESTAMPTZ DEFAULT now())`).catch(e => console.error('db init', e.message));
  } catch (e) { console.error('pg load', e.message); }
}
const memUsers = new Map();
async function findUser(email) {
  if (pool) { const r = await pool.query('SELECT * FROM maof_users WHERE email=$1', [email]); return r.rows[0] || null; }
  return memUsers.get(email) || null;
}
async function createUser(u) {
  if (pool) {
    const r = await pool.query('INSERT INTO maof_users (name,email,pass_hash,picture,provider) VALUES ($1,$2,$3,$4,$5) RETURNING *', [u.name, u.email, u.pass_hash || null, u.picture || null, u.provider || 'email']);
    return r.rows[0];
  }
  memUsers.set(u.email, u); return u;
}
function hashPass(pass) { const salt = crypto.randomBytes(16).toString('hex'); return salt + ':' + crypto.scryptSync(pass, salt, 64).toString('hex'); }
function verifyPass(pass, stored) {
  if (!stored) return false;
  const [salt, hash] = stored.split(':');
  const calc = crypto.scryptSync(pass, salt, 64).toString('hex');
  return hash.length === calc.length && crypto.timingSafeEqual(Buffer.from(hash), Buffer.from(calc));
}
function makeToken(user) {
  const payload = Buffer.from(JSON.stringify({ email: user.email, name: user.name, picture: user.picture || null, exp: Date.now() + 30*24*3600*1000 })).toString('base64url');
  return payload + '.' + crypto.createHmac('sha256', AUTH_SECRET).update(payload).digest('base64url');
}
function verifyToken(token) {
  try {
    const [payload, sig] = String(token || '').split('.');
    const calc = crypto.createHmac('sha256', AUTH_SECRET).update(payload).digest('base64url');
    if (!sig || sig.length !== calc.length || !crypto.timingSafeEqual(Buffer.from(sig), Buffer.from(calc))) return null;
    const data = JSON.parse(Buffer.from(payload, 'base64url').toString());
    if (!data.email || data.exp < Date.now()) return null;
    return data;
  } catch { return null; }
}
function publicUser(u) { return { name: u.name, email: u.email, picture: u.picture || null }; }
const VOICES = { male: 'male-qn-qingse', 'male-deep': 'male-qn-jingying', 'male-young': 'male-qn-badao', female: 'female-shaonv', 'female-warm': 'female-yujie', 'female-young': 'female-tianmei' };

function send(res, code, obj) {
  const body = JSON.stringify(obj);
  res.writeHead(code, {
    'Content-Type': 'application/json; charset=utf-8',
    'Access-Control-Allow-Origin': '*',
    'Access-Control-Allow-Methods': 'GET,POST,DELETE,OPTIONS',
    'Access-Control-Allow-Headers': 'Content-Type, Authorization'
  });
  res.end(body);
}

function readBody(req) {
  return new Promise((resolve) => {
    let data = '';
    req.on('data', (c) => { data += c; if (data.length > 1e6) req.destroy(); });
    req.on('end', () => { try { resolve(JSON.parse(data || '{}')); } catch { resolve({}); } });
  });
}

async function agnes(path, options = {}) {
  const r = await fetch(BASE + path, {
    ...options,
    headers: {
      'Authorization': 'Bearer ' + KEY,
      'Content-Type': 'application/json',
      ...(options.headers || {})
    }
  });
  const text = await r.text();
  let json = null;
  try { json = JSON.parse(text); } catch {}
  return { status: r.status, json, text };
}

async function novai(path, options = {}) {
  const r = await fetch('https://aiapi-pro.com' + path, {
    ...options,
    headers: {
      'Authorization': 'Bearer ' + NOVAI_KEY,
      'Content-Type': 'application/json',
      ...(options.headers || {})
    }
  });
  const text = await r.text();
  let json = null;
  try { json = JSON.parse(text); } catch {}
  return { status: r.status, json, text };
}

const server = http.createServer(async (req, res) => {
  const url = new URL(req.url, 'http://localhost');
  if (req.method === 'OPTIONS') return send(res, 204, {});
  try {
    if (url.pathname === '/api/health') {
      return send(res, 200, { ok: true, keyConfigured: !!KEY, db: !!pool, google: !!GOOGLE_CLIENT_ID, time: new Date().toISOString() });
    }
    if (url.pathname === '/api/auth/config') return send(res, 200, { googleClientId: GOOGLE_CLIENT_ID });
    if (url.pathname === '/api/auth/register' && req.method === 'POST') {
      const b = await readBody(req);
      const name = String(b.name || '').trim();
      const email = String(b.email || '').trim().toLowerCase();
      const password = String(b.password || '');
      if (!name || !/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(email) || password.length < 6) return send(res, 400, { error: 'invalid', message: 'נא למלא שם, אימייל תקין וסיסמה של 6 תווים לפחות' });
      if (await findUser(email)) return send(res, 409, { error: 'exists', message: 'האימייל כבר רשום, אפשר להתחבר' });
      const user = await createUser({ name, email, pass_hash: hashPass(password), provider: 'email' });
      return send(res, 200, { token: makeToken(user), user: publicUser(user) });
    }
    if (url.pathname === '/api/auth/login' && req.method === 'POST') {
      const b = await readBody(req);
      const email = String(b.email || '').trim().toLowerCase();
      const user = await findUser(email);
      if (!user || !verifyPass(String(b.password || ''), user.pass_hash)) return send(res, 401, { error: 'bad_credentials', message: 'אימייל או סיסמה לא נכונים' });
      return send(res, 200, { token: makeToken(user), user: publicUser(user) });
    }
    if (url.pathname === '/api/auth/google' && req.method === 'POST') {
      const b = await readBody(req);
      if (!b.credential) return send(res, 400, { error: 'missing_credential' });
      const r = await fetch('https://oauth2.googleapis.com/tokeninfo?id_token=' + encodeURIComponent(b.credential));
      const info = await r.json().catch(() => ({}));
      if (!r.ok || !info.email || (GOOGLE_CLIENT_ID && info.aud !== GOOGLE_CLIENT_ID)) return send(res, 401, { error: 'google_failed', message: 'ההתחברות עם Google נכשלה' });
      let user = await findUser(info.email.toLowerCase());
      if (!user) user = await createUser({ name: info.name || info.email, email: info.email.toLowerCase(), picture: info.picture || null, provider: 'google' });
      return send(res, 200, { token: makeToken(user), user: publicUser(user) });
    }
    if (url.pathname === '/api/creations' && req.method === 'POST') {
      const auth = verifyToken((req.headers.authorization || '').replace('Bearer ', ''));
      if (!auth) return send(res, 401, { error: 'login_required' });
      const b = await readBody(req);
      const type = String(b.type || 'site').slice(0, 30);
      const title = String(b.title || '').slice(0, 200);
      const content = String(b.content || '');
      if (!content || content.length > 1800000) return send(res, 400, { error: 'bad_content' });
      if (pool) {
        const r = await pool.query('INSERT INTO maof_creations (email,type,title,content) VALUES ($1,$2,$3,$4) RETURNING id, created_at', [auth.email, type, title, content]);
        return send(res, 200, { id: r.rows[0].id, created_at: r.rows[0].created_at });
      }
      return send(res, 503, { error: 'no_db' });
    }
    if (url.pathname === '/api/creations' && req.method === 'GET') {
      const auth = verifyToken((req.headers.authorization || '').replace('Bearer ', ''));
      if (!auth) return send(res, 401, { error: 'login_required' });
      if (!pool) return send(res, 200, { items: [] });
      const r = await pool.query('SELECT id,type,title,content,created_at FROM maof_creations WHERE email=$1 ORDER BY id DESC LIMIT 100', [auth.email]);
      return send(res, 200, { items: r.rows });
    }
    const delMatch = url.pathname.match(/^\/api\/creations\/(\d+)$/);
    if (delMatch && req.method === 'DELETE') {
      const auth = verifyToken((req.headers.authorization || '').replace('Bearer ', ''));
      if (!auth) return send(res, 401, { error: 'login_required' });
      if (pool) await pool.query('DELETE FROM maof_creations WHERE id=$1 AND email=$2', [Number(delMatch[1]), auth.email]);
      return send(res, 200, { ok: true });
    }
    if (url.pathname === '/api/build' && req.method === 'POST') {
      const b = await readBody(req);
      const prompt = String(b.prompt || '').trim();
      if (!prompt) return send(res, 400, { error: 'missing_prompt' });
      const lang = b.lang === 'en' ? 'English' : 'Hebrew';
      const kind = String(b.kind || 'site');
      const sys = 'You are the build engine of Maof AI, an app/site builder. The user describes ANY website or app they want - not only businesses. It can be a portfolio, blog, recipe site, learning platform, community, event page, dashboard, shop, landing page, personal page, anything. Build exactly what they asked, in ' + lang + '. Reply with ONLY valid JSON, no markdown, in this shape: {"name":"short name","tagline":"one line","emoji":"one emoji","theme":{"primary":"#hex","accent":"#hex","bg":"#hex dark","text":"#hex"},"hero":{"headline":"strong specific headline about their topic","sub":"2 sentences specific to their request","cta":"button text"},"sections":[{"type":"features|cards|list|gallery|pricing|faq|stats|steps|testimonials|form","title":"section title","items":[{"title":"...","text":"specific real content, 1-2 sentences","emoji":"one emoji","price":"only for pricing"}]}]}. Include 4-6 sections that fit the request (a recipe site gets recipes and steps, a portfolio gets projects, a learning app gets lessons and stats, a shop gets products and pricing). All content must be specific to the user request, never generic business filler, never "my business". Kind requested: ' + kind + '.';
      const tryChat = async (fn, model) => {
        const r = await fn('/v1/chat/completions', { method: 'POST', body: JSON.stringify({ model, messages: [{ role: 'system', content: sys }, { role: 'user', content: prompt }], temperature: 0.7 }) });
        const content = r.json && r.json.choices && r.json.choices[0] && r.json.choices[0].message && r.json.choices[0].message.content;
        if (!content) throw new Error('empty ' + r.status);
        const clean = content.replace(/```json|```/g, '').trim();
        const start = clean.indexOf('{'); const end = clean.lastIndexOf('}');
        return JSON.parse(clean.slice(start, end + 1));
      };
      try {
        let spec = null; let lastErr = null;
        const attempts = [[agnes, 'agnes-2.5-flash'], [agnes, 'agnes-2.0-flash'], [novai, 'glm-4.7-flash'], [novai, 'glm-4.6v-flash'], [novai, 'glm-4.1v-thinking-flash']];
        for (const [fn, model] of attempts) {
          try { spec = await tryChat(fn, model); if (spec) break; } catch (e) { lastErr = e; }
        }
        if (!spec) throw lastErr || new Error('all models failed');
        if (!spec || !spec.name || !spec.hero) throw new Error('bad spec');
        return send(res, 200, { spec });
      } catch (e) {
        return send(res, 502, { error: 'build_failed', detail: String(e.message || e).slice(0, 200) });
      }
    }
    if (url.pathname === '/api/build-html' && req.method === 'POST') {
      const b = await readBody(req);
      const prompt = String(b.prompt || '').trim();
      if (!prompt) return send(res, 400, { error: 'missing_prompt' });
      const lang = b.lang === 'en' ? 'English' : 'Hebrew';
      const kind = String(b.kind || 'site');
      const dir = b.lang === 'en' ? 'ltr' : 'rtl';
      const sys = `You are Maof AI, a world-class product builder like Base44/Lovable. Build a COMPLETE, polished, working ${kind} as ONE self-contained HTML file, exactly what the user asked - any topic, not only business. Language: ${lang}, dir=${dir}.
Requirements:
- Output ONLY the HTML document starting with <!DOCTYPE html>. No markdown fences, no explanations.
- Stunning modern design: rich gradients, glassmorphism, smooth animations, beautiful typography (system fonts), generous spacing, rounded cards, shadows. Dark premium look unless the topic asks otherwise. Fully responsive mobile-first, no horizontal overflow, no overlapping elements.
- Real specific content about the user's topic - never lorem ipsum, never generic filler. Rich sections fitting the request.
- Interactive and functional: working buttons, tabs, filters, forms with validation and success message, counters, sliders, FAQ accordions, cart/list logic with localStorage where relevant. For an app: app shell with bottom navigation and switching screens, real state. For a game: fully playable canvas game with touch + keyboard, score/lives/levels, start and game-over screens.
- SEO 100%: <title>, meta description, keywords, robots, canonical placeholder, Open Graph + Twitter cards, JSON-LD structured data, semantic header/main/section/footer, single h1, alt text, aria labels.
- All CSS in <style>, all JS in <script> at end of body. No external resources except emoji. No broken links: anchor links scroll inside the page.
- Keep it under ~700 lines but complete and impressive.`;
      const tryHtml = async (fn, model) => {
        const r = await fn('/v1/chat/completions', { method: 'POST', body: JSON.stringify({ model, messages: [{ role: 'system', content: sys }, { role: 'user', content: prompt }], temperature: 0.75, max_tokens: 12000 }) });
        let content = r.json && r.json.choices && r.json.choices[0] && r.json.choices[0].message && r.json.choices[0].message.content;
        if (!content) throw new Error('empty ' + r.status);
        content = content.replace(/```html|```/g, '').trim();
        const start = content.indexOf('<!DOCTYPE');
        if (start > 0) content = content.slice(start);
        if (!content.includes('<html') || !content.includes('</html>')) throw new Error('incomplete html');
        content = content
          .replace(/<meta[^>]+http-equiv=["']refresh["'][^>]*>/gi, '')
          .replace(/<base[^>]*>/gi, '')
          .replace(/target=["']_(top|parent)["']/gi, '')
          .replace(/https?:\/\/maof-studio\.onrender\.com[^"'\s]*/gi, '#');
        return content;
      };
      let html = null; let lastErr = null;
      const attempts = [[agnes, 'agnes-2.5-flash'], [agnes, 'agnes-2.0-flash'], [novai, 'glm-4.7-flash'], [novai, 'glm-4.6v-flash']];
      for (const [fn, model] of attempts) {
        try { html = await tryHtml(fn, model); if (html) break; } catch (e) { lastErr = e; }
      }
      if (!html) return send(res, 502, { error: 'build_failed', detail: String(lastErr && lastErr.message || '').slice(0, 200) });
      const titleMatch = html.match(/<title>([^<]+)<\/title>/i);
      return send(res, 200, { html, name: titleMatch ? titleMatch[1].trim() : prompt.slice(0, 40) });
    }
    if (url.pathname === '/api/ask' && req.method === 'POST') {
      const b = await readBody(req);
      const question = String(b.question || '').trim().slice(0, 2000);
      if (!question) return send(res, 400, { error: 'missing_question' });
      const context = String(b.context || '').slice(0, 6000);
      const sys = 'אתה עוזר אישי ללימוד גמרא (ש"ס) באתר עברי. ענה בעברית ברורה וידידותית, בקצרה אבל לעומק. הסבר מילים בארמית, את מהלך הסוגיה, ומי אמר מה. אם ניתן הקשר (טקסט הדף ממאגר ספריא), בסס את התשובה עליו וציין זאת. אל תמציא ציטוטים; אם אינך בטוח, אמור זאת. אינך פוסק הלכה — לשאלות הלכה מעשיות הפנה לרב.';
      const userMsg = (context ? 'הקשר מהדף:\n' + context + '\n\n' : '') + 'שאלה: ' + question;
      const tryAsk = async (fn, model) => {
        const r = await fn('/v1/chat/completions', { method: 'POST', body: JSON.stringify({ model, messages: [{ role: 'system', content: sys }, { role: 'user', content: userMsg }], temperature: 0.5, max_tokens: 1200 }) });
        const content = r.json && r.json.choices && r.json.choices[0] && r.json.choices[0].message && r.json.choices[0].message.content;
        if (!content) throw new Error('empty ' + r.status);
        return content.trim();
      };
      let answer = null; let lastErr = null;
      const attempts = [[agnes, 'agnes-2.5-flash'], [agnes, 'agnes-2.0-flash'], [novai, 'glm-4.7-flash'], [novai, 'glm-4.6v-flash']];
      for (const [fn, model] of attempts) {
        try { answer = await tryAsk(fn, model); if (answer) break; } catch (e) { lastErr = e; }
      }
      if (!answer) return send(res, 502, { error: 'ask_failed', detail: String(lastErr && lastErr.message || '').slice(0, 200) });
      return send(res, 200, { answer });
    }
    if (url.pathname === '/api/identify' && req.method === 'POST') {
      const b = await readBody(req);
      const image = String(b.image || '');
      if (!image.startsWith('data:image/') || image.length > 8000000) return send(res, 400, { error: 'missing_image' });
      const prompt = 'זוהי תמונה של דף גמרא (תלמוד בבלי). זהה את המסכת, הדף והעמוד. קרא בעיון רב את הכותרת בראש הדף: בצד אחד מספר הדף באותיות עבריות (למשל נג = 53), באמצע שם הפרק, ובצד השני שם המסכת. אל תנחש מהטקסט בלבד — הכותרת היא הקובעת. אם הכותרת לא קריאה, סמן confidence low. החזר ONLY JSON תקין בלי markdown בצורה: {"tractate_he":"שם המסכת בעברית","tractate_en":"Sefaria English name e.g. Berakhot, Shabbat, Eruvin, Pesachim, Yoma, Sukkah, Beitzah, Rosh Hashanah, Taanit, Megillah, Moed Katan, Chagigah, Yevamot, Ketubot, Nedarim, Nazir, Sotah, Gittin, Kiddushin, Bava Kamma, Bava Metzia, Bava Batra, Sanhedrin, Makkot, Shevuot, Avodah Zarah, Horayot, Zevachim, Menachot, Chullin, Bekhorot, Arakhin, Temurah, Keritot, Meilah, Niddah","daf":2,"amud":"a או b","first_words":"המילים הראשונות של הגמרא בדף","confidence":"high/medium/low"}. אם לא ניתן לזהות, החזר {"error":"not_identified"}.';
      const tryId = async (fn, model) => {
        const r = await fn('/v1/chat/completions', { method: 'POST', body: JSON.stringify({ model, messages: [{ role: 'user', content: [{ type: 'image_url', image_url: { url: image } }, { type: 'text', text: prompt }] }], temperature: 0.1, max_tokens: 3000 }) });
        const msg = r.json && r.json.choices && r.json.choices[0] && r.json.choices[0].message;
        const content = msg && (msg.content || msg.reasoning_content);
        if (!content) throw new Error('empty ' + r.status + ' ' + JSON.stringify(r.json || {}).slice(0, 300));
        const m = content.match(/\{[\s\S]*\}/);
        if (!m) throw new Error('no_json');
        return JSON.parse(m[0]);
      };
      let result = null; let lastErr = null;
      const attempts = [[novai, 'glm-4.6v-flash'], [agnes, 'agnes-2.5-flash'], [agnes, 'agnes-2.0-flash'], [novai, 'glm-4.1v-thinking-flash']];
      for (const [fn, model] of attempts) {
        try { result = await tryId(fn, model); if (result) break; } catch (e) { lastErr = e; }
      }
      if (!result) return send(res, 502, { error: 'identify_failed', detail: String(lastErr && lastErr.message || '').slice(0, 200) });
      return send(res, 200, result);
    }
    if (url.pathname === '/api/voice' && req.method === 'POST') {
      const b = await readBody(req);
      const text = String(b.text || '').trim();
      if (!text) return send(res, 400, { error: 'missing_text' });
      const EDGE_VOICES = { male: 'he-IL-AvriNeural', 'male-deep': 'he-IL-AvriNeural', 'male-young': 'he-IL-AvriNeural', female: 'he-IL-HilaNeural', 'female-warm': 'he-IL-HilaNeural', 'female-young': 'he-IL-HilaNeural' };
      try {
        const { MsEdgeTTS, OUTPUT_FORMAT } = require('msedge-tts');
        const tts = new MsEdgeTTS();
        await tts.setMetadata(EDGE_VOICES[b.voice] || 'he-IL-AvriNeural', OUTPUT_FORMAT.AUDIO_24KHZ_96KBITRATE_MONO_MP3);
        const rate = Math.round(((Number(b.speed) || 1) - 1) * 100);
        const { audioStream } = tts.toStream(text.slice(0, 3000), { rate: (rate >= 0 ? '+' : '') + rate + '%' });
        const chunks = [];
        await new Promise((resolve, reject) => { audioStream.on('data', c => chunks.push(c)); audioStream.on('end', resolve); audioStream.on('error', reject); });
        const buf = Buffer.concat(chunks);
        if (buf.length > 1000) return send(res, 200, { url: 'data:audio/mpeg;base64,' + buf.toString('base64') });
      } catch (e) { console.error('edge tts', e.message); global.__edgeErr = e.message; }
      if (!NOVAI_KEY) return send(res, 503, { error: 'not_configured' });
      const voice = VOICES[b.voice] || b.voice || VOICES.male;
      const r = await novai('/v1/audio/speech', { method: 'POST', body: JSON.stringify({ model: 'minimax-speech-2.8-hd', input: text.slice(0, 3000), voice, response_format: 'url', speed: Number(b.speed) || 1, emotion: b.style || undefined }) });
      const audioUrl = r.json && (r.json.audio_url || r.json.url);
      if (r.status >= 200 && r.status < 300 && audioUrl) return send(res, 200, { url: audioUrl });
      return send(res, r.status >= 400 ? r.status : 502, { error: 'voice_failed', detail: ((global.__edgeErr || '') + ' | ' + (r.text || '')).slice(0, 400) });
    }
    if (!KEY) return send(res, 503, { error: 'not_configured' });

    if (url.pathname === '/api/image' && req.method === 'POST') {
      const b = await readBody(req);
      if (!b.prompt) return send(res, 400, { error: 'missing_prompt' });
      const r = await agnes('/v1/images/generations', {
        method: 'POST',
        body: JSON.stringify({
          model: b.model || 'agnes-image-2.1-flash',
          prompt: b.prompt,
          size: b.size || '1024x1024',
          n: 1
        })
      });
      const item = r.json && r.json.data && r.json.data[0];
      if (r.status >= 200 && r.status < 300 && item && (item.url || item.b64_json)) {
        return send(res, 200, { url: item.url || ('data:image/png;base64,' + item.b64_json) });
      }
      return send(res, r.status >= 400 ? r.status : 502, { error: 'image_failed', detail: (r.text || '').slice(0, 300) });
    }

    if (url.pathname === '/api/video' && req.method === 'POST') {
      const b = await readBody(req);
      if (!b.prompt) return send(res, 400, { error: 'missing_prompt' });
      let novaiDetail = '';
      for (let attempt = 0; attempt < 3; attempt++) {
        if (PIAPI_KEY && attempt === 0) {
          for (const tt of ['fast-txt2video', 'txt2video']) {
            try {
              const pr = await fetch('https://api.piapi.ai/api/v1/task', {
                method: 'POST',
                headers: { 'X-API-Key': PIAPI_KEY, 'Content-Type': 'application/json' },
                body: JSON.stringify({ model: 'Qubico/hunyuan', task_type: tt, input: { prompt: b.prompt, aspect_ratio: b.aspectRatio || '16:9' } })
              });
              const pj = await pr.json().catch(() => ({}));
              const pid = pj.task_id || (pj.data && pj.data.task_id);
              if (pr.ok && pid) return send(res, 200, { id: 'piapi:' + String(pid) });
              novaiDetail += ' piapi-' + tt + ':' + JSON.stringify(pj).slice(0, 150);
            } catch (e) { novaiDetail += ' piapi:' + e.message; }
          }
        }
        if (EMIX_KEY && attempt === 0) {
          try {
            const er = await fetch('https://emix.ai/api/v1/client/tasks', {
              method: 'POST',
              headers: { Authorization: 'Bearer ' + EMIX_KEY, 'Content-Type': 'application/json' },
              body: JSON.stringify({ model: 'bytedance/v1-lite-text-to-video', input: { prompt: b.prompt, duration: 5, resolution: '480p', aspect_ratio: b.aspectRatio || '16:9' } })
            });
            const ej = await er.json().catch(() => ({}));
            const eid = ej.task_id || ej.id || (ej.data && (ej.data.task_id || ej.data.id));
            if (er.ok && eid) return send(res, 200, { id: 'emix:' + String(eid) });
            novaiDetail += ' emix:' + JSON.stringify(ej).slice(0, 150);
          } catch (e) { novaiDetail += ' emix:' + e.message; }
        }
        if (KIE_KEY && attempt === 0) {
          try {
            const kr = await fetch('https://api.kie.ai/api/v1/jobs/createTask', {
              method: 'POST',
              headers: { Authorization: 'Bearer ' + KIE_KEY, 'Content-Type': 'application/json' },
              body: JSON.stringify({ model: 'grok-imagine/text-to-video', input: { prompt: b.prompt, duration: Math.min(15, Math.max(6, b.duration || 6)), resolution: '480p', aspect_ratio: b.aspectRatio || '16:9', mode: 'normal' } })
            });
            const kj = await kr.json().catch(() => ({}));
            const kid = kj.data && (kj.data.taskId || kj.data.task_id);
            if (kr.ok && kid) return send(res, 200, { id: 'kie:' + String(kid) });
            novaiDetail += ' kie:' + JSON.stringify(kj).slice(0, 200);
          } catch (e) { novaiDetail += ' kie:' + e.message; }
        }
        if (VMODEL_KEY && attempt === 0) {
          try {
            const vr = await fetch('https://api.vmodel.ai/api/tasks/v1/create', {
              method: 'POST',
              headers: { Authorization: 'Bearer ' + VMODEL_KEY, 'Content-Type': 'application/json' },
              body: JSON.stringify({ version: 'bytedance/seedance-1-lite:7f7992a2f460e9985c09d536b88a2a437a6d28abcd5824c1e3443df139bf31d5', input: { prompt: b.prompt, duration: Math.min(10, Math.max(5, b.duration || 5)), resolution: '480p', aspect_ratio: b.aspectRatio || '16:9' } })
            });
            const vj = await vr.json().catch(() => ({}));
            const vid = vj.task_id || vj.id || (vj.data && (vj.data.task_id || vj.data.id));
            if (vr.ok && vid) return send(res, 200, { id: 'vmodel:' + String(vid) });
            novaiDetail += ' vmodel:' + JSON.stringify(vj).slice(0, 200);
          } catch (e) { novaiDetail += ' vmodel:' + e.message; }
        }
        if (NOVAI_KEY) {
          const nr = await novai('/v1/video/generations', {
            method: 'POST',
            body: JSON.stringify({ model: 'cogvideox-flash', prompt: b.prompt })
          });
          const nj = nr.json || {};
          const nid = nj.id || nj.task_id || (nj.data && (nj.data.id || nj.data.task_id));
          if (nr.status >= 200 && nr.status < 300 && nid) return send(res, 200, { id: 'novai:' + String(nid) });
          novaiDetail += ' novai:' + (nr.text || '').slice(0, 200);
        }
        const payload = { model: 'agnes-video-2.5-flash', mode: 'text', prompt: b.prompt, aspect_ratio: b.aspectRatio || '16:9' };
        const r = await agnes('/v1/videos', { method: 'POST', body: JSON.stringify(payload) });
        const j = r.json || {};
        const id = j.video_id || j.id || j.task_id || (j.data && (j.data.video_id || j.data.id));
        if (r.status >= 200 && r.status < 300 && id) return send(res, 200, { id: String(id) });
        if (attempt === 2) return send(res, 502, { error: 'video_failed', detail: ('novai: ' + novaiDetail + ' | agnes: ' + (r.text || '')).slice(0, 600) });
        await new Promise((resolve) => setTimeout(resolve, 20000));
      }
      const payload = {
        model: 'agnes-video-2.5-flash',
        mode: 'text',
        prompt: b.prompt,
        aspect_ratio: b.aspectRatio || '16:9'
      };
      let r = await agnes('/v1/videos', { method: 'POST', body: JSON.stringify(payload) });
      const primary = r;
      if (r.status >= 400) {
        const frames = { 5: 121, 10: 241, 15: 361 }[Number(b.duration)] || 121;
        const dims = { '16:9': [1152, 648], '9:16': [648, 1152], '1:1': [768, 768] }[b.aspectRatio] || [1152, 648];
        r = await agnes('/v1/videos', {
          method: 'POST',
          body: JSON.stringify({
            model: 'agnes-video-v2.0',
            mode: 'ti2vid',
            prompt: b.prompt,
            width: dims[0],
            height: dims[1],
            num_frames: frames,
            frame_rate: 24
          })
        });
      }
      const j = r.json || {};
      const id = j.video_id || j.id || j.task_id || (j.data && (j.data.video_id || j.data.id));
      if (r.status >= 200 && r.status < 300 && id) return send(res, 200, { id: String(id) });
      return send(res, r.status >= 400 ? r.status : 502, { error: 'video_failed', detail: ('primary: ' + (primary.text || '') + ' | fallback: ' + (r.text || '')).slice(0, 600) });
    }

    const m = url.pathname.match(/^\/api\/video\/(.+)$/);
    if (m && req.method === 'GET') {
      const id = decodeURIComponent(m[1]);
      if (id.startsWith('piapi:')) {
        const tid = id.slice(6);
        const r = await fetch('https://api.piapi.ai/api/v1/task/' + encodeURIComponent(tid), { headers: { 'X-API-Key': PIAPI_KEY } });
        const j = await r.json().catch(() => ({}));
        const d = j.data || j;
        const out = d.output || {};
        const url = out.video_url || out.url || (Array.isArray(out.works) && out.works[0] && (out.works[0].video && out.works[0].video.resource || out.works[0].resource)) || d.video_url || null;
        const st = String(d.status || '').toLowerCase();
        if (url) return send(res, 200, { status: 'completed', url });
        if (st.includes('fail') || st.includes('error')) return send(res, 200, { status: 'failed' });
        return send(res, 200, { status: 'processing' });
      }
      if (id.startsWith('emix:')) {
        const tid = id.slice(5);
        const r = await fetch('https://emix.ai/api/v1/client/tasks/' + encodeURIComponent(tid), { headers: { Authorization: 'Bearer ' + EMIX_KEY } });
        const j = await r.json().catch(() => ({}));
        const d = j.data || j;
        const out = d.output || d.result || {};
        const url = out.video_url || out.url || (Array.isArray(out) && out[0]) || d.video_url || d.url || null;
        const st = String(d.status || '').toLowerCase();
        if (url) return send(res, 200, { status: 'completed', url });
        if (st.includes('fail') || st.includes('error')) return send(res, 200, { status: 'failed' });
        return send(res, 200, { status: 'processing' });
      }
      if (id.startsWith('kie:')) {
        const tid = id.slice(4);
        const r = await fetch('https://api.kie.ai/api/v1/jobs/recordInfo?taskId=' + encodeURIComponent(tid), { headers: { Authorization: 'Bearer ' + KIE_KEY } });
        const j = await r.json().catch(() => ({}));
        const d = j.data || {};
        let url = null;
        try { const rj = typeof d.resultJson === 'string' ? JSON.parse(d.resultJson) : d.resultJson; url = rj && ((rj.resultUrls && rj.resultUrls[0]) || rj.url || (rj.urls && rj.urls[0])); } catch (e) {}
        if (url) return send(res, 200, { status: 'completed', url });
        if (d.state === 'fail' || d.state === 'failed') return send(res, 200, { status: 'failed' });
        return send(res, 200, { status: 'processing' });
      }
      if (id.startsWith('vmodel:')) {
        const tid = id.slice(7);
        const r = await fetch('https://api.vmodel.ai/api/tasks/v1/get/' + encodeURIComponent(tid), { headers: { Authorization: 'Bearer ' + VMODEL_KEY } });
        const j = await r.json().catch(() => ({}));
        const d = j.data || j;
        const out = d.output || d.result || d.outputs;
        const url = Array.isArray(out) ? (typeof out[0] === 'string' ? out[0] : out[0] && out[0].url) : (out && out.url) || d.url;
        const st = String(d.status || '').toLowerCase();
        if (url) return send(res, 200, { status: 'completed', url });
        if (st.includes('fail') || st.includes('error')) return send(res, 200, { status: 'failed' });
        return send(res, 200, { status: 'processing' });
      }
      if (id.startsWith('novai:') && NOVAI_KEY) {
        const nid = id.slice(6);
        let nr = await novai('/v1/video/tasks/' + encodeURIComponent(nid));
        if (nr.status >= 400) nr = await novai('/v1/video/generations/' + encodeURIComponent(nid));
        const nj = nr.json || {};
        const nd = nj.data || nj;
        const nurl = nd.url || nd.video_url || nd.output_url || (Array.isArray(nd.video_result) && nd.video_result[0] && nd.video_result[0].url) || (Array.isArray(nd.output) && nd.output[0]) || (nd.result && nd.result.url) || null;
        const nstatus = String(nd.task_status || nd.status || nd.state || (nurl ? 'completed' : 'processing')).toLowerCase();
        return send(res, 200, { status: nstatus, url: nurl });
      }
      let r = await agnes('/agnesapi?video_id=' + encodeURIComponent(id) + '&model_name=agnes-video-2.5-flash');
      if (r.status >= 400) r = await agnes('/v1/videos/' + encodeURIComponent(id));
      const j = r.json || {};
      const d = j.data || j;
      const videoUrl = d.url || d.video_url || d.output_url || (Array.isArray(d.output) && d.output[0]) || null;
      const status = String(d.status || d.state || (videoUrl ? 'completed' : 'processing')).toLowerCase();
      return send(res, 200, { status, url: videoUrl });
    }

    return send(res, 404, { error: 'not_found' });
  } catch (e) {
    return send(res, 500, { error: 'server_error', detail: String(e && e.message || e).slice(0, 200) });
  }
});

server.listen(PORT, () => console.log('maof-api listening on ' + PORT));
// --- appended modules loaded via require hook below ---
