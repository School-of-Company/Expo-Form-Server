import { beforeEach, describe, expect, it, vi, type Mock } from 'vitest';
import { Logger } from '@nestjs/common';
import { CompressionTypes } from 'kafkajs';
import { SchedulerRegistry } from '@nestjs/schedule';
import { DynamicFormFieldType } from '../common/enums/dynamic-form-field-type.enum.js';
import { ParticipationType } from '../common/enums/participation-type.enum.js';
import { SurveyAnswerSubmissionStatus } from './entities/survey-answer-submission-status.enum.js';
import { SurveyAnswerSubmissionEntity } from './entities/survey-answer-submission.entity.js';
import { DEFAULT_RELAY_SETTINGS } from './survey-answer-relay.config.js';
import { SurveyAnswerRelayService } from './survey-answer-relay.service.js';
import { SurveyAnswerSubmissionStore } from './survey-answer-submission.store.js';

const submission = {
  id: 'submission-1',
  surveyId: 'survey-1',
  expoId: 'expo-1',
  participationType: ParticipationType.TRAINEE,
  phoneNumber: '01012345678',
  eventId: 'event-1',
  status: SurveyAnswerSubmissionStatus.RECEIVED,
  payload: {
    answers: { '1': '좋았습니다' },
    personalInformationStatus: true,
  },
} as unknown as SurveyAnswerSubmissionEntity;

const questions = [
  {
    id: 1,
    title: '프로그램 만족도',
    order: 0,
    formType: DynamicFormFieldType.SENTENCE,
    jsonData: {},
    otherJson: null,
  },
];

/** 제출 당시의 문항 스냅샷이 저장된 접수 건. */
const submissionWithSnapshot = {
  ...submission,
  payload: { ...submission.payload, questions },
} as unknown as SurveyAnswerSubmissionEntity;

const batchMessages = (call: unknown[]) =>
  (
    call[0] as {
      topicMessages: Array<{ messages: Array<{ value: string }> }>;
    }
  ).topicMessages[0].messages;

