// Admin registers a café first (POST /api/v1/admin/cafes) and hands it to its owner now or later.
// Real Node server with a throw-away database.
import assert from 'node:assert/strict';
import test from 'node:test';
import { ADMIN, startServer } from './support/server.mjs';

test('admin registers a café with only a name or with details, assigns the owner now or later; errors are clear', async () => {
  const server = await startServer();
  try {
    const db = server.app.deps.db, admin = server.client(), guest = server.client(), user = server.client();
    assert.equal((await guest.post('/api/v1/admin/cafes', { name: 'X' })).status, 401);
    assert.equal((await user.post('/api/v1/auth/register', { email: 'user@cafe.test', password: 'user-password-1', name: 'User' })).status, 201);
    assert.equal((await user.post('/api/v1/admin/cafes', { name: 'X' })).status, 403);
    // An owner account to hand cafés to (the role is set directly in the disposable database).
    const owner = server.client();
    assert.equal((await owner.post('/api/v1/auth/register', { email: 'owner@cafe.test', password: 'owner-password-1', name: 'Owner' })).status, 201);
    db.prepare("UPDATE users SET role = 'owner' WHERE email = 'owner@cafe.test'").run();
    await admin.post('/api/v1/auth/login', ADMIN);

    // Only a name: the café exists at once, without an owner, at the «contacting» step.
    let res = await admin.post('/api/v1/admin/cafes', { name: '  Шинэ кафе  ' });
    assert.equal(res.status, 201, JSON.stringify(res.data));
    assert.deepEqual([res.data.cafe.name, res.data.cafe.status, res.data.owner, res.data.owner_error], ['Шинэ кафе', 'contacting', null, null]);
    const first = res.data.cafe.id;
    let row = db.prepare('SELECT * FROM cafes WHERE id = ?').get(first);
    assert.deepEqual([row.owner_id, row.data_mode, row.category, row.map_x], [null, 'live', 'Кафе', null]);
    assert.equal(db.prepare('SELECT note, to_status FROM status_history WHERE cafe_id = ?').get(first).to_status, 'contacting');
    assert.ok((await admin.get('/api/v1/admin/cafes')).data.cafes.some(c => c.id === first));
    assert.equal((await guest.get('/api/v1/cafes')).data.cafes.some(c => c.id === first), false, 'not public until it is active');
    // Later: hand it to the owner with the existing owner route; the owner sees it.
    res = await admin.put(`/api/v1/admin/cafes/${first}/owner`, { email: 'owner@cafe.test' });
    assert.equal(res.status, 200); assert.equal(res.data.owner.email, 'owner@cafe.test');
    await owner.post('/api/v1/auth/login', { email: 'owner@cafe.test', password: 'owner-password-1' });
    assert.ok((await owner.get('/api/v1/owner/cafes')).data.cafes.some(c => c.id === first));

    // With details and the owner at once.
    res = await admin.post('/api/v1/admin/cafes', { name: 'Номт 2', category: 'Коворкинг', district: 'Сүхбаатар', address: 'Энхтайваны өргөн чөлөө 1', hours: '08:00–22:00', phone: '99112233', total_seats: 40, data_mode: 'demo', status: 'under_review', lat: 47.918, lng: 106.917, owner_email: 'OWNER@cafe.test' });
    assert.equal(res.status, 201, JSON.stringify(res.data));
    assert.equal(res.data.owner.email, 'owner@cafe.test');
    row = db.prepare('SELECT * FROM cafes WHERE id = ?').get(res.data.cafe.id);
    assert.deepEqual([row.category, row.hours, row.total_seats, row.data_mode, row.status, row.owner_id != null], ['Коворкинг', '08:00–22:00', 40, 'demo', 'under_review', true]);
    assert.ok(Number.isFinite(row.map_x) && Number.isFinite(row.map_y), 'the map pin follows the coordinates');

    // A wrong owner never undoes the café; the reason is returned.
    res = await admin.post('/api/v1/admin/cafes', { name: 'Эзэмшигчгүй', owner_email: 'user@cafe.test' });
    assert.equal(res.status, 201); assert.equal(res.data.owner, null); assert.match(res.data.owner_error, /эзэмшигч/i);
    assert.equal(db.prepare('SELECT owner_id FROM cafes WHERE id = ?').get(res.data.cafe.id).owner_id, null);

    // Bad input.
    assert.equal((await admin.post('/api/v1/admin/cafes', {})).status, 422);
    assert.equal((await admin.post('/api/v1/admin/cafes', { name: '   ' })).status, 422);
    assert.equal((await admin.post('/api/v1/admin/cafes', { name: 'X', hours: 'all day' })).status, 422);
    assert.equal((await admin.post('/api/v1/admin/cafes', { name: 'X', total_seats: 0 })).status, 422);
    assert.equal((await admin.post('/api/v1/admin/cafes', { name: 'X', status: 'active' })).status, 400, 'active needs location and sensors first');
    assert.equal((await admin.post('/api/v1/admin/cafes', { name: 'x'.repeat(81) })).status, 422);
  } finally { await server.stop(); }
});

