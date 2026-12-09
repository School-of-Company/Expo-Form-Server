/**
 * 정수 환경 변수 하나를 읽는다. 비어 있으면 `fallback`을 돌려주고, 정수가 아니거나 `min`보다 작으면 던진다.
 * 잘못된 값으로 조용히 폭주하거나 멈추기보다 기동 때 거부하기 위해서다.
 */
export function readIntEnv<T extends number | undefined>(
  key: string,
  raw: unknown,
  fallback: T,
  min: number,
): number | T {
  if (
    raw === undefined ||
    raw === null ||
    (typeof raw === 'string' && raw.trim() === '')
  ) {
    return fallback;
  }

  const value = Number(raw);
  if (!Number.isSafeInteger(value) || value < min) {
    const rule =
      min === 1
        ? 'a positive integer'
        : min === 0
          ? 'a non-negative integer'
          : `an integer of at least ${min}`;
    throw new Error(`${key} must be ${rule}.`);
  }

  return value;
}
