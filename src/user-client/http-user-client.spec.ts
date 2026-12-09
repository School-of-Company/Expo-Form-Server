import {
  afterEach,
  beforeEach,
  describe,
  expect,
  it,
  vi,
  type Mock,
} from 'vitest';
import { ParticipationType } from '../common/enums/participation-type.enum.js';
import {
  ExternalServiceUnavailableException,
  ParticipantAmbiguousException,
  ParticipantSessionException,
} from '../common/exceptions/domain.exception.js';
import { HttpUserClient } from './http-user-client.js';

const token = 'x'.repeat(32);
const input = {
  expoId: '11111111-1111-1111-1111-111111111111',
  phoneNumber: '01012345678',
  participationType: ParticipationType.STANDARD,
};

function jsonResponse(status: number, body?: unknown): Response {
  return new Response(body === undefined ? null : JSON.stringify(body), {
    status,
    headers: { 'Content-Type': 'application/json' },
  });
}

describe('HttpUserClient', () => {
  let fetchMock: Mock;
  let client: HttpUserClient;

  beforeEach(() => {
    fetchMock = vi.fn();
    vi.stubGlobal('fetch', fetchMock);
    client = new HttpUserClient({
      baseUrl: 'http://user-server',
      internalToken: token,
    });
  });

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it('내부 토큰을 헤더에 싣고 전화번호는 URL이 아니라 바디로 보낸다', async () => {
    fetchMock.mockResolvedValue(
      jsonResponse(200, {
        participantId: 42,
        participationType: ParticipationType.STANDARD,
      }),
    );

    await client.findParticipant(input);

    const [url, init] = fetchMock.mock.calls[0] as [string, RequestInit];
    expect(url).toBe('http://user-server/internal/participants/resolve');
    expect(url).not.toContain(input.phoneNumber);
    expect(init.method).toBe('POST');
    expect(init.headers).toMatchObject({ 'X-Internal-Token': token });
    expect(JSON.parse(init.body as string)).toEqual(input);
  });

  it('찾으면 응답자 정보를 돌려준다', async () => {
    fetchMock.mockResolvedValue(
      jsonResponse(200, {
        participantId: 42,
        participationType: ParticipationType.STANDARD,
      }),
    );

    await expect(client.findParticipant(input)).resolves.toEqual({
      participantId: 42,
      participationType: ParticipationType.STANDARD,
    });
  });

  it('404는 응답자 없음(null)이다', async () => {
    fetchMock.mockResolvedValue(jsonResponse(404));

    await expect(client.findParticipant(input)).resolves.toBeNull();
  });

  it.each([
    ['401(토큰 불일치)', () => jsonResponse(401)],
    ['500', () => jsonResponse(500)],
    ['계약과 다른 응답 모양', () => jsonResponse(200, { id: 'x' })],
  ])('%s는 없음이 아니라 서비스 장애로 던진다', async (_label, response) => {
    fetchMock.mockResolvedValue(response());

    await expect(client.findParticipant(input)).rejects.toThrow(
      ExternalServiceUnavailableException,
    );
  });

  it('409(같은 번호가 여러 표기로 저장돼 특정 불가)는 재시도 안내가 아니라 별도 충돌로 던진다', async () => {
    fetchMock.mockResolvedValue(jsonResponse(409));

    await expect(client.findParticipant(input)).rejects.toThrow(
      ParticipantAmbiguousException,
    );
  });

  it('연결 실패·타임아웃도 서비스 장애로 던진다', async () => {
    fetchMock.mockRejectedValue(new TypeError('fetch failed'));

    await expect(client.findParticipant(input)).rejects.toThrow(
      ExternalServiceUnavailableException,
    );
  });

  describe('resolveParticipantSession', () => {
    const sessionInput = { expoId: input.expoId, sessionId: 'sid' };
    const later = (ms: number) =>
      new Date(Date.now() + ms).toISOString().slice(0, 19);

    it('세션 ID는 바디로 보내고 검증된 전화번호를 돌려준다', async () => {
      fetchMock.mockResolvedValue(
        jsonResponse(200, {
          expoId: input.expoId,
          phoneNumber: '01012345678',
          expiresAt: later(60_000),
        }),
      );

      await expect(
        client.resolveParticipantSession(sessionInput),
      ).resolves.toBe('01012345678');
      const [url, init] = fetchMock.mock.calls[0] as [string, RequestInit];
      expect(url).toBe(
        'http://user-server/internal/participant-sessions/resolve',
      );
      expect(JSON.parse(init.body as string)).toEqual(sessionInput);
    });

    it.each(['SESSION_REQUIRED', 'SESSION_EXPIRED'])(
      '401 %s는 같은 코드의 세션 예외(401)로 던진다',
      async (code) => {
        fetchMock.mockResolvedValue(jsonResponse(401, { code }));

        await expect(
          client.resolveParticipantSession(sessionInput),
        ).rejects.toMatchObject({
          constructor: ParticipantSessionException,
          errorCode: code,
        });
      },
    );

    it.each([
      ['코드 없는 401(내부 토큰 불일치 등)', () => jsonResponse(401, {})],
      [
        '다른 행사의 세션 응답',
        () =>
          jsonResponse(200, {
            expoId: '22222222-2222-2222-2222-222222222222',
            phoneNumber: '01012345678',
            expiresAt: later(60_000),
          }),
      ],
      ['404(라우트 없음)', () => jsonResponse(404)],
    ])('%s는 세션 문제가 아니라 서비스 장애로 던진다', async (_l, response) => {
      fetchMock.mockResolvedValue(response());

      await expect(
        client.resolveParticipantSession(sessionInput),
      ).rejects.toThrow(ExternalServiceUnavailableException);
    });

    it('응답의 만료 시각이 이미 지났으면 SESSION_EXPIRED', async () => {
      fetchMock.mockResolvedValue(
        jsonResponse(200, {
          expoId: input.expoId,
          phoneNumber: '01012345678',
          expiresAt: later(-1000),
        }),
      );

      await expect(
        client.resolveParticipantSession(sessionInput),
      ).rejects.toMatchObject({ errorCode: 'SESSION_EXPIRED' });
    });
  });

  describe('findSurveyAnswerResult', () => {
    const eventId = '3f1c2a4e-8b7d-4c1e-9a2b-5d6e7f8a9b0c';

    it('eventId를 경로에 실은 GET으로 처리 결과를 돌려준다(사유가 없으면 null)', async () => {
      fetchMock.mockResolvedValue(
        jsonResponse(200, { eventId, status: 'STORED' }),
      );

      await expect(client.findSurveyAnswerResult(eventId)).resolves.toEqual({
        status: 'STORED',
        reason: null,
      });
      const [url, init] = fetchMock.mock.calls[0] as [string, RequestInit];
      expect(url).toBe(
        `http://user-server/internal/survey-answer-events/${eventId}`,
      );
      // 바디 없는 GET이고 내부 토큰 헤더만 싣는다
      expect(init.method).toBeUndefined();
      expect(init.body).toBeUndefined();
      expect(init.headers).toMatchObject({ 'X-Internal-Token': token });
    });

    it('거절 사유를 그대로 돌려준다', async () => {
      fetchMock.mockResolvedValue(
        jsonResponse(200, { status: 'REJECTED', reason: '응답자 없음' }),
      );

      await expect(client.findSurveyAnswerResult(eventId)).resolves.toEqual({
        status: 'REJECTED',
        reason: '응답자 없음',
      });
    });

    it('404(처리한 적 없음)는 null이다', async () => {
      fetchMock.mockResolvedValue(jsonResponse(404));

      await expect(client.findSurveyAnswerResult(eventId)).resolves.toBeNull();
    });

    it('409는 응답자 특정 불가가 아니라 서비스 장애로 던진다', async () => {
      fetchMock.mockResolvedValue(jsonResponse(409));

      await expect(client.findSurveyAnswerResult(eventId)).rejects.toThrow(
        ExternalServiceUnavailableException,
      );
    });

    it('알 수 없는 상태값은 서비스 장애로 던진다', async () => {
      fetchMock.mockResolvedValue(jsonResponse(200, { status: 'PENDING' }));

      await expect(client.findSurveyAnswerResult(eventId)).rejects.toThrow(
        ExternalServiceUnavailableException,
      );
    });
  });

  describe('countRegisteredParticipants', () => {
    const expoId = '11111111-1111-1111-1111-111111111111';

    it('박람회 id를 경로에 실은 GET에 내부 토큰을 싣고 등록 참가자 수를 돌려준다', async () => {
      fetchMock.mockResolvedValue(
        jsonResponse(200, { registeredParticipantCount: 3 }),
      );

      await expect(client.countRegisteredParticipants(expoId)).resolves.toBe(3);

      const [url, init] = fetchMock.mock.calls[0] as [string, RequestInit];
      expect(url).toBe(
        `http://user-server/internal/expos/${expoId}/participant-stats`,
      );
      expect(init.method ?? 'GET').toBe('GET');
      expect(init.headers).toMatchObject({ 'X-Internal-Token': token });
    });

    it.each([
      ['404(계약에 없음)', () => jsonResponse(404)],
      ['5xx', () => jsonResponse(503)],
      [
        '계약과 다른 응답',
        () => jsonResponse(200, { registeredParticipantCount: -1 }),
      ],
    ])('%s는 서비스 장애(503)로 던진다', async (_name, response) => {
      fetchMock.mockImplementation(async () => response());

      await expect(client.countRegisteredParticipants(expoId)).rejects.toThrow(
        ExternalServiceUnavailableException,
      );
    });

    it('연결 실패·타임아웃은 서비스 장애(503)로 던진다', async () => {
      fetchMock.mockRejectedValue(new TypeError('fetch failed'));

      await expect(client.countRegisteredParticipants(expoId)).rejects.toThrow(
        ExternalServiceUnavailableException,
      );
    });
  });
});
