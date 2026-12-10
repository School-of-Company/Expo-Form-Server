import { describe, expect, it } from 'vitest';
import { readIntEnv } from './int-env.util.js';

describe('readIntEnv', () => {
  it.each([undefined, null, '', '  '])(
    '비어 있으면(%j) 기본값을 돌려준다',
    (raw) => {
      expect(readIntEnv('KEY', raw, 5, 1)).toBe(5);
    },
  );

  it('정수 문자열과 숫자를 읽는다', () => {
    expect(readIntEnv('KEY', '12', 5, 1)).toBe(12);
    expect(readIntEnv('KEY', 0, 5, 0)).toBe(0);
  });

  it.each([
    ['abc', 1, 'KEY must be a positive integer.'],
    ['1.5', 1, 'KEY must be a positive integer.'],
    ['-1', 0, 'KEY must be a non-negative integer.'],
    ['999', 1000, 'KEY must be an integer of at least 1000.'],
  ])('잘못된 값 %s(최솟값 %i)은 거부한다', (raw, min, message) => {
    expect(() => readIntEnv('KEY', raw, 5, min)).toThrow(message);
  });
});
