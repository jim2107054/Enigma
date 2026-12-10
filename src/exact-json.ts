/** Keep ordinary values as numbers and retain larger computed integers without rounding. */
export function exactInteger(value: bigint): number | bigint {
  const n = Number(value);
  return Number.isSafeInteger(n) ? n : value;
}

/** The API sends large balances and facts as JSON numbers, including on runtimes without JSON.rawJSON. */
export function stringifyExact(value: unknown): string {
  if (typeof value === 'bigint') return value.toString();
  if (Array.isArray(value)) return '[' + value.map(stringifyExact).join(',') + ']';
  if (value !== null && typeof value === 'object') {
    const entries = Object.entries(value).filter(([, field]) => field !== undefined);
    return '{' + entries.map(([key, field]) => JSON.stringify(key) + ':' + stringifyExact(field)).join(',') + '}';
  }
  return JSON.stringify(value) ?? 'null';
}
