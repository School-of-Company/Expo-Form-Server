import { randomUUID } from 'node:crypto';
import process from 'node:process';
import type { Server } from 'node:http';
import type { INestApplication } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import request from 'supertest';
import { DataSource } from 'typeorm';
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest';
import type { ExpoClient } from '../expo-client/expo-client.interface.js';
import { Occupation } from '../common/enums/occupation.enum.js';
import { ParticipationType } from '../common/enums/participation-type.enum.js';
import { namingStrategy } from '../database/database.config.js';
import { DeletedExpoStore } from '../deleted-expo/deleted-expo.store.js';
import { publicSurveyAnswerResponseSchema } from './dto/public-survey-answer.response.dto.js';
import { SurveyAnswerSubmissionEntity } from './entities/survey-answer-submission.entity.js';
import { SurveyDrawResultEntity } from './entities/survey-draw-result.entity.js';
import { SurveyGiftClaimEntity } from './entities/survey-gift-claim.entity.js';
import { SurveyGiftPinEntity } from './entities/survey-gift-pin.entity.js';
import { SurveyLotteryParticipantEntity } from './entities/survey-lottery-participant.entity.js';
import { SurveyPublicAnswerEntity } from './entities/survey-public-answer.entity.js';
import { SurveyEntity } from './entities/survey.entity.js';
import { SurveyDrawResultStore } from './survey-draw-result.store.js';
import { SurveyPublicAnswerStore } from './survey-public-answer.store.js';
import { SurveyPublicController } from './survey-public.controller.js';
import { SurveyPublicService } from './survey-public.service.js';
import { SurveyStore } from './survey.store.js';

const adminUrl = process.env.DATABASE_URL;
// 박람회 기능 설정(#302). 테스트가 바꾼 값은 afterEach에서 되돌린다.
const features = { survey: true, surveyLottery: true };
const featuresOn = {
  findFeatures: async () => ({ ...features }),
} as unknown as ExpoClient;

