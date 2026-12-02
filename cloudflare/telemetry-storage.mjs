// Shared atomic D1 path for ingestion and reproducible row-write measurement.
import { batch, first } from './core.mjs';
export const SENSOR_AUTH = "token_hash=? AND cafe_id=? AND enabled=1 AND revoked_at IS NULL AND CASE WHEN is_test=1 OR kind='simulator' THEN 'simulated' ELSE 'real' END=?";
export const sensorAuthValues = ({hash,cafe,source}) => [hash,cafe,source];

export const SENSOR_RECEIPT_QUERY = `SELECT r.payload_hash,r.accepted_at,
 EXISTS(SELECT 1 FROM devices WHERE id=r.device_id AND ${SENSOR_AUTH}) AS authorized
 FROM sensor_receipts r WHERE r.device_id=? AND r.message_id=?`;

export function readSensorReceipt(db, attachment, messageId) {
 return first(db,SENSOR_RECEIPT_QUERY,...sensorAuthValues(attachment),attachment.id,messageId);
}

export function commitTelemetry(db,d,a,v,t,hash) {
    const auth=`EXISTS(SELECT 1 FROM devices WHERE id=? AND ${SENSOR_AUTH})`;
    const args=[d.id,...sensorAuthValues(a)];
    return batch(db,[
     [`INSERT INTO measurements(cafe_id,device_id,ts,received_at,is_test,raw,message_id,data_source,observed_people,occupancy_confidence,noise_rms,noise_dbfs,noise_db,noise_calibrated,battery_pct,battery_temperature_c,charging,inference_ms,uptime_seconds)
      SELECT ${Array(19).fill('?').join(',')} WHERE ${auth}`,d.cafe_id,d.id,v.timestamp,t,a.source==='simulated'?1:0,JSON.stringify(v),v.messageId,a.source,v.occupancy.observedPeople,v.occupancy.confidence,v.noise.rms,v.noise.dbfs,v.noise.calibrated?v.noise.estimatedDbSpl:null,Number(v.noise.calibrated),v.device.batteryPercent,v.device.batteryTemperatureC,v.device.charging==null?null:Number(v.device.charging),v.device.inferenceMs,v.device.uptimeSeconds,...args],
     [`UPDATE devices SET last_seen_at=?,connection_status='online',last_status=(SELECT json_object('state','online','battery_pct',battery_pct,'batteryPercent',battery_pct,'batteryTemperatureC',battery_temperature_c,'charging',json_extract(raw,'$.device.charging'),'inferenceMs',inference_ms,'uptimeSeconds',uptime_seconds) FROM measurements WHERE device_id=? AND cafe_id=? AND data_source=? AND message_id IS NOT NULL ORDER BY ts DESC,id DESC LIMIT 1) WHERE id=? AND ${auth}`,t,d.id,d.cafe_id,a.source,d.id,...args],
     [`INSERT INTO sensor_receipts(device_id,message_id,payload_hash,accepted_at) SELECT ?,?,?,? WHERE ${auth}`,d.id,v.messageId,hash,t,...args]
    ]);
}
