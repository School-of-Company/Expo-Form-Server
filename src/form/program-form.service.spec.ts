import { QueryFailedError } from 'typeorm';
import { beforeEach, describe, expect, it, vi, type Mock } from 'vitest';
import { DynamicFormFieldType } from '../common/enums/dynamic-form-field-type.enum.js';
import { ParticipationType } from '../common/enums/participation-type.enum.js';
import {
  ExpoNotFoundException,
  ExternalServiceUnavailableException,
  FormNotFoundException,
  FormVersionConflictException,
  ProgramFormGuardianPolicyInUseException,
  ProgramFormProtectionPendingException,
  ProgramFormTitleDuplicatedException,
} from '../common/exceptions/domain.exception.js';
import type { UserClient } from '../user-client/user-client.interface.js';
import {
  CreateProgramFormRequestDto,
  UpdateProgramFormRequestDto,
} from './dto/program-form.request.dto.js';
import { DynamicFormType } from './entities/dynamic-form-type.enum.js';
import { programFormResponseSchema } from './dto/program-form.response.dto.js';
import { FormPurpose } from './entities/form-purpose.enum.js';
import { FormEntity } from './entities/form.entity.js';
import { FormService } from './form.service.js';
import { FormStore } from './form.store.js';

const expoId = '11111111-1111-4111-8111-111111111111';
const formId = '22222222-2222-4222-8222-222222222222';

const createDto = {
  title: 'AI 체험 프로그램',
  informationText: '안내문',
  participantType: ParticipationType.STANDARD,
  startDate: new Date('2026-01-01T00:00:00Z'),
  endDate: new Date('2026-01-31T00:00:00Z'),
  dynamicForm: [
    {
      title: '희망 시간대',
      formType: DynamicFormFieldType.SENTENCE,
      requiredStatus: true,
      jsonData: {},
      otherJson: null,
      dynamicFormType: DynamicFormType.DEFAULT,
    },
  ],
} satisfies CreateProgramFormRequestDto;

const updateDto = {
  ...createDto,
  title: '수정한 제목',
  expectedVersion: 3,
} satisfies UpdateProgramFormRequestDto;

const existingForm = () =>
  ({
    id: formId,
    expoId,
    version: 3,
    purpose: FormPurpose.PROGRAM,
    title: 'AI 체험 프로그램',
    informationText: '안내문',
    participationType: ParticipationType.STANDARD,
    applicationType: null,
    startDate: new Date('2026-01-01T00:00:00Z'),
    endDate: new Date('2026-01-31T00:00:00Z'),
    dynamicForms: [
      {
        id: 7,
        title: '희망 시간대',
        formType: DynamicFormFieldType.SENTENCE,
        requiredStatus: true,
        jsonData: {},
        otherJson: null,
        dynamicFormType: DynamicFormType.DEFAULT,
      },
    ],
  }) as unknown as FormEntity;

const uniqueViolation = () =>
  new QueryFailedError('INSERT ...', undefined, {
    name: 'error',
    message: 'duplicate key value violates unique constraint',
    code: '23505',
  } as Error);