describe.skipIf(adminUrl === undefined)(
  '공개 설문 추첨 HTTP / PostgreSQL',
  () => {
    const dbName = `public_draw_${randomUUID().replaceAll('-', '')}`;
    let admin: DataSource;
    let dataSource: DataSource;
    let surveyStore: SurveyStore;
    let app: INestApplication<Server>;

    beforeAll(async () => {
      if (adminUrl === undefined) {
        throw new Error('DATABASE_URL is required');
      }

      admin = new DataSource({ type: 'postgres', url: adminUrl });
      await admin.initialize();
      await admin.query(`CREATE DATABASE "${dbName}"`);
      const url = new URL(adminUrl);
      url.pathname = `/${dbName}`;
      dataSource = new DataSource({
        type: 'postgres',
        url: url.href,
        namingStrategy,
        entities: [
          SurveyEntity,
          SurveyDrawResultEntity,
          SurveyPublicAnswerEntity,
          SurveyLotteryParticipantEntity,
          SurveyGiftPinEntity,
          SurveyGiftClaimEntity,
          // 응답 수 집계(`countAnswers`)가 접수 기록도 함께 센다.
          SurveyAnswerSubmissionEntity,
        ],
        synchronize: true,
      });
      await dataSource.initialize();
      surveyStore = new SurveyStore(
        dataSource.getRepository(SurveyEntity),
        dataSource,
        new DeletedExpoStore(),
      );
      const module = await Test.createTestingModule({
        controllers: [SurveyPublicController],
        providers: [
          {
            provide: SurveyPublicService,
            useValue: new SurveyPublicService(
              surveyStore,
              new SurveyPublicAnswerStore(dataSource),
              featuresOn,
            ),
          },
        ],
      }).compile();
      app = module.createNestApplication<INestApplication<Server>>();
      await app.init();
    });

    afterAll(async () => {
      await app?.close();
      await dataSource?.destroy();
      await admin?.query(`DROP DATABASE IF EXISTS "${dbName}" WITH (FORCE)`);
      await admin?.destroy();
    });

    async function seed(numbers = [1, 2, 3], enabled = true) {
      return dataSource.getRepository(SurveyEntity).save({
        expoId: randomUUID(),
        title: '공개 설문',
        informationText: '안내',
        participationType: ParticipationType.STANDARD,
        lotteryEnabled: enabled,
        lotteryNumbers: numbers,
        dynamicSurveys: [],
      });
    }

    async function submit(expoId: string, phoneNumber?: string) {
      const response = await request(app.getHttpServer())
        .post(`/surveys/answer/public/${expoId}`)
        .send({
          answers: {},
          occupation: Occupation.GENERAL,
          ...(phoneNumber !== undefined && {
            phoneNumber,
            personalInformationStatus: true,
          }),
        })
        .expect(200);
      const { won } = publicSurveyAnswerResponseSchema
        .strict()
        .parse(response.body);
      return { won };
    }

    it('동시에 같은 정규화 번호로 제출해도 순번은 하나만 소비하고 한 번만 당첨된다', async () => {
      const survey = await seed();

      const responses = await Promise.all([
        submit(survey.expoId, '010-1234-5678'),
        submit(survey.expoId, '010 1234 5678'),
        submit(survey.expoId, '01012345678'),
      ]);

      expect(responses).toEqual(
        expect.arrayContaining([{ won: true }, { won: false }, { won: false }]),
      );
      expect(responses.filter((response) => response.won)).toHaveLength(1);
      expect(
        await dataSource.getRepository(SurveyDrawResultEntity).countBy({
          surveyId: survey.id,
        }),
      ).toBe(1);
      expect(
        await dataSource.getRepository(SurveyPublicAnswerEntity).countBy({
          surveyId: survey.id,
        }),
      ).toBe(3);
      expect(
        await dataSource.getRepository(SurveyEntity).findOneByOrFail({
          id: survey.id,
        }),
      ).toMatchObject({ lotterySequence: 1 });
      // 응답 수는 설문 행 컬럼이 아니라 응답 행으로 센다(#137).
      expect(await surveyStore.countAnswers(survey.id)).toBe(3);
      expect(
        await dataSource.getRepository(SurveyLotteryParticipantEntity).countBy({
          surveyId: survey.id,
        }),
      ).toBe(1);
    });

    it('이미 당첨된 번호는 다시 제출해도 순번을 소비하지 않고 다음 번호가 다음 순번에 당첨된다', async () => {
      const survey = await seed();
      await dataSource.getRepository(SurveyDrawResultEntity).save({
        eventId: randomUUID(),
        surveyId: survey.id,
        drawNumber: 1,
        phoneNumber: '01012345678',
      });
      // 마이그레이션이 기존 당첨 번호를 참여 번호로 채운 상태
      await dataSource.getRepository(SurveyLotteryParticipantEntity).save({
        surveyId: survey.id,
        phoneNumber: '01012345678',
      });
      await dataSource.getRepository(SurveyEntity).update(survey.id, {
        lotterySequence: 1,
      });

      const duplicate = await submit(survey.expoId, '010-1234-5678');
      const next = await submit(survey.expoId, '01099998888');

      expect(duplicate).toEqual({ won: false });
      expect(next).toEqual({ won: true });
      expect(
        await dataSource.getRepository(SurveyDrawResultEntity).find({
          where: { surveyId: survey.id },
          order: { drawNumber: 'ASC' },
        }),
      ).toMatchObject([{ drawNumber: 1 }, { drawNumber: 2 }]);
    });

    it('당첨되지 않은 번호도 다시 제출하면 순번을 소비하지 않고 당첨되지 않는다', async () => {
      const survey = await seed([2]);

      const first = await submit(survey.expoId, '01012345678');
      const second = await submit(survey.expoId, '01012345678');
      const other = await submit(survey.expoId, '01099998888');

      expect([first, second, other]).toEqual([
        { won: false },
        { won: false },
        { won: true },
      ]);
      expect(
        await dataSource.getRepository(SurveyEntity).findOneByOrFail({
          id: survey.id,
        }),
      ).toMatchObject({ lotterySequence: 2 });
      // 응답 수는 설문 행 컬럼이 아니라 응답 행으로 센다(#137).
      expect(await surveyStore.countAnswers(survey.id)).toBe(3);
    });

    it('같은 번호도 다른 설문에서는 당첨된다', async () => {
      const first = await seed();
      const second = await seed();

      const responses = await Promise.all([
        submit(first.expoId, '01012345678'),
        submit(second.expoId, '01012345678'),
      ]);

      expect(responses).toEqual([{ won: true }, { won: true }]);
    });

    it('번호 없는 응답은 당첨되지 않고 순번도 소비하지 않는다', async () => {
      const survey = await seed();

      const responses = await Promise.all([
        submit(survey.expoId),
        submit(survey.expoId),
      ]);
      const withPhone = await submit(survey.expoId, '01012345678');

      expect(responses).toEqual([{ won: false }, { won: false }]);
      expect(withPhone).toEqual({ won: true });
      expect(
        await dataSource.getRepository(SurveyEntity).findOneByOrFail({
          id: survey.id,
        }),
      ).toMatchObject({ lotterySequence: 1 });
      // 응답 수는 설문 행 컬럼이 아니라 응답 행으로 센다(#137).
      expect(await surveyStore.countAnswers(survey.id)).toBe(3);
    });

    describe('박람회 기능 설정(#302)', () => {
      afterEach(() => {
        features.survey = true;
        features.surveyLottery = true;
      });

      it('설문이 꺼져 있으면 409이고 응답·순번·수령 기록을 남기지 않는다', async () => {
        const survey = await seed([1]);
        features.survey = false;

        const response = await request(app.getHttpServer())
          .post(`/surveys/answer/public/${survey.expoId}`)
          .send({
            answers: {},
            occupation: Occupation.GENERAL,
            phoneNumber: '01012345678',
            personalInformationStatus: true,
          })
          .expect(409);

        expect(response.body).toMatchObject({
          code: 'FEATURE_DISABLED',
        });
        expect(
          await dataSource.getRepository(SurveyEntity).findOneByOrFail({
            id: survey.id,
          }),
        ).toMatchObject({ lotterySequence: 0 });
        // 응답 수는 설문 행 컬럼이 아니라 응답 행으로 센다(#137).
        expect(await surveyStore.countAnswers(survey.id)).toBe(0);
        expect(
          await dataSource
            .getRepository(SurveyLotteryParticipantEntity)
            .countBy({ surveyId: survey.id }),
        ).toBe(0);
      });

      it('추첨만 꺼져 있으면 응답은 받되 순번을 쓰지 않고, 다시 켜면 순번이 이어져 당첨된다', async () => {
        const survey = await seed([1]);
        features.surveyLottery = false;

        const off = await submit(survey.expoId, '01011112222');

        expect(off).toEqual({ won: false });
        expect(
          await dataSource.getRepository(SurveyEntity).findOneByOrFail({
            id: survey.id,
          }),
        ).toMatchObject({ lotterySequence: 0 });
        // 응답 수는 설문 행 컬럼이 아니라 응답 행으로 센다(#137).
        expect(await surveyStore.countAnswers(survey.id)).toBe(1);

        features.surveyLottery = true;
        const on = await submit(survey.expoId, '01033334444');

        expect(on).toEqual({ won: true });
        expect(
          await dataSource.getRepository(SurveyEntity).findOneByOrFail({
            id: survey.id,
          }),
        ).toMatchObject({ lotterySequence: 1 });
        // 응답 수는 설문 행 컬럼이 아니라 응답 행으로 센다(#137).
        expect(await surveyStore.countAnswers(survey.id)).toBe(2);
      });
    });

    it('추첨이 꺼져 있으면 당첨되지 않고 순번도 소비하지 않는다', async () => {
      const survey = await seed([1], false);

      const response = await submit(survey.expoId, '01012345678');

      expect(response).toEqual({ won: false });
      expect(
        await dataSource.getRepository(SurveyEntity).findOneByOrFail({
          id: survey.id,
        }),
      ).toMatchObject({ lotterySequence: 0 });
      // 응답 수는 설문 행 컬럼이 아니라 응답 행으로 센다(#137).
      expect(await surveyStore.countAnswers(survey.id)).toBe(1);
      expect(
        await dataSource.getRepository(SurveyLotteryParticipantEntity).countBy({
          surveyId: survey.id,
        }),
      ).toBe(0);
    });

    it('보관 기간 정리는 당첨 번호와 함께 추첨 참여 번호도 지운다', async () => {
      const survey = await seed([1]);
      await submit(survey.expoId, '01012345678');
      await submit(survey.expoId, '01099998888');
      const drawStore = new SurveyDrawResultStore(
        dataSource.getRepository(SurveyDrawResultEntity),
        dataSource,
      );

      expect(await drawStore.findExpoIdsWithPhoneNumbers()).toContain(
        survey.expoId,
      );
      await dataSource
        .getRepository(SurveyDrawResultEntity)
        .update({ surveyId: survey.id }, { publishedAt: new Date() });
      expect(await drawStore.clearPhoneNumbers(survey.expoId, 100)).toBe(3);
      expect(
        await dataSource.getRepository(SurveyLotteryParticipantEntity).countBy({
          surveyId: survey.id,
        }),
      ).toBe(0);
      expect(
        await dataSource.getRepository(SurveyDrawResultEntity).findOneByOrFail({
          surveyId: survey.id,
        }),
      ).toMatchObject({ drawNumber: 1, phoneNumber: null });
      expect(await drawStore.findExpoIdsWithPhoneNumbers()).not.toContain(
        survey.expoId,
      );
    });

    it('보관 기간 정리는 아직 문자를 보내는 중인 당첨 번호를 남기고, 포기한 번호는 지운다', async () => {
      const survey = await seed([1]);
      await submit(survey.expoId, '01012345678');
      const drawStore = new SurveyDrawResultStore(
        dataSource.getRepository(SurveyDrawResultEntity),
        dataSource,
      );
      const results = dataSource.getRepository(SurveyDrawResultEntity);

      expect(await drawStore.clearPhoneNumbers(survey.expoId, 100)).toBe(1);
      expect(
        await results.findOneByOrFail({ surveyId: survey.id }),
      ).toMatchObject({ phoneNumber: '01012345678' });

      await results.update({ surveyId: survey.id }, { retryCount: 100 });
      expect(await drawStore.clearPhoneNumbers(survey.expoId, 100)).toBe(1);
      expect(
        await results.findOneByOrFail({ surveyId: survey.id }),
      ).toMatchObject({ phoneNumber: null });
    });

    it('당첨 없이 참여 번호만 남은 박람회도 정리 대상이다', async () => {
      const survey = await seed([5]);
      await submit(survey.expoId, '01012345678');
      const drawStore = new SurveyDrawResultStore(
        dataSource.getRepository(SurveyDrawResultEntity),
        dataSource,
      );

      expect(await drawStore.findExpoIdsWithPhoneNumbers()).toContain(
        survey.expoId,
      );
    });
  },
);
