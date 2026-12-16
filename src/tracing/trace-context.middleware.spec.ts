import type { Request, Response } from 'express';
import { describe, expect, it, vi } from 'vitest';
import { currentTrace, type TraceContext } from './trace-context.js';
import { traceContextMiddleware } from './trace-context.middleware.js';

describe('traceContextMiddleware', () => {
  it('trace를 만들어 다음 핸들러에서 보이게 하고 X-Trace-Id를 응답에 싣는다', () => {
    const setHeader = vi.fn();
    let seen: string | undefined;

    traceContextMiddleware(
      { header: () => undefined } as unknown as Request,
      { setHeader } as unknown as Response,
      () => {
        seen = currentTrace()?.traceId;
      },
    );

    expect(seen).toMatch(/^[0-9a-f]{32}$/u);
    expect(setHeader).toHaveBeenCalledWith('X-Trace-Id', seen);
  });

  it('들어온 traceparent·tracestate로 같은 trace를 이어 받는다', () => {
    const headers: Record<string, string> = {
      traceparent: '00-4bf92f3577b34da6a3ce929d0e0e4736-00f067aa0ba902b7-01',
      tracestate: 'congo=t61rcWkgMzE',
    };
    let seen: TraceContext | undefined;

    traceContextMiddleware(
      { header: (name: string) => headers[name] } as unknown as Request,
      { setHeader: vi.fn() } as unknown as Response,
      () => {
        seen = currentTrace();
      },
    );

    expect(seen?.traceId).toBe('4bf92f3577b34da6a3ce929d0e0e4736');
    expect(seen?.tracestate).toBe('congo=t61rcWkgMzE');
  });
});