describe('SurveyAnswerRelayService', () => {
  let producer: { send: Mock; sendBatch: Mock };
  let kafka: { producer: Mock };
  let config: { get: Mock; getOrThrow: Mock };
  let store: {
    findReceived: Mock;
    findStalePublished: Mock;
    recordEventVersion: Mock;
    relayPending: Mock;
  };
  let scheduler: {
    addInterval: Mock;
    deleteInterval: Mock;
    doesExist: Mock;
  };
  let service: SurveyAnswerRelayService;

  const firstMessageValue = () =>
    batchMessages(producer.sendBatch.mock.calls[0])[0].value;

  beforeEach(() => {
    producer = { send: vi.fn(), sendBatch: vi.fn() };
    scheduler = {
      addInterval: vi.fn(),
      deleteInterval: vi.fn(),
      doesExist: vi.fn().mockReturnValue(true),
    };
    kafka = { producer: vi.fn().mockReturnValue(producer) };
    config = {
      get: vi.fn((_key: string, fallback: unknown) => fallback),
      getOrThrow: vi.fn().mockReturnValue('survey.answer.submit'),
    };
    store = {
      findReceived: vi.fn().mockResolvedValue([]),
      findStalePublished: vi.fn().mockResolvedValue([]),
      recordEventVersion: vi.fn(),
      relayPending: vi.fn(),
    };
    // store가 하는 일(RECEIVED·오래된 PUBLISHED를 잠가 읽고, 건마다 publish를 부르고, 성공하면 표시한다)만 흉내
    // 낸다. 실제 잠금은 integration 테스트가 본다.
    store.relayPending.mockImplementation(
      async (
        _options: unknown,
        publish: (batch: SurveyAnswerSubmissionEntity[]) => Promise<{
          published: Array<{
            submission: SurveyAnswerSubmissionEntity;
            version: 1 | 2;
          }>;
          failures: unknown[];
        }>,
      ) => {
        const received = (await store.findReceived()) as unknown[];
        const stale = (await store.findStalePublished()) as unknown[];
        const pending = [
          ...received,
          ...stale,
        ] as SurveyAnswerSubmissionEntity[];
        const result = await publish(pending);
        for (const { submission: item, version } of result.published) {
          store.recordEventVersion(item.id, version);
        }

        return result.failures;
      },
    );
    service = new SurveyAnswerRelayService(
      kafka as never,
      config as never,
      store as unknown as SurveyAnswerSubmissionStore,
      scheduler as unknown as SchedulerRegistry,
    );
  });

  it('RECEIVED 건을 발행하고 recordEventVersion를 호출한다', async () => {
    store.findReceived.mockResolvedValue([submission]);

    await service.relay();

    expect(producer.sendBatch).toHaveBeenCalledWith({
      compression: CompressionTypes.GZIP,
      topicMessages: [
        {
          topic: 'survey.answer.submit',
          messages: [
            {
              key: 'survey-1:01012345678',
              value: JSON.stringify({
                eventId: 'event-1',
                version: 1,
                surveyId: 'survey-1',
                expoId: 'expo-1',
                participationType: ParticipationType.TRAINEE,
                phoneNumber: '01012345678',
                answerJson: JSON.stringify({ '1': '좋았습니다' }),
                personalInformationStatus: true,
              }),
            },
          ],
        },
      ],
    });
    expect(store.recordEventVersion).toHaveBeenCalledWith('submission-1', 1);
  });

  it('오래 머문 PUBLISHED 건도 같은 eventId로 재발행한다', async () => {
    store.findStalePublished.mockResolvedValue([submission]);

    await service.relay();

    const payload = JSON.parse(firstMessageValue()) as { eventId: string };
    expect(payload.eventId).toBe('event-1');
  });

  it('발행 실패는 로그만 남기고 recordEventVersion를 호출하지 않는다', async () => {
    store.findReceived.mockResolvedValue([submission]);
    producer.sendBatch.mockRejectedValue(new Error('broker unreachable'));

    await expect(service.relay()).resolves.toBeUndefined();
    expect(store.recordEventVersion).not.toHaveBeenCalled();
  });

  describe('묶음 발행', () => {
    const second = {
      ...submission,
      id: 'submission-2',
      eventId: 'event-2',
    };

    it('여러 건을 sendBatch 한 번으로 보낸다', async () => {
      store.findReceived.mockResolvedValue([submission, second]);

      await service.relay();

      expect(producer.sendBatch).toHaveBeenCalledTimes(1);
      expect(batchMessages(producer.sendBatch.mock.calls[0])).toHaveLength(2);
      expect(producer.send).not.toHaveBeenCalled();
      expect(store.recordEventVersion).toHaveBeenCalledTimes(2);
    });

    it('재시도해도 소용없는 오류면 한 건씩 나눠 정상 건은 발행한다', async () => {
      store.findReceived.mockResolvedValue([submission, second]);
      producer.sendBatch.mockRejectedValue(
        Object.assign(new Error('too large'), { retriable: false }),
      );
      producer.send
        .mockRejectedValueOnce(new Error('too large'))
        .mockResolvedValueOnce(undefined);

      await service.relay();

      expect(producer.send).toHaveBeenCalledTimes(2);
      expect(producer.send).toHaveBeenCalledWith(
        expect.objectContaining({ compression: CompressionTypes.GZIP }),
      );
      expect(store.recordEventVersion).toHaveBeenCalledTimes(1);
      expect(store.recordEventVersion).toHaveBeenCalledWith('submission-2', 1);
    });

    it('일시 오류면 묶음 전체를 표시하지 않고 나누어 보내지도 않는다', async () => {
      store.findReceived.mockResolvedValue([submission, second]);
      producer.sendBatch.mockRejectedValue(
        Object.assign(new Error('timeout'), { retriable: true }),
      );

      await service.relay();

      expect(producer.send).not.toHaveBeenCalled();
      expect(store.recordEventVersion).not.toHaveBeenCalled();
    });
  });

  describe('스케줄', () => {
    it('기동 때 기본 30초 간격을 등록하고 종료 때 지운다', async () => {
      const spy = vi
        .spyOn(globalThis, 'setInterval')
        .mockReturnValue(0 as unknown as NodeJS.Timeout);
      Object.assign(producer, { connect: vi.fn(), disconnect: vi.fn() });

      await service.onModuleInit();
      await service.onModuleDestroy();

      expect(spy).toHaveBeenCalledWith(expect.any(Function), 30_000);
      expect(scheduler.addInterval).toHaveBeenCalledWith(
        'survey-answer-relay',
        0,
      );
      expect(scheduler.deleteInterval).toHaveBeenCalledWith(
        'survey-answer-relay',
      );
      spy.mockRestore();
    });

    it('주기 실행이 던져도(DB 장애) 처리되지 않은 거절로 프로세스를 죽이지 않고 로그만 남긴다', async () => {
      const spy = vi
        .spyOn(globalThis, 'setInterval')
        .mockReturnValue(0 as unknown as NodeJS.Timeout);
      const logError = vi
        .spyOn(Logger.prototype, 'error')
        .mockImplementation(() => undefined);
      Object.assign(producer, { connect: vi.fn(), disconnect: vi.fn() });
      store.relayPending.mockRejectedValue(new Error('db down'));

      await service.onModuleInit();
      const [tick] = spy.mock.calls[0] as [() => void];
      tick();
      await new Promise((resolve) => {
        setImmediate(resolve);
      });

      expect(logError).toHaveBeenCalledWith(
        '설문 답변 릴레이 실행 실패',
        expect.any(Error),
      );
      spy.mockRestore();
      logError.mockRestore();
    });

    it('환경변수로 주기를 바꾼다', async () => {
      config.get.mockImplementation((key: string, fallback: unknown) =>
        key === 'SURVEY_ANSWER_RELAY_INTERVAL_MS' ? '5000' : fallback,
      );
      const spy = vi
        .spyOn(globalThis, 'setInterval')
        .mockReturnValue(0 as unknown as NodeJS.Timeout);
      Object.assign(producer, { connect: vi.fn() });

      await new SurveyAnswerRelayService(
        kafka as never,
        config as never,
        store as unknown as SurveyAnswerSubmissionStore,
        scheduler as unknown as SchedulerRegistry,
      ).onModuleInit();

      expect(spy).toHaveBeenCalledWith(expect.any(Function), 5000);
      spy.mockRestore();
    });
  });

  describe('이벤트 버전', () => {
    const publishedValue = () =>
      JSON.parse(firstMessageValue()) as {
        eventId: string;
        version: number;
        questions?: unknown;
      };

    const serviceWithVersion = (version: unknown) => {
      config.get.mockImplementation((key: string, fallback: unknown) =>
        key === 'SURVEY_ANSWER_EVENT_VERSION' ? version : fallback,
      );

      return new SurveyAnswerRelayService(
        kafka as never,
        config as never,
        store as unknown as SurveyAnswerSubmissionStore,
        scheduler as unknown as SchedulerRegistry,
      );
    };

    it('기본은 v1이고 스냅샷이 있어도 싣지 않는다', async () => {
      store.findReceived.mockResolvedValue([submissionWithSnapshot]);

      await service.relay();

      const value = publishedValue();
      expect(value.version).toBe(1);
      expect(value).not.toHaveProperty('questions');
    });

    it('v2로 설정하면 제출 당시의 문항 스냅샷을 싣는다', async () => {
      store.findReceived.mockResolvedValue([submissionWithSnapshot]);

      await serviceWithVersion('2').relay();

      const value = publishedValue();
      expect(value.version).toBe(2);
      expect(value.questions).toEqual(questions);
    });

    it('v2여도 스냅샷이 없는 옛 접수 건은 v1 그대로 재발행한다', async () => {
      store.findStalePublished.mockResolvedValue([submission]);

      await serviceWithVersion('2').relay();

      const value = publishedValue();
      expect(value.version).toBe(1);
      expect(value).not.toHaveProperty('questions');
    });

    it('처음 발행하면 정한 버전을 기록한다', async () => {
      store.findReceived.mockResolvedValue([submissionWithSnapshot]);

      await serviceWithVersion('2').relay();

      expect(store.recordEventVersion).toHaveBeenCalledWith('submission-1', 2);
    });

    it('v1로 발행한 건은 설정이 v2로 바뀌어도 같은 v1로 재발행한다', async () => {
      store.findStalePublished.mockResolvedValue([
        {
          ...submissionWithSnapshot,
          status: SurveyAnswerSubmissionStatus.PUBLISHED,
          eventVersion: 1,
        },
      ]);

      await serviceWithVersion('2').relay();

      const value = publishedValue();
      expect(value.eventId).toBe('event-1');
      expect(value.version).toBe(1);
      expect(value).not.toHaveProperty('questions');
      expect(store.recordEventVersion).toHaveBeenCalledWith('submission-1', 1);
    });

    it('v2로 발행한 건은 설정이 v1로 돌아가도 같은 v2로 재발행한다', async () => {
      store.findStalePublished.mockResolvedValue([
        {
          ...submissionWithSnapshot,
          status: SurveyAnswerSubmissionStatus.PUBLISHED,
          eventVersion: 2,
        },
      ]);

      await service.relay();

      const value = publishedValue();
      expect(value.eventId).toBe('event-1');
      expect(value.version).toBe(2);
      expect(value.questions).toEqual(questions);
      expect(store.recordEventVersion).toHaveBeenCalledWith('submission-1', 2);
    });

    it('버전을 기록하기 전에 이미 발행된 건은 설정이 v2여도 v1로 재발행한다', async () => {
      store.findStalePublished.mockResolvedValue([
        {
          ...submissionWithSnapshot,
          status: SurveyAnswerSubmissionStatus.PUBLISHED,
          eventVersion: null,
        },
      ]);

      await serviceWithVersion('2').relay();

      expect(publishedValue().version).toBe(1);
    });

    it.each(['0', '3', 'abc'])(
      '지원하지 않는 버전(%s)은 기동 때 거부한다',
      (version) => {
        expect(() => serviceWithVersion(version)).toThrow(
          'SURVEY_ANSWER_EVENT_VERSION must be 1 or 2.',
        );
      },
    );
  });

  it('이전 실행이 아직 돌고 있으면 겹쳐 돌지 않는다', async () => {
    let release: () => void = () => undefined;
    store.relayPending.mockReturnValue(
      new Promise<unknown[]>((resolve) => {
        release = () => {
          resolve([]);
        };
      }),
    );

    const first = service.relay();
    await service.relay();
    release();
    await first;

    expect(store.relayPending).toHaveBeenCalledTimes(1);
  });

  it('발행 대상 조회 조건(기본 설정·배치 크기)을 store에 넘긴다', async () => {
    await service.relay();

    expect(store.relayPending).toHaveBeenCalledWith(
      {
        ...DEFAULT_RELAY_SETTINGS,
        limit: 100,
        now: expect.any(Date) as Date,
      },
      expect.any(Function),
    );
  });

  describe('적체 이어서 비우기', () => {
    /** 배치마다 `size`건을 claim했다고 흉내 낸다. 큐가 비면 더 가져올 게 없다. */
    const claimBatches = (
      sizes: number[],
      afterBatch: () => void = () => undefined,
    ) => {
      const queue = [...sizes];
      store.relayPending.mockImplementation(
        async (
          _options: unknown,
          publish: (batch: SurveyAnswerSubmissionEntity[]) => Promise<{
            failures: unknown[];
          }>,
        ) => {
          const size = queue.shift() ?? 0;
          const batch = Array.from(
            { length: size },
            (_, index) => ({
              ...submission,
              id: `submission-${index}`,
              eventId: `event-${index}`,
            }),
          );
          const result = await publish(batch);
          afterBatch();
          return result.failures;
        },
      );
    };

    const serviceWithBudget = (drainBudgetMs: string) =>
      new SurveyAnswerRelayService(
        kafka as never,
        {
          get: vi.fn((key: string, fallback?: unknown) =>
            key === 'SURVEY_ANSWER_RELAY_DRAIN_BUDGET_MS'
              ? drainBudgetMs
              : fallback,
          ),
          getOrThrow: vi.fn().mockReturnValue('survey.answer.submit'),
        } as never,
        store as unknown as SurveyAnswerSubmissionStore,
        scheduler as unknown as SchedulerRegistry,
      );

    it('배치가 가득 차면 다음 주기를 기다리지 않고 이어서 처리한다', async () => {
      claimBatches([100, 100, 30]);

      await service.relay();

      expect(store.relayPending).toHaveBeenCalledTimes(3);
      expect(producer.sendBatch).toHaveBeenCalledTimes(3);
    });

    it('배치가 가득 차지 않으면 한 번으로 끝낸다', async () => {
      claimBatches([99]);

      await service.relay();

      expect(store.relayPending).toHaveBeenCalledTimes(1);
    });

    it('배치마다 `now`를 새로 만들어 넘긴다', async () => {
      claimBatches([100, 10]);

      await service.relay();

      const nows = store.relayPending.mock.calls.map(
        (call) => (call[0] as { now: Date }).now,
      );
      expect(nows).toHaveLength(2);
      expect(nows[0]).not.toBe(nows[1]);
    });

    it('발행이 실패하면 이어서 처리하지 않는다', async () => {
      claimBatches([100, 100]);
      producer.sendBatch.mockRejectedValue(new Error('broker unreachable'));

      await service.relay();

      expect(store.relayPending).toHaveBeenCalledTimes(1);
    });

    it('재시도해도 소용없는 실패만 있으면 멈추지 않고 이어서 처리한다', async () => {
      claimBatches([100, 100, 30]);
      const tooLarge = Object.assign(new Error('too large'), {
        retriable: false,
      });
      producer.sendBatch.mockRejectedValue(tooLarge);
      producer.send.mockRejectedValue(tooLarge);

      await service.relay();

      expect(store.relayPending).toHaveBeenCalledTimes(3);
    });

    it('이어서 처리하는 시간은 drainBudgetMs까지다', async () => {
      vi.useFakeTimers({ toFake: ['Date'] });
      try {
        claimBatches(
          Array.from({ length: 50 }, () => 100),
          () => {
            vi.setSystemTime(Date.now() + 600);
          },
        );

        await serviceWithBudget('1000').relay();

        // 600ms씩 쓰므로 두 번째 배치 뒤에 예산(1000ms)을 넘긴다.
        expect(store.relayPending).toHaveBeenCalledTimes(2);
      } finally {
        vi.useRealTimers();
      }
    });

    it('drainBudgetMs가 0이면 주기당 한 배치만 처리한다', async () => {
      claimBatches([100, 100, 100]);

      await serviceWithBudget('0').relay();

      expect(store.relayPending).toHaveBeenCalledTimes(1);
    });
  });
});
