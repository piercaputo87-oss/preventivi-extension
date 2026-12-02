// Archivio preventivi.
// POST salva e GET elenca (aperti a tutti); PATCH (scadenza/sconto) e DELETE solo con la password del titolare.
import { put, list, get, del } from '@vercel/blob';
import { timingSafeEqual } from 'node:crypto';

const PREFIX = 'preventivi/';
const VAT = 22;
const okId = (s) => typeof s === 'string' && /^[a-z0-9]{6,40}$/.test(s);
const okDate = (s) => typeof s === 'string' && /^\d{2}\/\d{2}\/\d{4}$/.test(s);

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

async function readRec(id) {
  const r = await get(PREFIX + id + '.json', { access: 'private', useCache: false });
  return r ? JSON.parse(await new Response(r.stream).text()) : null;
}
const save = (rec) => put(PREFIX + rec.id + '.json', JSON.stringify(rec), {
  access: 'private', contentType: 'application/json', addRandomSuffix: false, allowOverwrite: true,
});

// stesse regole dell'app: sconto sull'imponibile, poi IVA 22%, spedizione, acconto 50%
function recompute(rec) {
  const lordo = Number.isFinite(rec.lordo) ? rec.lordo : rec.imponibile;
  const s = rec.sconto || null;
  let c = 0;
  if (s && s.v > 0) c = s.t === '%' ? Math.round(lordo * s.v / 100) : Math.round(s.v * 100);
  c = Math.min(Math.max(c, 0), lordo);
  const net = lordo - c, iva = Math.round(net * VAT / 100), tot = net + iva + (rec.sped || 0), acc = Math.round(tot / 2);
  Object.assign(rec, { lordo, imponibile: net, iva, totale: tot, acconto: acc, saldo: tot - acc });
  if (s) s.c = c;
  return rec;
}

export default async function handler(req, res) {
  res.setHeader('Cache-Control', 'no-store');
  try {
    if (req.method === 'POST') {
      const body = await readBody(req);
      const rec = body && body.rec;
      if (!rec || !okId(rec.id) || JSON.stringify(rec).length > 50000) return res.status(400).json({ error: 'dati non validi' });
      rec.savedAt = new Date().toISOString();
      await save(rec);
      return res.status(200).json({ ok: true });
    }
    if (req.method === 'GET' && req.query && req.query.check) {
      return authorized(req) ? res.status(200).json({ ok: true }) : res.status(401).json({ error: 'password errata' });
    }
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
    if (!authorized(req)) return res.status(401).json({ error: 'password errata' });
    if (req.method === 'PATCH') {
      const body = await readBody(req);
      if (!okId(body.id)) return res.status(400).json({ error: 'id non valido' });
      const rec = await readRec(body.id);
      if (!rec) return res.status(404).json({ error: 'preventivo non trovato' });
      if (body.scad !== undefined) { if (!okDate(body.scad)) return res.status(400).json({ error: 'data non valida' }); rec.scad = body.scad; }
      if (body.sconto !== undefined) {
        const s = body.sconto, v = Number(s && s.v);
        rec.sconto = s && v > 0 && (s.t === '%' || s.t === 'eur') && v <= (s.t === '%' ? 100 : 100000) ? { t: s.t, v } : null;
      }
      recompute(rec);
      rec.modificato = new Date().toISOString();
      await save(rec);
      return res.status(200).json({ ok: true, rec });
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