test('administrators maintain the menu of any café (items and photos); another owner cannot; promotions stay with the owner', async () => {
  const server = await startServer();
  try {
    const db = server.app.deps.db, admin = server.client(), owner = server.client(), other = server.client();
    for (const [client, email] of [[owner, 'owner@menu.test'], [other, 'other@menu.test']]) {
      assert.equal((await client.post('/api/v1/auth/register', { email, password: 'owner-password-1', name: email })).status, 201);
      db.prepare("UPDATE users SET role = 'owner' WHERE email = ?").run(email);
      await client.post('/api/v1/auth/login', { email, password: 'owner-password-1' });
    }
    await admin.post('/api/v1/auth/login', ADMIN);
    const cafe = (await admin.post('/api/v1/admin/cafes', { name: 'Цэстэй кафе', owner_email: 'owner@menu.test' })).data.cafe.id;
    const base = `/api/v1/owner/cafes/${cafe}/menu`;
    // The administrator adds a category and a product to the owner's café, and edits it.
    const category = await admin.post(base + '/categories', { name: 'Кофе', published: true });
    assert.equal(category.status, 201, JSON.stringify(category.data));
    const product = await admin.post(base + '/products', { category_id: category.data.item.id, name: 'Латте', base_price: 9000, published: true });
    assert.equal(product.status, 201, JSON.stringify(product.data));
    const edited = await admin.patch(`${base}/products/${product.data.item.id}`, { name: 'Латте (том)', version: product.data.item.version });
    assert.equal(edited.status, 200); assert.equal(edited.data.item.name, 'Латте (том)');
    // A photo for the product (the smallest valid JPEG fixture).
    const { tinyJpeg } = await import('./support/server.mjs');
    const photo = await admin.put(`${base}/products/${product.data.item.id}/image`, { image: tinyJpeg(), version: edited.data.item.version });
    assert.equal(photo.status, 200, JSON.stringify(photo.data)); assert.ok(photo.data.item.image_ref);
    // The owner sees the same items; another owner cannot read or change them.
    assert.deepEqual((await owner.get(base + '/products')).data.items.map(i => i.name), ['Латте (том)']);
    assert.equal((await other.get(base + '/products')).status, 404);
    assert.equal((await other.post(base + '/categories', { name: 'X' })).status, 404);
    const imagePath = `${base}/products/${product.data.item.id}/image`;
    const etag = (await owner.get(imagePath)).headers.get('etag');
    assert.equal((await other.get(imagePath, { 'If-None-Match': etag })).status, 404);
    const uploads = server.app.deps.uploads, read = uploads.read;
    const originalOwner = db.prepare('SELECT owner_id FROM cafes WHERE id=?').get(cafe).owner_id;
    uploads.read = async file => {
      const data = await read(file);
      db.prepare("UPDATE cafes SET owner_id=(SELECT id FROM users WHERE email='other@menu.test') WHERE id=?").run(cafe);
      return data;
    };
    try { assert.equal((await owner.get(imagePath, { 'If-None-Match': etag })).status, 404); }
    finally {
      uploads.read = read;
      db.prepare('UPDATE cafes SET owner_id=? WHERE id=?').run(originalOwner, cafe);
    }
    assert.equal((await owner.get(imagePath, { 'If-None-Match': etag })).status, 304);
    // Promotions are not part of this change: still the owner's only.
    assert.equal((await admin.get(`/api/v1/owner/cafes/${cafe}/promotions`)).status, 404);
    assert.equal((await owner.get(`/api/v1/owner/cafes/${cafe}/promotions`)).status, 200);
  } finally { await server.stop(); }
});

