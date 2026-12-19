const http = require('http');

const PORT = process.env.PORT || 3000;
const KEY = process.env.AGNES_API_KEY || '';
const NOVAI_KEY = process.env.NOVAI_API_KEY || '';
const BASE = 'https://apihub.agnes-ai.com';

function send(res, code, obj) {
  const body = JSON.stringify(obj);
  res.writeHead(code, {
    'Content-Type': 'application/json; charset=utf-8',
    'Access-Control-Allow-Origin': '*',
    'Access-Control-Allow-Methods': 'GET,POST,OPTIONS',
    'Access-Control-Allow-Headers': 'Content-Type'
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
      return send(res, 200, { ok: true, keyConfigured: !!KEY, time: new Date().toISOString() });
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
      if (NOVAI_KEY) {
        const nr = await novai('/v1/video/generations', {
          method: 'POST',
          body: JSON.stringify({ model: 'cogvideox-flash', prompt: b.prompt })
        });
        const nj = nr.json || {};
        const nid = nj.id || nj.task_id || (nj.data && (nj.data.id || nj.data.task_id));
        if (nr.status >= 200 && nr.status < 300 && nid) return send(res, 200, { id: 'novai:' + String(nid) });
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
