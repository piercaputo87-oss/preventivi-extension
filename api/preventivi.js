// Archivio preventivi: POST salva (dai collaboratori), GET/DELETE solo con password del titolare.
import { put, list, get, del } from '@vercel/blob';
import { timingSafeEqual } from 'node:crypto';

const PREFIX = 'preventivi/';
const okId = (s) => typeof s === 'string' && /^[a-z0-9]{6,40}$/.test(s);

function authorized(req) {
  const want = process.env.ARCHIVIO_PASSWORD || '';
  const got = String(req.headers['x-password'] || '');
  if (!want || got.length !== want.length) return false;
  return timingSafeEqual(Buffer.from(got), Buffer.from(want));
}

async function readBody(req) {
  if (req.body && typeof req.body === 'object') return req.body;
  let raw = '';
  for await (const chunk of req) { raw += chunk; if (raw.length > 60000) throw new Error('too_large'); }
  return JSON.parse(raw || '{}');
}

export default async function handler(req, res) {
  res.setHeader('Cache-Control', 'no-store');
  try {
    if (req.method === 'POST') {
      const body = await readBody(req);
      const rec = body && body.rec;
      if (!rec || !okId(rec.id) || JSON.stringify(rec).length > 50000) return res.status(400).json({ error: 'dati non validi' });
      rec.savedAt = new Date().toISOString();
      await put(PREFIX + rec.id + '.json', JSON.stringify(rec), {
        access: 'private', contentType: 'application/json', addRandomSuffix: false, allowOverwrite: true,
      });
      return res.status(200).json({ ok: true });
    }
    if (!authorized(req)) return res.status(401).json({ error: 'password errata' });
    if (req.method === 'GET') {
      const out = []; let cursor;
      do {
        const page = await list({ prefix: PREFIX, cursor, limit: 1000 });
        cursor = page.hasMore ? page.cursor : undefined;
        const recs = await Promise.all(page.blobs.map(async (b) => {
          try { const r = await get(b.pathname, { access: 'private', useCache: false }); return r ? JSON.parse(await new Response(r.stream).text()) : null; }
          catch { return null; }
        }));
        out.push(...recs.filter(Boolean));
      } while (cursor);
      out.sort((a, b) => (b.ts || 0) - (a.ts || 0));
      return res.status(200).json({ items: out });
    }
    if (req.method === 'DELETE') {
      const id = String(req.query.id || '');
      if (!okId(id)) return res.status(400).json({ error: 'id non valido' });
      await del(PREFIX + id + '.json');
      return res.status(200).json({ ok: true });
    }
    return res.status(405).json({ error: 'metodo non permesso' });
  } catch (e) {
    return res.status(500).json({ error: 'errore archivio' });
  }
}
