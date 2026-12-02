import {authorizedWrite} from '../lib/authorized-write.mjs';
// Café-owner dashboard data. Owners only ever see their own cafés.
import { readJson, sendJson, notFound, HttpError } from '../lib/http.mjs';
import { requireRole, SESSION_COOKIE, newId } from '../lib/auth.mjs';
import { json, now } from '../lib/db.mjs';
import { parseHours } from '../../js/live/levels.js';
import { APPLICATION_PHOTO_LIMIT } from '../../shared/partnership.mjs';
import { decodePhoto } from '../services/uploads.mjs';
import { deviceStatus } from '../services/sensor-state.mjs';

export function ownerCafeView({ db, config, cafes }, row) {
  const app = db.prepare('SELECT * FROM applications WHERE cafe_id = ? ORDER BY created_at LIMIT 1').get(row.id);
  const photos = app ? db.prepare('SELECT id, mime, size, position FROM application_photos WHERE application_id = ? ORDER BY position').all(app.id) : [];
  const devices = db.prepare('SELECT id, cafe_id, label, kind, is_test, enabled, connection_status, last_seen_at, last_status, revoked_at FROM devices WHERE cafe_id = ? AND revoked_at IS NULL').all(row.id)
    .map(d => {
      const status = deviceStatus(db, config, d);
      return { ...d, is_test: !!d.is_test, enabled: !!d.enabled, status, last_status: json(d.last_status), online: status === 'online' };
    });
  const history = db.prepare('SELECT from_status, to_status, note, at FROM status_history WHERE cafe_id = ? ORDER BY id').all(row.id);
  const visualization = json(row.visualization, { status: 'not_started' });
  return {
    id: row.id, name: row.name, status: row.status, data_mode: row.data_mode, category: row.category, district: row.district, address: row.address,
    hours: row.hours, phone: row.phone, contact_name: row.contact_name, email: row.email, description: row.description, tags: json(row.tags, []), total_seats: row.total_seats,
    created_at: row.created_at, updated_at: row.updated_at,
    application: app ? { id: app.id, created_at: app.created_at, form: json(app.form, {}), photos: photos.map(p => ({ ...p, url: `/api/v1/files/photos/${p.id}` })) } : null,
    visualization: { status: visualization.status, layout: visualization.status === 'ready' ? visualization.layout : null, updated_at: visualization.updated_at || null },
    devices,
    history,
    // Only real measurements are shown to owners as their café's live state.
    live: row.data_mode === 'demo' ? { mode: 'demo' } : cafes.liveSummary(row)
  };
}

