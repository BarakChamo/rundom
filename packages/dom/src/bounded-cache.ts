// Remembers the results of pure string-keyed computations within a fixed number of entries.

/**
 * Returns `compute()` for `key`, computing it once while the entry stays in `cache`.
 *
 * @remarks The oldest entry is dropped at `limit`, so memory stays bounded however many keys arrive.
 */
export function remembered<Value>(
  cache: Map<string, Value>,
  key: string,
  limit: number,
  compute: () => Value,
): Value {
  let value = cache.get(key);
  if (value !== undefined) return value;
  value = compute();
  if (cache.size >= limit)
    for (const oldest of cache.keys()) {
      cache.delete(oldest);
      break;
    }
  cache.set(key, value);
  return value;
}
