import { SESSION_SELECT } from '../server/services/user-access.mjs';
import { SENSOR_ID } from '../server/lib/telemetry-schema.mjs';
import { body, fail, first, guard, json, now, rateLimited, run, sha, source } from './core.mjs';
import { emptySchedule, nextPolicy, targetMode, validateControlRequest } from './sensor-control-policy.mjs';

export const controllable = d => d.enabled && !d.revoked_at && source(d) === 'real';
const generationSql = 'device_id=? AND generation=?';
const latestSql = `SELECT * FROM sensor_control_revisions WHERE ${generationSql} ORDER BY revision DESC LIMIT 1`;
const privileged = actor => {
 guard(actor, 'admin');
 if (!actor.is_super_admin) fail(403, 'super_admin_required', 'Super Admin required');
};

function policyFrom(device, row) {
 const override = row?.override ? JSON.parse(row.override) : null;
 return {
  deviceId: device.id, locationId: device.cafe_id, generation: device.control_generation,
  revision: row?.revision ?? 0, commandId: row?.command_id ?? null,
  schedule: row ? JSON.parse(row.schedule) : emptySchedule,
  override,
  commandExpiresAt: override && ['START','STOP'].includes(row.action) ? override.expiresAt : null
 };
}

export async function latestControl(db, device) {
 return policyFrom(device, await first(db, latestSql, device.id, device.control_generation));
}

// Authorize the socket and read its latest policy in the same D1 snapshot.
export async function latestSocketControl(db, {id,cafe,hash,generation}) {
 const row=await first(db,`SELECT r.revision,r.command_id,r.action,r.schedule,r.override
  FROM devices d LEFT JOIN sensor_control_revisions r
   ON r.device_id=d.id AND r.generation=d.control_generation AND r.revision=(
    SELECT revision FROM sensor_control_revisions
    WHERE device_id=d.id AND generation=d.control_generation ORDER BY revision DESC LIMIT 1
   )
  WHERE d.id=? AND d.cafe_id=? AND d.token_hash=? AND d.control_generation=?
   AND d.enabled=1 AND d.revoked_at IS NULL AND d.kind<>'simulator' AND d.is_test=0`,
 id,cafe,hash,generation);
 return row && policyFrom({id,cafe_id:cafe,control_generation:generation},row.revision===null?null:row);
}

function commandStatus(requested, latest, execution, clock) {
 if (requested.revision === 0) return null;
 if (requested.generation !== latest.generation || requested.revision !== latest.revision) return 'superseded';
 if (execution?.generation === requested.generation && execution.revision === requested.revision &&
     ['applied', 'blocked'].includes(execution.status)) return execution.status;
 if (requested.commandExpiresAt && Date.parse(requested.commandExpiresAt) <= clock) return 'expired';
 return execution?.generation === requested.generation && execution.revision === requested.revision &&
  execution.status === 'stored' ? 'stored' : 'pending';
}