describe('FormService 프로그램용 폼', () => {
  let formStore: {
    save: Mock;
    findProgramById: Mock;
    findProgramsByExpoId: Mock;
    updateProgramWithFields: Mock;
  };
  let expoClient: {
    exists: Mock;
    findPeriod: Mock;
    reserveProgramFormUpdate: Mock;
    releaseProgramFormChange: Mock;
    findFeatures: Mock;
  };
  let service: FormService;

  beforeEach(() => {
    formStore = {
      save: vi.fn(),
      findProgramById: vi.fn(),
      findProgramsByExpoId: vi.fn(),
      updateProgramWithFields: vi.fn(),
    };
    expoClient = {
      exists: vi.fn().mockResolvedValue(true),
      findPeriod: vi.fn(),
      reserveProgramFormUpdate: vi.fn().mockResolvedValue(undefined),
      releaseProgramFormChange: vi.fn().mockResolvedValue(undefined),
      findFeatures: vi.fn(),
    };
    service = new FormService(
      formStore as unknown as FormStore,
      expoClient,
      {} as unknown as UserClient,
    );
  });

  describe('createProgram', () => {
    it('박람회가 없으면 거부하고 저장하지 않는다', async () => {
      expoClient.exists.mockResolvedValue(false);

      await expect(service.createProgram(expoId, createDto)).rejects.toThrow(
        ExpoNotFoundException,
      );
      expect(formStore.save).not.toHaveBeenCalled();
    });

    it('프로그램용으로, 신청 방식 없이 필드와 함께 저장하고 id와 version을 돌려준다', async () => {
      formStore.save.mockImplementation(async (form: FormEntity) =>
        Object.assign(form, { id: formId, version: 1 }),
      );

      await expect(service.createProgram(expoId, createDto)).resolves.toEqual({
        id: formId,
        version: 1,
      });

      const [saved, fields] = formStore.save.mock.calls[0] as [
        FormEntity,
        unknown[],
      ];
      expect(saved.purpose).toBe(FormPurpose.PROGRAM);
      expect(saved.applicationType).toBeNull();
      expect(saved.participationType).toBe(ParticipationType.STANDARD);
      expect(saved.expoId).toBe(expoId);
      expect(fields).toHaveLength(1);
    });

    it('참여자군 없이도(null) 저장한다', async () => {
      formStore.save.mockImplementation(async (form: FormEntity) =>
        Object.assign(form, { id: formId, version: 1 }),
      );

      await service.createProgram(expoId, {
        ...createDto,
        participantType: null,
      });

      const [saved] = formStore.save.mock.calls[0] as [FormEntity];
      expect(saved.participationType).toBeNull();
      expect(saved.purpose).toBe(FormPurpose.PROGRAM);
    });

    it('같은 박람회에 같은 제목이 있어 유니크 제약에 걸리면 409로 변환한다', async () => {
      formStore.save.mockRejectedValue(uniqueViolation());

      await expect(service.createProgram(expoId, createDto)).rejects.toThrow(
        ProgramFormTitleDuplicatedException,
      );
    });

    it('유니크 제약 위반이 아닌 저장 에러는 그대로 전파한다', async () => {
      formStore.save.mockRejectedValue(new Error('connection lost'));

      await expect(service.createProgram(expoId, createDto)).rejects.toThrow(
        'connection lost',
      );
    });
  });

  describe('findProgramsByExpo', () => {
    it('문항 없이 목록 항목 필드만 담아 돌려준다', async () => {
      formStore.findProgramsByExpoId.mockResolvedValue([existingForm()]);

      const list = await service.findProgramsByExpo(expoId);

      expect(formStore.findProgramsByExpoId).toHaveBeenCalledWith(expoId);
      expect(list).toHaveLength(1);
      expect(Object.keys(list[0]).toSorted()).toEqual([
        'endDate',
        'id',
        'participantType',
        'startDate',
        'title',
        'version',
      ]);
      expect(list[0]).toMatchObject({ id: formId, version: 3 });
    });

    it('폼이 없으면 빈 배열을 돌려준다', async () => {
      formStore.findProgramsByExpoId.mockResolvedValue([]);

      await expect(service.findProgramsByExpo(expoId)).resolves.toEqual([]);
    });
  });

  describe('findProgram', () => {
    it('없으면 예외를 던진다(등록용 폼의 id도 없는 것으로 본다)', async () => {
      formStore.findProgramById.mockResolvedValue(null);

      await expect(service.findProgram(formId)).rejects.toThrow(
        FormNotFoundException,
      );
    });

    it('version을 담고 신청 방식 없이 응답으로 변환한다', async () => {
      formStore.findProgramById.mockResolvedValue(existingForm());

      const response = await service.findProgram(formId);

      expect(response).toMatchObject({
        id: formId,
        expoId,
        purpose: FormPurpose.PROGRAM,
        version: 3,
        participantType: ParticipationType.STANDARD,
      });
      expect(response).not.toHaveProperty('applicationType');

      // 박람회 서비스가 응답을 읽는 계약: purpose는 필수이고 'PROGRAM'이어야 한다
      expect(programFormResponseSchema.safeParse(response).success).toBe(true);
      expect(
        programFormResponseSchema.safeParse({
          ...response,
          purpose: FormPurpose.REGISTRATION,
        }).success,
      ).toBe(false);
      expect(response.dynamicForm).toEqual([
        {
          id: 7,
          title: '희망 시간대',
          formType: DynamicFormFieldType.SENTENCE,
          requiredStatus: true,
          jsonData: {},
          otherJson: null,
          dynamicFormType: DynamicFormType.DEFAULT,
        },
      ]);
    });
  });

  describe('findProgram 참여자군', () => {
    it('참여자군이 없는 폼(null)도 응답 계약을 지킨다', async () => {
      formStore.findProgramById.mockResolvedValue({
        ...existingForm(),
        participationType: null,
      });

      const response = await service.findProgram(formId);

      expect(response.participantType).toBeNull();
      expect(programFormResponseSchema.safeParse(response).success).toBe(true);
    });
  });

  describe('updateProgram', () => {
    it('폼이 없으면 예외를 던진다', async () => {
      formStore.findProgramById.mockResolvedValue(null);

      await expect(service.updateProgram(formId, updateDto)).rejects.toThrow(
        FormNotFoundException,
      );
      expect(formStore.updateProgramWithFields).not.toHaveBeenCalled();
    });

    it('expectedVersion과 새 필드를 저장소에 넘기고 새 version을 돌려준다', async () => {
      formStore.findProgramById.mockResolvedValue(existingForm());
      formStore.updateProgramWithFields.mockResolvedValue({
        status: 'UPDATED',
        version: 4,
      });

      await expect(service.updateProgram(formId, updateDto)).resolves.toEqual({
        id: formId,
        version: 4,
      });

      const [form, expectedVersion, fields] = formStore.updateProgramWithFields
        .mock.calls[0] as [FormEntity, number, unknown[]];
      expect(form.title).toBe('수정한 제목');
      expect(expectedVersion).toBe(3);
      expect(fields).toHaveLength(1);
    });

    it('버전이 다르면 409로 거절한다', async () => {
      formStore.findProgramById.mockResolvedValue(existingForm());
      formStore.updateProgramWithFields.mockResolvedValue({
        status: 'CONFLICT',
      });

      await expect(service.updateProgram(formId, updateDto)).rejects.toThrow(
        FormVersionConflictException,
      );
    });

    it('잠근 뒤 읽은 현재 기간보다 줄었으면 거절한다', async () => {
      formStore.findProgramById.mockResolvedValue(existingForm());
      formStore.updateProgramWithFields.mockResolvedValue({
        status: 'PERIOD_SHRUNK',
      });

      await expect(service.updateProgram(formId, updateDto)).rejects.toThrow(
        ProgramFormProtectionPendingException,
      );
    });

    it('수정하는 사이 폼이 삭제됐으면 404로 거절한다', async () => {
      formStore.findProgramById.mockResolvedValue(existingForm());
      formStore.updateProgramWithFields.mockResolvedValue({
        status: 'NOT_FOUND',
      });

      await expect(service.updateProgram(formId, updateDto)).rejects.toThrow(
        FormNotFoundException,
      );
    });

    it.each([
      ['시작일을 늦추면', { startDate: new Date('2026-01-05T00:00:00Z') }],
      ['종료일을 앞당기면', { endDate: new Date('2026-01-20T00:00:00Z') }],
    ])(
      '적용 기간을 줄이는 수정(%s)은 저장소를 부르지 않고 거절한다',
      async (_label, period) => {
        formStore.findProgramById.mockResolvedValue(existingForm());

        await expect(
          service.updateProgram(formId, { ...updateDto, ...period }),
        ).rejects.toThrow(ProgramFormProtectionPendingException);
        expect(formStore.updateProgramWithFields).not.toHaveBeenCalled();
      },
    );

    it.each([
      ['기간이 그대로인 수정', {}],
      [
        '기간을 늘리는 수정',
        {
          startDate: new Date('2025-12-01T00:00:00Z'),
          endDate: new Date('2026-02-28T00:00:00Z'),
        },
      ],
    ])('%s은 허용한다', async (_label, period) => {
      formStore.findProgramById.mockResolvedValue(existingForm());
      formStore.updateProgramWithFields.mockResolvedValue({
        status: 'UPDATED',
        version: 4,
      });

      await expect(
        service.updateProgram(formId, { ...updateDto, ...period }),
      ).resolves.toEqual({ id: formId, version: 4 });
    });

    it('바꾼 제목이 다른 프로그램용 폼과 겹치면 409로 변환한다', async () => {
      formStore.findProgramById.mockResolvedValue(existingForm());
      formStore.updateProgramWithFields.mockRejectedValue(uniqueViolation());

      await expect(service.updateProgram(formId, updateDto)).rejects.toThrow(
        ProgramFormTitleDuplicatedException,
      );
    });

    it('보호자 동반 정책이 참조하지 않는 폼은 수정을 예약한 뒤 저장하고 예약을 푼다', async () => {
      formStore.findProgramById.mockResolvedValue(existingForm());
      formStore.updateProgramWithFields.mockResolvedValue({
        status: 'UPDATED',
        version: 4,
      });

      await expect(service.updateProgram(formId, updateDto)).resolves.toEqual({
        id: formId,
        version: 4,
      });

      const [reservedFormId, changeId] = expoClient.reserveProgramFormUpdate
        .mock.calls[0] as [string, string];
      expect(reservedFormId).toBe(formId);
      expect(
        expoClient.reserveProgramFormUpdate.mock.invocationCallOrder[0],
      ).toBeLessThan(
        formStore.updateProgramWithFields.mock.invocationCallOrder[0],
      );
      expect(expoClient.releaseProgramFormChange).toHaveBeenCalledWith(
        formId,
        changeId,
      );
    });

    it.each([
      [
        '보호자 동반 정책이 참조하면(409)',
        new ProgramFormGuardianPolicyInUseException(),
      ],
      [
        '박람회 서비스에 확인하지 못하면(503)',
        new ExternalServiceUnavailableException(),
      ],
    ])('%s 저장하지 않고 거절한다', async (_label, error) => {
      formStore.findProgramById.mockResolvedValue(existingForm());
      expoClient.reserveProgramFormUpdate.mockRejectedValue(error);

      await expect(service.updateProgram(formId, updateDto)).rejects.toBe(
        error,
      );
      expect(formStore.updateProgramWithFields).not.toHaveBeenCalled();
      // 응답을 못 받았어도 예약이 남았을 수 있으니 푼다.
      expect(expoClient.releaseProgramFormChange).toHaveBeenCalledOnce();
    });

    it('저장이 실패해도 예약을 푼다', async () => {
      formStore.findProgramById.mockResolvedValue(existingForm());
      formStore.updateProgramWithFields.mockRejectedValue(uniqueViolation());

      await expect(service.updateProgram(formId, updateDto)).rejects.toThrow(
        ProgramFormTitleDuplicatedException,
      );
      expect(expoClient.releaseProgramFormChange).toHaveBeenCalledOnce();
    });
  });

  describe('deleteProgram', () => {
    it('없으면 404 예외를 던진다', async () => {
      formStore.findProgramById.mockResolvedValue(null);

      await expect(service.deleteProgram(formId)).rejects.toThrow(
        FormNotFoundException,
      );
    });

    it('참조 보호가 연결되기 전에는 있어도 삭제하지 않고 거절한다', async () => {
      formStore.findProgramById.mockResolvedValue(existingForm());

      await expect(service.deleteProgram(formId)).rejects.toThrow(
        ProgramFormProtectionPendingException,
      );
    });
  });
});
