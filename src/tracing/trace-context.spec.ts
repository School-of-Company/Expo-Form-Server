import { describe, expect, it } from 'vitest';
import {
  createTraceContext,
  currentTrace,
  formatTraceparent,
  parseTraceparent,
  runWithTrace,
} from './trace-context.js';

const TRACE_ID = '4bf92f3577b34da6a3ce929d0e0e4736';
const SPAN_ID = '00f067aa0ba902b7';

describe('trace context', () => {
  it('유효한 traceparent는 같은 trace에 이어 붙고 span id는 새로 만든다', () => {
    const context = createTraceContext(`00-${TRACE_ID}-${SPAN_ID}-01`);

    expect(context.traceId).toBe(TRACE_ID);
    expect(context.spanId).toMatch(/^[0-9a-f]{16}$/u);
    expect(context.spanId).not.toBe(SPAN_ID);
    expect(context.sampled).toBe(true);
  });

  it('sampled 플래그를 그대로 따른다', () => {
    expect(createTraceContext(`00-${TRACE_ID}-${SPAN_ID}-00`).sampled).toBe(
      false,
    );
  });

  it.each([
    undefined,
    '',
    'garbage',
    `00-${'0'.repeat(32)}-${SPAN_ID}-01`,
    `00-${TRACE_ID}-${'0'.repeat(16)}-01`,
    `00-${TRACE_ID.slice(1)}-${SPAN_ID}-01`,
    `00-${TRACE_ID.toUpperCase()}-${SPAN_ID}-01`,
    `00-${TRACE_ID}-${SPAN_ID}-01-extra`,
    `00-${TRACE_ID}-${SPAN_ID}-01.`,
    `ff-${TRACE_ID}-${SPAN_ID}-01`,
    `cc-${TRACE_ID}-${SPAN_ID}-01.extra`,
  ])('잘못된 헤더(%s)면 새 trace를 시작한다', (header) => {
    expect(parseTraceparent(header)).toBeUndefined();
    const context = createTraceContext(header);
    expect(context.traceId).toMatch(/^[0-9a-f]{32}$/u);
    expect(context.traceId).not.toBe(TRACE_ID);
  });

  it.each([
    `01-${TRACE_ID}-${SPAN_ID}-01`,
    `cc-${TRACE_ID}-${SPAN_ID}-01`,
    `cc-${TRACE_ID}-${SPAN_ID}-01-what-the-future-will-be-like`,
  ])('더 높은 버전(%s)은 앞의 네 필드로 이어 붙는다', (header) => {
    expect(parseTraceparent(header)).toEqual({
      traceId: TRACE_ID,
      parentSpanId: SPAN_ID,
      sampled: true,
    });
  });

  it('sampled 외의 플래그는 버리고 나가는 헤더는 버전 00이다', () => {
    const context = createTraceContext(`cc-${TRACE_ID}-${SPAN_ID}-ff-x`);

    expect(formatTraceparent(context)).toBe(
      `00-${TRACE_ID}-${context.spanId}-01`,
    );
  });

  it('유효한 traceparent와 함께 온 tracestate는 손대지 않고 이어 받는다', () => {
    const tracestate = 'congo=t61rcWkgMzE, rojo=00f067aa0ba902b7';

    expect(
      createTraceContext(`00-${TRACE_ID}-${SPAN_ID}-01`, tracestate).tracestate,
    ).toBe(tracestate);
  });

  it.each([
    ['traceparent가 없을 때', undefined, 'congo=t61rcWkgMzE'],
    ['traceparent가 틀릴 때', 'garbage', 'congo=t61rcWkgMzE'],
    ['tracestate가 비었을 때', `00-${TRACE_ID}-${SPAN_ID}-01`, ' , '],
  ])('%s tracestate를 버린다', (_case, traceparent, tracestate) => {
    expect(createTraceContext(traceparent, tracestate)).not.toHaveProperty(
      'tracestate',
    );
  });

  it('traceparent 형식으로 직렬화한다', () => {
    expect(
      formatTraceparent({ traceId: TRACE_ID, spanId: SPAN_ID, sampled: true }),
    ).toBe(`00-${TRACE_ID}-${SPAN_ID}-01`);
  });

  it('runWithTrace 안(비동기 포함)에서만 현재 trace가 보인다', async () => {
    const context = createTraceContext();
    expect(currentTrace()).toBeUndefined();

    await runWithTrace(context, async () => {
      await Promise.resolve();
      expect(currentTrace()).toBe(context);
    });

    expect(currentTrace()).toBeUndefined();
  });
});