export async function sensorControlRoute(req, env, actor, deviceId, limit) {
 privileged(actor);
 if (!SENSOR_ID.test(deviceId)) fail(404, 'not_found', 'Device not found');
 if (req.method === 'POST') {
  if (req.headers.get('origin') !== new URL(req.url).origin) fail(403, 'bad_origin', 'Same-origin request required');
  limit('sensor-control:' + actor.id, 30, 60000);
 }
 const db = env.DB;
 const readDevice = () => first(db, 'SELECT * FROM devices WHERE id=?', deviceId);
 let device = await readDevice();
 if (!device) fail(404, 'not_found', 'Device not found');
 const gateway = env.SENSORS.get(env.SENSORS.idFromName('device:' + deviceId));
 let requested, replayed = false;

 if (req.method === 'POST') {
  if (!controllable(device)) fail(409, 'device_unavailable', 'Device is not eligible for control');
  const input = validateControlRequest(await body(req, 4096));
  if (input.expectedGeneration !== device.control_generation) fail(409, 'control_generation_changed', 'Retrieve current policy');
  const scope = [device.id, device.control_generation];
  const requestHash = sha(JSON.stringify(input));
  const previous = () => first(db, `SELECT * FROM sensor_control_revisions WHERE ${generationSql} AND idempotency_key=?`,
   ...scope, input.idempotencyKey);
  let row = await previous();
  if (!row) {
   const current = await latestControl(db, device);
   const clock = Date.now();
   const at = new Date(clock).toISOString();
   const policy = nextPolicy(current, input, clock);
   const commandId = crypto.randomUUID();
   // The append and audit are the same insert. Session, enrollment, revision,
   // idempotency and the successful command rate are checked in this statement.
   const result = current.revision === input.expectedRevision && await run(db, `INSERT INTO sensor_control_revisions
    (device_id,generation,revision,cafe_id,actor_id,command_id,idempotency_key,request_hash,action,at,schedule,override)
    SELECT d.id,d.control_generation,?,d.cafe_id,actor.id,?,?,?,?,?,?,?
    FROM devices d JOIN (${SESSION_SELECT}) actor ON actor.id=? AND actor.role='admin' AND actor.is_super_admin=1
    WHERE d.id=? AND d.control_generation=? AND d.enabled=1 AND d.revoked_at IS NULL AND d.is_test=0 AND d.kind<>'simulator'
    AND COALESCE((SELECT revision FROM sensor_control_revisions WHERE ${generationSql} ORDER BY revision DESC LIMIT 1),0)=?
    AND NOT EXISTS(SELECT 1 FROM sensor_control_revisions WHERE ${generationSql} AND idempotency_key=?)
    AND NOT EXISTS(SELECT 1 FROM sensor_control_revisions WHERE ${generationSql} AND revision=? AND at>?)`,
   input.expectedRevision + 1, commandId, input.idempotencyKey, requestHash, input.action, at,
   JSON.stringify(policy.schedule), policy.override ? JSON.stringify(policy.override) : null,
   actor.session_token_hash, now(), actor.id, ...scope, ...scope, input.expectedRevision,
   ...scope, input.idempotencyKey, ...scope, input.expectedRevision - 9, new Date(clock - 60000).toISOString());

   if (result && result.meta.changes) {
    row = {revision: input.expectedRevision + 1, action: input.action, command_id: commandId,
     schedule: JSON.stringify(policy.schedule), override: policy.override && JSON.stringify(policy.override)};
   } else {
    privileged(await first(db, SESSION_SELECT, actor.session_token_hash, now()));
    const refreshed = await readDevice();
    if (!refreshed || !controllable(refreshed) || refreshed.control_generation !== device.control_generation) {
     fail(409, 'control_generation_changed', 'Retrieve current policy');
    }
    row = await previous();
    if (!row) {
     const latest = await latestControl(db, device);
     if (!result || latest.revision !== input.expectedRevision) fail(409, 'control_revision_conflict', 'Retrieve current policy');
     rateLimited(60);
    }
    replayed = true;
   }
  } else {
   privileged(await first(db, SESSION_SELECT, actor.session_token_hash, now()));
   replayed = true;
  }

  if (replayed && row.request_hash !== requestHash) fail(409, 'idempotency_conflict', 'Key already used for another request');
  requested = policyFrom(device, row);
  // Re-read after the commit before projecting status. The DO independently
  // loads authoritative policy before offering it to a current lease.
  device = await readDevice();
  if (!device) fail(404, 'not_found', 'Device not found');
 }

 let latest = await latestControl(db, device);
 let status;
 try {
  status = await gateway.controlStatus(device.id, device.control_generation,
   controllable(device) ? device.cafe_id : null, req.method === 'POST' && controllable(device));
  // If the push loaded a newer policy, keep the command response consistent with it.
  if (status.desired?.revision >= latest.revision) latest = status.desired;
 } catch (error) {
  console.warn('Sensor control gateway unavailable', error?.name);
 }
 const clock = Date.now();
 const chosen = requested ?? latest;
 return json({
  desired: latest,
  targetMode: controllable(device) ? targetMode(latest.schedule, latest.override, clock) : 'STANDBY',
  connection: controllable(device) ? status?.connection ?? 'unknown' : 'offline',
  actual: status?.actual ?? null,
  lastReport: status?.lastReport ?? null,
  command: chosen.revision ? {
   generation: chosen.generation, revision: chosen.revision, commandId: chosen.commandId,
   status: commandStatus(chosen, latest, status?.execution, clock)
  } : null,
  ...(req.method === 'POST' ? {replayed} : {})
 }, req.method === 'POST' ? (replayed ? 200 : 202) : 200);
}