export function register(router, deps) {
  const { db, config, uploads, limit, cafes, hub } = deps;
  const ownerOnly = requireRole('owner', 'admin');

  router.get('/api/v1/owner/cafes', ctx => {
    ownerOnly(ctx);
    const rows = db.prepare('SELECT * FROM cafes WHERE owner_id = ? ORDER BY created_at').all(ctx.user.id);
    sendJson(ctx.res, 200, { cafes: rows.map(row => ownerCafeView(deps, row)) });
  });

  // Owners may keep their contact details, hours and description up to date.
  router.patch('/api/v1/owner/cafes/:id', async ctx => {
    ownerOnly(ctx);
    const row = db.prepare('SELECT * FROM cafes WHERE id = ? AND owner_id = ?').get(ctx.params.id, ctx.user.id);
    if (!row) throw notFound('Кафе олдсонгүй');
    const body = await readJson(ctx);
    const next = {};
    for (const [key, max] of [['hours', 20], ['phone', 30], ['contact_name', 80], ['description', 1000], ['address', 200], ['district', 40]]) {
      if (body[key] == null) continue;
      if (typeof body[key] !== 'string' || body[key].length > max) throw new HttpError(422, 'validation_failed', 'Маягтаа шалгана уу', { [key]: `${max} тэмдэгтээс ихгүй` });
      next[key] = body[key].trim();
    }
    if (next.hours && !parseHours(next.hours)) throw new HttpError(422, 'validation_failed', 'Маягтаа шалгана уу', { hours: 'Цагийг 08:00–22:00 хэлбэрээр оруулна уу' });
    if (Object.keys(next).length) authorizedWrite(db,ctx.user,row.id,'owner',()=>db.prepare(`UPDATE cafes SET ${Object.keys(next).map(k => `${k} = ?`).join(', ')}, updated_at = ? WHERE id = ?`).run(...Object.values(next), now(), row.id));
    const updated = cafes.get(row.id);
    if (updated.status === 'active' && Object.keys(next).length) hub.broadcast('cafe', cafes.publicCafe(updated));
    sendJson(ctx.res, 200, { cafe: ownerCafeView(deps, updated) });
  });

  router.post('/api/v1/owner/cafes/:id/application-photos', async ctx => {
    ownerOnly(ctx);
    const cafeId = ctx.params.id;
    const app = db.prepare(`SELECT a.id FROM applications a JOIN cafes c ON c.id=a.cafe_id
      WHERE c.id=? AND c.owner_id=? ORDER BY a.created_at,a.id LIMIT 1`).get(cafeId, ctx.user.id);
    if (!app) throw notFound('Application not found');
    limit(`application-photo:${ctx.user.id}`, 15, 60000);
    const count = db.prepare('SELECT COUNT(*) AS total, COALESCE(MAX(position),-1) AS last FROM application_photos WHERE application_id=?');
    const checkCapacity = ({ total }) => {
      if (total >= APPLICATION_PHOTO_LIMIT) throw new HttpError(409, 'photo_limit', 'An application can have at most four photos');
    };
    checkCapacity(count.get(app.id));
    const body = await readJson(ctx, 4 * Math.ceil(config.maxPhotoBytes / 3) + 2048, { respondOnLimit: true });
    if (Object.keys(body).some(key => key !== 'image')) throw new HttpError(422, 'validation_failed', 'Invalid image fields');
    const photo = decodePhoto(body.image, config.maxPhotoBytes);
    const id = newId('pho'), file = await uploads.save(app.id, id, photo);
    let position;
    try {
      authorizedWrite(db, ctx.user, cafeId, 'owner', () => {
        const state = count.get(app.id);
        checkCapacity(state);
        position = state.last + 1;
        db.prepare('INSERT INTO application_photos(id,application_id,file,mime,size,position,created_at) VALUES(?,?,?,?,?,?,?)')
          .run(id, app.id, file, photo.mime, photo.buffer.length, position, now());
      });
    } catch (error) {
      await uploads.remove(file);
      throw error;
    }
    sendJson(ctx.res, 201, { id, mime: photo.mime, size: photo.buffer.length, position, url: `/api/v1/files/photos/${id}` });
  });

  // Application photographs: visible to the café's owner and to admins only.
  router.get('/api/v1/files/photos/:id', async ctx => {
    const lookup = db.prepare('SELECT p.*, c.owner_id FROM application_photos p JOIN applications a ON a.id = p.application_id JOIN cafes c ON c.id = a.cafe_id WHERE p.id = ?');
    const authorizedPhoto = () => {
      requireRole('owner', 'admin', 'user')(ctx);
      const row = lookup.get(ctx.params.id);
      if (!row || (ctx.user.role !== 'admin' && row.owner_id !== ctx.user.id)) throw notFound('Зураг олдсонгүй');
      return row;
    };
    const photo = authorizedPhoto();
    const data = await deps.uploads.read(photo.file);
    ctx.user = deps.sessions.user(ctx.cookies[SESSION_COOKIE]);
    if (authorizedPhoto().file !== photo.file) throw notFound('Зураг олдсонгүй');
    ctx.res.writeHead(200, { 'Content-Type': photo.mime, 'Content-Length': data.length, 'Cache-Control': 'private, no-store', 'Vary': 'Cookie', 'X-Content-Type-Options': 'nosniff' });
    ctx.res.end(data);
  });
}
