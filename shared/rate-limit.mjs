// A full table rejects new identities rather than evicting live limits.
export function createWindowLimiter({ clock = Date.now, capacity = 10_000 } = {}) {
  const buckets = new Map();
  let nextSweep = 0;
  return function retryAfter(key, max, windowMs) {
    const time = clock();
    let bucket = buckets.get(key);
    if (!bucket || bucket.until <= time) {
      if (!bucket && buckets.size >= capacity) {
        if (time >= nextSweep) {
          for (const [id, entry] of buckets) {
            if (entry.until <= time) buckets.delete(id);
          }
          nextSweep = time + 1000;
        }
        if (buckets.size >= capacity) return 1;
      }
      bucket = { count: 0, until: time + windowMs };
      buckets.set(key, bucket);
    }
    if (bucket.count >= max) return Math.max(1, Math.ceil((bucket.until - time) / 1000));
    bucket.count++;
    return 0;
  };
}
