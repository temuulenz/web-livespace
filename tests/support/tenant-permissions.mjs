import assert from 'node:assert/strict';

export async function verifyTenantPermissions(origin, administrator) {
  const request = async (cookie, method, path, body) => {
    const res = await fetch(origin + '/api/v1' + path, { method, headers: {
      Origin: origin, ...(cookie ? { Cookie: cookie } : {}),
      ...(body !== undefined ? { 'Content-Type': 'application/json' } : {})
    }, ...(body !== undefined ? { body: JSON.stringify(body) } : {}) });
    return { status: res.status, data: await res.json(), cookie: res.headers.get('set-cookie')?.split(';')[0] };
  };
  const account = async (label, role) => {
    const credentials = { email: label + '@permissions.example.invalid', password: 'synthetic-permission-password' };
    const created = await request(administrator, 'POST', '/admin/users', { ...credentials, role });
    assert.equal(created.status, 201);
    const login = await request(null, 'POST', '/auth/login', credentials);
    assert.equal(login.status, 200);
    return { ...created.data.user, cookie: login.cookie };
  };
  const a = await account('owner-a', 'owner'), b = await account('owner-b', 'owner');
  const customer = await account('customer', 'user');
  const venue = async owner => {
    const created = await request(administrator, 'POST', '/admin/cafes', { name: 'Tenant fixture', owner_email: owner.email });
    assert.equal(created.status, 201);
    assert.equal(created.data.owner.id, owner.id);
    return '/owner/cafes/' + created.data.cafe.id;
  };
  const pathA = await venue(a), pathB = await venue(b);
  const add = async (cookie, path, body) => {
    const result = await request(cookie, 'POST', path, body);
    assert.equal(result.status, 201, JSON.stringify(result.data));
    return result.data.item;
  };
  const catA = await add(a.cookie, pathA + '/menu/categories', { name: 'Tenant A' });
  const catB = await add(b.cookie, pathB + '/menu/categories', { name: 'Tenant B' });
  const productA = await add(a.cookie, pathA + '/menu/products', { name: 'Product A', category_id: catA.id, base_price: 10 });
  const productB = await add(administrator, pathB + '/menu/products', { name: 'Product B', category_id: catB.id, base_price: 10 });
  const variantB = await add(b.cookie, pathB + '/menu/variants', { product_id: productB.id, name: 'Variant B', price: 10 });
  const target = pathB + '/menu/products/' + productB.id;
  const before = await request(b.cookie, 'GET', target);
  const forbidden = async (cookie, method, path, status, body) => {
    assert.equal((await request(cookie, method, path, body)).status, status, method + ' ' + path);
  };
  await forbidden(null, 'GET', pathA + '/report', 401);
  await forbidden(customer.cookie, 'GET', pathA + '/report', 403);
  await forbidden(a.cookie, 'GET', pathB + '/report', 404);
  await forbidden(administrator, 'GET', pathB + '/report', 404);
  await forbidden(a.cookie, 'GET', pathB + '/sensor-history', 404);
  await forbidden(a.cookie, 'GET', pathB + '/inventory/movements', 404);
  await forbidden(a.cookie, 'GET', pathB + '/promotions', 404);
  await forbidden(a.cookie, 'PATCH', pathB, 404, { description: 'Denied fixture' });
  await forbidden(a.cookie, 'GET', target, 404);
  await forbidden(a.cookie, 'GET', pathA + '/menu/products/' + productB.id + '/image', 404);
  await forbidden(a.cookie, 'PATCH', pathA + '/menu/products/' + productB.id, 404, { name: 'Denied fixture', version: productB.version });
  await forbidden(a.cookie, 'POST', pathA + '/menu/products', 422, { name: 'Denied fixture', base_price: 5, category_id: catB.id });
  const rejectedInventory = await request(a.cookie, 'POST', pathA + '/inventory/mutations',
    { idempotency_key: 'permissions-fixture', updates: [{ product_id: productA.id, variant_id: variantB.id, version: 0, mode: 'quantity', quantity: 4, reason: 'restock' }] });
  assert.equal(rejectedInventory.status, 422);
  assert.match(rejectedInventory.data.error.message, /Variant does not belong/);
  assert.deepEqual((await request(a.cookie, 'GET', pathA + '/inventory')).data.items, []);
  await forbidden(a.cookie, 'POST', '/admin/devices', 403, { cafe_id: pathB.split('/').at(-1), kind: 'simulator' });
  await forbidden(a.cookie, 'PUT', '/admin/cafes/' + pathB.split('/').at(-1) + '/visualization', 403, {});
  await forbidden(a.cookie, 'POST', '/admin/templates', 403, {});
  await forbidden(customer.cookie, 'PATCH', '/admin/users/' + customer.id, 403, { role: 'owner' });
  await forbidden(a.cookie, 'PATCH', '/admin/users/' + a.id, 403, { role: 'admin' });
  await forbidden(administrator, 'POST', '/admin/users', 403, { email: 'denied-admin@example.invalid', password: 'synthetic-permission-password', role: 'admin' });
  assert.deepEqual(await request(b.cookie, 'GET', target), before);
  const after = await request(a.cookie, 'GET', pathA + '/menu/products');
  assert.deepEqual(after.data.items.map(item => item.id), [productA.id]);
  assert.equal((await request(b.cookie, 'GET', pathB + '/report')).status, 200);
  assert.equal((await request(administrator, 'GET', '/admin/devices')).status, 200);
}
