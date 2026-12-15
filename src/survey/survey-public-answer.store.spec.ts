import { describe, expect, it, vi } from 'vitest';
import { Occupation } from '../common/enums/occupation.enum.js';
import { SurveyPublicAnswerStore } from './survey-public-answer.store.js';

function setup(lottery: {
  sequence: number;
  numbers: number[];
  alreadyJoined?: boolean;
}) {
  const manager = {
    query: vi.fn(async (sql: string, _params?: unknown[]) => {
      if (sql.includes('survey_lottery_participant')) {
        // eslint-disable-next-line @typescript-eslint/naming-convention -- RETURNING 컬럼 이름 그대로
        return lottery.alreadyJoined === true ? [] : [{ survey_id: 's' }];
      }

      return sql.startsWith('SELECT')
        ? [
            {
              /* eslint-disable @typescript-eslint/naming-convention -- DB 컬럼 이름 그대로 흉내 낸다 */
              lottery_enabled: true,
              lottery_numbers: lottery.numbers,
              lottery_sequence: lottery.sequence,
              /* eslint-enable @typescript-eslint/naming-convention */
            },
          ]
        : [];
    }),
    insert: vi.fn().mockResolvedValue(undefined),
  };
  const dataSource = {
    transaction: vi.fn((work: (m: typeof manager) => unknown) => work(manager)),
  };
  const store = new SurveyPublicAnswerStore(dataSource as never);

  return { manager, store };
}

const sqlOf = (manager: ReturnType<typeof setup>['manager']) =>
  manager.query.mock.calls.map(([sql]) => sql);

/** 설문 행을 바꾸는 UPDATE 호출. 응답 수는 응답 행으로 세므로 순번을 소비할 때만 한 번 나온다(#137). */
const surveyUpdates = (manager: ReturnType<typeof setup>['manager']) =>
  manager.query.mock.calls.filter(([sql]) => sql.startsWith('UPDATE survey'));

describe('SurveyPublicAnswerStore.create', () => {
  it('번호 없는 응답은 당첨 순번이어도 당첨되지 않고 순번을 소비하지 않는다', async () => {
    const { manager, store } = setup({ sequence: 0, numbers: [1] });

    const outcome = await store.create('s', {}, Occupation.GENERAL, null);

    expect(outcome).toEqual({ won: false, drawNumber: null });
    expect(surveyUpdates(manager)).toHaveLength(0);
    // 추첨에 들어가지 않는 응답은 서로 막지 않는 잠금으로 설문 행만 확인한다(#137).
    expect(sqlOf(manager)[0]).toContain('FOR KEY SHARE');
    expect(manager.insert.mock.calls[0][1]).toMatchObject({
      countedInTotal: false,
    });
    expect(
      sqlOf(manager).some(
        (sql) =>
          sql.includes('survey_draw_result') ||
          sql.includes('survey_lottery_participant'),
      ),
    ).toBe(false);
  });

  it('번호가 있는 응답은 순번을 소비하고 당첨 순번이면 당첨 기록을 남긴다', async () => {
    const { manager, store } = setup({ sequence: 0, numbers: [1] });

    const outcome = await store.create(
      's',
      {},
      Occupation.GENERAL,
      '01012345678',
    );

    expect(outcome).toEqual({ won: true, drawNumber: 1 });
    // 순번만 설문 행 UPDATE 한 번으로 늘린다. 순번이 겹치지 않게 설문 행을 줄 세우는 잠금으로 잡는다.
    expect(sqlOf(manager)[0]).toContain('FOR NO KEY UPDATE');
    expect(surveyUpdates(manager)).toHaveLength(1);
    const [updateSql, params] = surveyUpdates(manager)[0];
    expect(updateSql).not.toContain('total_answers');
    expect(updateSql).toContain('lottery_sequence = lottery_sequence + 1');
    expect(params).toEqual(['s']);
    expect(manager.insert).toHaveBeenCalledOnce();
    expect(
      sqlOf(manager).some((sql) => sql.includes('survey_draw_result')),
    ).toBe(true);
  });

  it('같은 설문에서 이미 참여한 번호는 순번을 소비하지 않고 당첨되지 않는다', async () => {
    const { manager, store } = setup({
      sequence: 0,
      numbers: [1],
      alreadyJoined: true,
    });

    const outcome = await store.create(
      's',
      {},
      Occupation.GENERAL,
      '01012345678',
    );

    expect(outcome).toEqual({ won: false, drawNumber: null });
    expect(surveyUpdates(manager)).toHaveLength(0);
    expect(
      sqlOf(manager).some((sql) => sql.includes('survey_draw_result')),
    ).toBe(false);
  });

  it('추첨이 꺼진 설문은 번호가 있어도 순번을 쓰지 않고 설문 행을 바꾸지 않는다', async () => {
    const { manager, store } = setup({ sequence: 4, numbers: [5] });
    manager.query.mockImplementation(
      async (sql: string, _params?: unknown[]) =>
        sql.startsWith('SELECT')
          ? [
              {
                /* eslint-disable @typescript-eslint/naming-convention -- DB 컬럼 이름 */
                lottery_enabled: false,
                lottery_numbers: [5],
                lottery_sequence: 4,
                /* eslint-enable @typescript-eslint/naming-convention */
              },
            ]
          : [],
    );

    const outcome = await store.create(
      's',
      {},
      Occupation.GENERAL,
      '01012345678',
    );

    expect(outcome).toEqual({ won: false, drawNumber: null });
    expect(surveyUpdates(manager)).toHaveLength(0);
  });
});
