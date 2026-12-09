import process from 'node:process';
import type { Logger } from '@nestjs/common';
import { getMetricsRuntime } from '../metrics/metrics-runtime.js';
import type { MetricsService, OutboxName } from '../metrics/metrics.service.js';

/**
 * 아웃박스 릴레이를 한 번 실행한다. 같은 인스턴스에서 이전 실행이 아직 돌고 있으면 겹쳐 돌지 않는다. Kafka가 느리면
 * 이런 일이 생긴다. 실행 결과 ok, error, skipped와 걸린 시간을 메트릭으로 남긴다. 다른 인스턴스와의 중복은 각 store가 막는다.
 */
export async function runRelay(
  guard: { running: boolean },
  outbox: OutboxName,
  logger: Logger,
  skipMessage: string,
  body: (metrics: MetricsService | undefined) => Promise<void>,
): Promise<void> {
  const metrics = getMetricsRuntime()?.service;
  if (guard.running) {
    logger.warn(skipMessage);
    metrics?.recordRelayRun(outbox, 'skipped');
    return;
  }

  guard.running = true;
  const startedAt = process.hrtime.bigint();
  let result: 'ok' | 'error' = 'ok';
  try {
    await body(metrics);
  } catch (error) {
    result = 'error';
    throw error;
  } finally {
    guard.running = false;
    metrics?.recordRelayRun(
      outbox,
      result,
      Number(process.hrtime.bigint() - startedAt) / 1e9,
    );
  }
}
