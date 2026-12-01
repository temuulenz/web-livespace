import {authorizedWrite} from '../lib/authorized-write.mjs';
// Partnership applications ("Хамтран ажиллах") and café-owner account creation.
//
// 1. A guest submits the application with optional photos (no account needed).
// 2. The response carries a one-time claim token.
// 3. The browser immediately offers owner registration with that token; the new
//    owner account is linked to the café. A signed-in user can claim instead.
import { readJson, sendJson, HttpError } from '../lib/http.mjs';
import { newId, newToken, sha256, validateCredentials, publicUser, requireUser } from '../lib/auth.mjs';
import { now, transaction } from '../lib/db.mjs';
import { createUser } from './auth.mjs';
import { decodePhoto } from '../services/uploads.mjs';
import { validateApplication } from '../../shared/partnership.mjs';

const fail = (...args) => { throw new HttpError(...args); };

export function register(router, { db, config, limit, uploads, sessions }) {
  router.post('/api/v1/applications', async ctx => {
    limit(`apply:${ctx.ip}`, 5, 3600 * 1000);
    const input = await readJson(ctx, 4 * Math.ceil(config.maxPhotoBytes * 1.37) + 64 * 1024);
    const { form, photos, location } = validateApplication(input, fail);
    const decoded = photos.map(p => decodePhoto(p, config.maxPhotoBytes));

    const applicationId = newId('app'), cafeId = newId('cafe'), token = newToken('lsc_'), t = now();
    const files = [];
    try {
      for (const [i, photo] of decoded.entries()) files.push({ id: newId('pho'), file: await uploads.save(applicationId, `photo-${i + 1}`, photo), mime: photo.mime, size: photo.buffer.length, position: i });
      const persist=fn=>ctx.user?authorizedWrite(db,ctx.user,null,'user',fn):transaction(db,fn);
      persist(() => {
        db.prepare(`INSERT INTO cafes (id, name, status, data_mode, category, district, address, lat, lng, map_x, map_y, hours, phone, contact_name, email, description, tags, total_seats, created_at, updated_at)
          VALUES (?, ?, 'submitted', 'live', ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`)
          .run(cafeId, form.cafe_name, form.category, form.district, form.address, form.lat, form.lng, location.map_x ?? null, location.map_y ?? null, form.hours, form.phone, form.contact_name, form.email, form.description, JSON.stringify(form.purposes), form.seats, t, t);
        db.prepare('INSERT INTO applications (id, cafe_id, claim_token_hash, owner_id, form, created_at) VALUES (?, ?, ?, ?, ?, ?)').run(applicationId, cafeId, sha256(token), null, JSON.stringify(form), t);
        const addPhoto = db.prepare('INSERT INTO application_photos (id, application_id, file, mime, size, position, created_at) VALUES (?, ?, ?, ?, ?, ?, ?)');
        for (const f of files) addPhoto.run(f.id, applicationId, f.file, f.mime, f.size, f.position, t);
        if(ctx.user)claim(ctx.user,applicationId);
        db.prepare("INSERT INTO status_history (cafe_id, from_status, to_status, note, actor_id, at) VALUES (?, NULL, 'submitted', 'Хүсэлт илгээгдсэн', NULL, ?)").run(cafeId, t);
      });
    } catch (error) {
      await uploads.removeFolder(applicationId);
      throw error;
    }
    // A signed-in user is linked straight away; otherwise the claim token is used.

    sendJson(ctx.res, 201, { application_id: applicationId, cafe_id: cafeId, claim_token: ctx.user ? null : token, status: 'submitted' });
  });

  function claim(user, applicationId) {
    const app = db.prepare('SELECT * FROM applications WHERE id = ?').get(applicationId);
    if(!app)throw new HttpError(400,'invalid_claim','Invalid claim');
    authorizedWrite(db,user,null,'user', () => {
      const changed=db.prepare('UPDATE applications SET owner_id = ?, claim_token_hash = NULL WHERE id = ? AND owner_id IS NULL AND claim_token_hash IS ? AND EXISTS(SELECT 1 FROM cafes WHERE id=? AND owner_id IS NULL)').run(user.id,app.id,app.claim_token_hash,app.cafe_id);
      if(changed.changes!==1)throw new HttpError(409,'claim_conflict','Application already claimed');
      db.prepare('UPDATE cafes SET owner_id = ?, updated_at = ? WHERE id = ?').run(user.id, now(), app.cafe_id);
      db.prepare("UPDATE users SET role = 'owner' WHERE id = ? AND role='user'").run(user.id);
    });
  }

  const findByToken = token => typeof token === 'string' && token.startsWith('lsc_') ? db.prepare('SELECT * FROM applications WHERE claim_token_hash = ?').get(sha256(token)) : null;

  // Step 4–5 of the owner flow: create the owner account for a just-submitted application.
  router.post('/api/v1/auth/register-owner', async ctx => {
    if (!config.ownerSelfRegistrationEnabled) fail(403, 'registration_disabled', 'Contact LiveSpace to create an owner account');
    limit(`register:${ctx.ip}`, 10, 3600 * 1000);
    const body = await readJson(ctx);
    const app = findByToken(body.claim_token);
    if (!app) throw new HttpError(400, 'invalid_claim', 'Хүсэлтийн холбоос хүчингүй эсвэл аль хэдийн ашиглагдсан байна');
    const input = validateCredentials(body);
    const user = await createUser(db, input, 'owner', created => claim(created, app.id));
    sendJson(ctx.res, 201, { user: publicUser(user), cafe_id: app.cafe_id }, { 'Set-Cookie': sessions.start(user.id) });
  });

  // An existing account (e.g. a regular user) claims the application instead.
  router.post('/api/v1/applications/claim', async ctx => {
    requireUser(ctx);
    const app = findByToken((await readJson(ctx)).claim_token);
    if (!app) throw new HttpError(400, 'invalid_claim', 'Хүсэлтийн холбоос хүчингүй эсвэл аль хэдийн ашиглагдсан байна');
    claim(ctx.user, app.id);
    const user = db.prepare('SELECT * FROM users WHERE id = ?').get(ctx.user.id);
    sendJson(ctx.res, 200, { user: publicUser(user), cafe_id: app.cafe_id });
  });
}
