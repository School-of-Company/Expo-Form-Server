import { AsyncLocalStorage } from 'node:async_hooks';
import { randomBytes } from 'node:crypto';

/** 한 요청(또는 한 번의 스케줄 작업)을 따라다니는 W3C Trace Context 값. */
export interface TraceContext {
  traceId: string;
  /** 이 서비스가 맡은 구간의 span id. 하위 호출에는 이 값이 부모로 전달된다. */
  spanId: string;
  sampled: boolean;
  /** 이어 받은 trace의 `tracestate`. 손대지 않고 하위 호출에 넘긴다. 새 trace면 없다. */
  tracestate?: string;
}

// 버전 00은 네 필드로 끝나야 하고, 그보다 높은 버전은 flags 뒤에 `-`로 시작하는 필드가 더 붙을 수 있다(W3C §3.2.4).
const TRACEPARENT_PATTERN =
  /^(?<version>[0-9a-f]{2})-(?<traceId>[0-9a-f]{32})-(?<spanId>[0-9a-f]{16})-(?<flags>[0-9a-f]{2})(?<rest>-.*)?$/u;
const ZERO_TRACE_ID = '0'.repeat(32);
const ZERO_SPAN_ID = '0'.repeat(16);

const storage = new AsyncLocalStorage<TraceContext>();

/** 들어온 `traceparent` 헤더를 해석한다. 형식이 틀리거나(대문자 포함) 버전이 `ff`거나 값이 전부 0이면 `undefined`. */
export function parseTraceparent(
  header: string | undefined,
): { traceId: string; parentSpanId: string; sampled: boolean } | undefined {
  const match = TRACEPARENT_PATTERN.exec(header?.trim() ?? '');
  const { version, traceId, spanId, flags, rest } = match?.groups ?? {};
  if (
    traceId === undefined ||
    spanId === undefined ||
    flags === undefined ||
    traceId === ZERO_TRACE_ID ||
    spanId === ZERO_SPAN_ID ||
    version === 'ff' ||
    (version === '00' && rest !== undefined)
  ) {
    return undefined;
  }

  // 플래그의 최하위 비트가 sampled다(16진 두 자리라 끝 숫자의 홀짝으로 판단한다).
  return {
    traceId,
    parentSpanId: spanId,
    sampled: Number.parseInt(flags.slice(-1), 16) % 2 === 1,
  };
}

/**
 * 헤더가 유효하면 같은 trace에 이어 붙고 `tracestate`도 그대로 이어 받는다. 아니면 새 trace를 시작하고
 * `tracestate`는 버린다. 이 서비스의 span id는 항상 새로 만든다.
 */
export function createTraceContext(
  traceparent?: string,
  tracestate?: string,
): TraceContext {
  const parsed = parseTraceparent(traceparent);
  return {
    traceId: parsed?.traceId ?? randomBytes(16).toString('hex'),
    spanId: randomBytes(8).toString('hex'),
    sampled: parsed?.sampled ?? true,
    // 빈 목록은 받되 보내지 않는다(SHOULD avoid sending).
    ...(parsed !== undefined &&
      tracestate !== undefined &&
      !/^[\s,]*$/u.test(tracestate) && { tracestate }),
  };
}

/** 나가는 `traceparent`는 언제나 버전 00이고, 플래그는 sampled 비트만 싣는다(모르는 플래그는 0). */
export function formatTraceparent({
  traceId,
  spanId,
  sampled,
}: TraceContext): string {
  return `00-${traceId}-${spanId}-${sampled ? '01' : '00'}`;
}

/** 하위 호출에 실을 trace 헤더. `tracestate`는 이어 받은 값이 있을 때만 그대로 싣는다. */
export function traceHeaders(trace: TraceContext): Record<string, string> {
  return trace.tracestate === undefined
    ? { traceparent: formatTraceparent(trace) }
    : { traceparent: formatTraceparent(trace), tracestate: trace.tracestate };
}

export function runWithTrace<T>(context: TraceContext, callback: () => T): T {
  return storage.run(context, callback);
}

export function currentTrace(): TraceContext | undefined {
  return storage.getStore();
}
