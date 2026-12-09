import { beforeEach, describe, expect, it, vi, type Mock } from 'vitest';
import { QueryFailedError } from 'typeorm';
import { DynamicFormFieldType } from '../common/enums/dynamic-form-field-type.enum.js';
import { ParticipationType } from '../common/enums/participation-type.enum.js';
import {
  ExpoNotFoundException,
  ExternalServiceUnavailableException,
  FormAlreadyExistsException,
  FormFieldsLockedException,
  FormNotFoundException,
  FormOccupationOpenAtOutOfPeriodException,
} from '../common/exceptions/domain.exception.js';
import type { UserClient } from '../user-client/user-client.interface.js';
import {
  type NewDynamicFormField,
  toStoredField,
} from './dynamic-form-field.js';
import { CreateFormRequestDto } from './dto/create-form.request.dto.js';
import { ApplicationType } from './entities/application-type.enum.js';
import { DynamicFormType } from './entities/dynamic-form-type.enum.js';
import { FormPurpose } from './entities/form-purpose.enum.js';
import { FormEntity } from './entities/form.entity.js';
import { FormService } from './form.service.js';
import { FormStore } from './form.store.js';

const expoId = '11111111-1111-1111-1111-111111111111';

const createDto = {
  title: '사전 등록 폼',
  informationText: '안내문',
  participantType: ParticipationType.TRAINEE,
  applicationType: ApplicationType.PRE,
  startDate: new Date('2026-01-01T00:00:00Z'),
  endDate: new Date('2026-01-31T00:00:00Z'),
  dynamicForm: [
    {
      title: '참여 형태',
      formType: DynamicFormFieldType.DROPDOWN,
      requiredStatus: true,
      jsonData: { '1': '온라인', '2': '오프라인' },
      otherJson: null,
      dynamicFormType: DynamicFormType.DEFAULT,
    },
  ],
} satisfies CreateFormRequestDto;

const existingForm = {
  id: 'form-1',
  expoId,
  dynamicForms: [],
} as unknown as FormEntity;

describe('FormService', () => {
  let formStore: {
    findByExpoAndTypes: Mock;
    existsByExpoAndTypes: Mock;
    save: Mock;
    updateWithFields: Mock;
    deleteById: Mock;
    findSummariesByExpoIds: Mock;
  };
  let expoClient: {
    exists: Mock;
    findPeriod: Mock;
    reserveProgramFormUpdate: Mock;
    releaseProgramFormChange: Mock;
    findFeatures: Mock;
  };
  let userClient: { countRegisteredParticipants: Mock };
  let service: FormService;

  beforeEach(() => {
    userClient = { countRegisteredParticipants: vi.fn().mockResolvedValue(0) };
    formStore = {
      findByExpoAndTypes: vi.fn(),
      existsByExpoAndTypes: vi.fn(),
      save: vi.fn(),
      updateWithFields: vi.fn().mockResolvedValue('UPDATED'),
      deleteById: vi.fn(),
      findSummariesByExpoIds: vi.fn(),
    };
    expoClient = {
      exists: vi.fn().mockResolvedValue(true),
      findPeriod: vi.fn(),
      reserveProgramFormUpdate: vi.fn(),
      releaseProgramFormChange: vi.fn(),
      findFeatures: vi.fn(),
    };
    service = new FormService(
      formStore as unknown as FormStore,
      expoClient,
      userClient as unknown as UserClient,
    );
  });

  describe('create', () => {
    it('박람회 서비스에 없는 박람회면 거부하고 아무것도 저장하지 않는다', async () => {
      expoClient.exists.mockResolvedValue(false);

      await expect(service.create(expoId, createDto)).rejects.toThrow(
        ExpoNotFoundException,
      );
      expect(expoClient.exists).toHaveBeenCalledWith(expoId);
      expect(formStore.existsByExpoAndTypes).not.toHaveBeenCalled();
      expect(formStore.save).not.toHaveBeenCalled();
    });

    it('박람회 서비스에 확인할 수 없으면 없음으로 보지 않고 장애로 전파한다', async () => {
      expoClient.exists.mockRejectedValue(
        new ExternalServiceUnavailableException(),
      );

      await expect(service.create(expoId, createDto)).rejects.toThrow(
        ExternalServiceUnavailableException,
      );
      expect(formStore.save).not.toHaveBeenCalled();
    });

    it('같은 조합의 폼이 이미 있으면 거부한다', async () => {
      formStore.existsByExpoAndTypes.mockResolvedValue(true);

      await expect(service.create(expoId, createDto)).rejects.toThrow(
        FormAlreadyExistsException,
      );
      expect(formStore.save).not.toHaveBeenCalled();
    });

    it('중복이 없으면 필드까지 함께 저장한다', async () => {
      formStore.existsByExpoAndTypes.mockResolvedValue(false);
      formStore.save.mockResolvedValue({ id: 'form-1' });

      await service.create(expoId, createDto);

      const [saved, fields] = formStore.save.mock.calls[0] as [
        FormEntity,
        NewDynamicFormField[],
      ];
      expect(saved.expoId).toBe(expoId);
      expect(saved.purpose).toBe(FormPurpose.REGISTRATION);
      expect(fields).toHaveLength(1);
      expect(fields[0].jsonData).toEqual({
        '1': '온라인',
        '2': '오프라인',
      });
    });

    it('occupationOpenAt을 생략하면 null로, 보내면 그 값으로 저장한다', async () => {
      formStore.existsByExpoAndTypes.mockResolvedValue(false);
      formStore.save.mockResolvedValue({ id: 'form-1' });
      const openAt = new Date('2026-01-15T00:00:00Z');

      await service.create(expoId, createDto);
      await service.create(expoId, { ...createDto, occupationOpenAt: openAt });

      const saved = formStore.save.mock.calls.map(
        ([form]) => (form as FormEntity).occupationOpenAt,
      );
      expect(saved).toEqual([null, openAt]);
    });

    it('생성된 폼의 id를 돌려준다', async () => {
      formStore.existsByExpoAndTypes.mockResolvedValue(false);
      formStore.save.mockResolvedValue({ id: 'form-1' });

      await expect(service.create(expoId, createDto)).resolves.toEqual({
        id: 'form-1',
      });
    });

    it('중복 검사 통과 후 동시 요청과 경합해 유니크 제약에 걸리면 409로 변환한다', async () => {
      formStore.existsByExpoAndTypes.mockResolvedValue(false);
      formStore.save.mockRejectedValue(
        new QueryFailedError('INSERT ...', undefined, {
          name: 'error',
          message: 'duplicate key value violates unique constraint',
          code: '23505',
        } as Error),
      );

      await expect(service.create(expoId, createDto)).rejects.toThrow(
        FormAlreadyExistsException,
      );
    });

    it('유니크 제약 위반이 아닌 저장 에러는 그대로 전파한다', async () => {
      formStore.existsByExpoAndTypes.mockResolvedValue(false);
      formStore.save.mockRejectedValue(new Error('connection lost'));

      await expect(service.create(expoId, createDto)).rejects.toThrow(
        'connection lost',
      );
    });
  });

  describe('update', () => {
    it('폼이 없으면 예외를 던진다', async () => {
      formStore.findByExpoAndTypes.mockResolvedValue(null);

      await expect(service.update(expoId, createDto)).rejects.toThrow(
        FormNotFoundException,
      );
      expect(formStore.updateWithFields).not.toHaveBeenCalled();
    });

    it('수정하는 사이 폼이 삭제됐으면 예외를 던진다', async () => {
      formStore.findByExpoAndTypes.mockResolvedValue(existingForm);
      formStore.updateWithFields.mockResolvedValue('NOT_FOUND');

      await expect(service.update(expoId, createDto)).rejects.toThrow(
        FormNotFoundException,
      );
    });

    it('기존 필드를 새 필드로 통째로 교체한다', async () => {
      formStore.findByExpoAndTypes.mockResolvedValue(existingForm);

      await service.update(expoId, createDto);

      const [, fields] = formStore.updateWithFields.mock.calls[0] as [
        unknown,
        Array<{ title: string }>,
      ];
      expect(fields).toHaveLength(1);
      expect(fields[0].title).toBe('참여 형태');
    });

    const appliedForm = (dynamicForms: unknown[]) =>
      ({
        ...existingForm,
        participationType: ParticipationType.STANDARD,
        dynamicForms,
      }) as unknown as FormEntity;

    it('신청을 받은 일반 참가자 폼의 문항은 바꿀 수 없다', async () => {
      formStore.findByExpoAndTypes.mockResolvedValue(appliedForm([]));
      userClient.countRegisteredParticipants.mockResolvedValue(1);

      await expect(
        service.update(expoId, {
          ...createDto,
          participantType: ParticipationType.STANDARD,
        }),
      ).rejects.toThrow(FormFieldsLockedException);
      expect(formStore.updateWithFields).not.toHaveBeenCalled();
    });

    it('신청 수를 확인하지 못하면 503으로 거절하고 저장하지 않는다', async () => {
      formStore.findByExpoAndTypes.mockResolvedValue(appliedForm([]));
      userClient.countRegisteredParticipants.mockRejectedValue(
        new ExternalServiceUnavailableException(),
      );

      await expect(
        service.update(expoId, {
          ...createDto,
          participantType: ParticipationType.STANDARD,
        }),
      ).rejects.toThrow(ExternalServiceUnavailableException);
      expect(formStore.updateWithFields).not.toHaveBeenCalled();
    });

    it('교원연수자 폼은 신청 수를 묻지 않고 문항을 바꾼다', async () => {
      formStore.findByExpoAndTypes.mockResolvedValue({
        ...appliedForm([]),
        participationType: ParticipationType.TRAINEE,
      });
      userClient.countRegisteredParticipants.mockResolvedValue(1);

      await service.update(expoId, createDto);

      expect(userClient.countRegisteredParticipants).not.toHaveBeenCalled();
      expect(formStore.updateWithFields).toHaveBeenCalled();
    });

    it('문항 순서만 바꿔도 조건부 표시 위치가 달라지므로 신청이 있으면 막는다', async () => {
      const second = { ...createDto.dynamicForm[0], title: '소속' };
      const requested = [createDto.dynamicForm[0], second];
      const stored = [second, createDto.dynamicForm[0]].map((field, index) =>
        toStoredField(field, 100 + index),
      );
      formStore.findByExpoAndTypes.mockResolvedValue(appliedForm(stored));
      userClient.countRegisteredParticipants.mockResolvedValue(1);

      await expect(
        service.update(expoId, {
          ...createDto,
          participantType: ParticipationType.STANDARD,
          dynamicForm: requested,
        }),
      ).rejects.toThrow(FormFieldsLockedException);
    });

    // 문항 id 유지는 저장소의 matchExistingIds가 맡는다(program-form-update.integration-spec.ts).
    it('문항이 그대로면 신청이 있어도 유저 서비스에 묻지 않고 수정한다', async () => {
      const stored = createDto.dynamicForm.map((field, index) =>
        toStoredField(field, 100 + index),
      );
      formStore.findByExpoAndTypes.mockResolvedValue(appliedForm(stored));
      userClient.countRegisteredParticipants.mockResolvedValue(1);

      await service.update(expoId, createDto);

      expect(userClient.countRegisteredParticipants).not.toHaveBeenCalled();
      expect(formStore.updateWithFields.mock.calls[0][1]).toEqual(
        createDto.dynamicForm,
      );
    });
  });

  describe('update의 occupationOpenAt', () => {
    const storedOpenAt = new Date('2026-01-15T00:00:00Z');
    const savedOpenAt = async (dto: CreateFormRequestDto) => {
      formStore.findByExpoAndTypes.mockResolvedValue({
        ...existingForm,
        occupationOpenAt: storedOpenAt,
      });
      await service.update(expoId, dto);
      const [form] = formStore.updateWithFields.mock.calls[0] as [FormEntity];
      return form.occupationOpenAt;
    };

    it('생략하면 기존 값을 유지한다', async () => {
      await expect(savedOpenAt(createDto)).resolves.toEqual(storedOpenAt);
    });

    it('null을 보내면 해제한다', async () => {
      await expect(
        savedOpenAt({ ...createDto, occupationOpenAt: null }),
      ).resolves.toBeNull();
    });

    it('값을 보내면 그 값으로 바꾼다', async () => {
      const openAt = new Date('2026-01-20T00:00:00Z');

      await expect(
        savedOpenAt({ ...createDto, occupationOpenAt: openAt }),
      ).resolves.toEqual(openAt);
    });

    it('생략해 유지한 값이 바뀐 기간을 벗어나면 저장하지 않고 거부한다', async () => {
      await expect(
        savedOpenAt({
          ...createDto,
          startDate: new Date('2026-01-20T00:00:00Z'),
        }),
      ).rejects.toThrow(FormOccupationOpenAtOutOfPeriodException);
      expect(formStore.updateWithFields).not.toHaveBeenCalled();
    });

    it('생략했을 때만 잠근 뒤 현재 값으로 다시 확인하게 한다', async () => {
      await savedOpenAt(createDto);
      await savedOpenAt({ ...createDto, occupationOpenAt: null });

      const keeps = formStore.updateWithFields.mock.calls.map(
        (call) => call[2] as boolean,
      );
      expect(keeps).toEqual([true, false]);
    });

    it('잠근 뒤 다시 본 현재 값이 기간을 벗어나면 거부한다', async () => {
      formStore.updateWithFields.mockResolvedValue('OUT_OF_PERIOD');

      await expect(savedOpenAt(createDto)).rejects.toThrow(
        FormOccupationOpenAtOutOfPeriodException,
      );
    });
  });

  describe('delete', () => {
    it('폼이 없으면 예외를 던진다', async () => {
      formStore.findByExpoAndTypes.mockResolvedValue(null);

      await expect(
        service.delete(expoId, ParticipationType.TRAINEE, ApplicationType.PRE),
      ).rejects.toThrow(FormNotFoundException);
      expect(formStore.deleteById).not.toHaveBeenCalled();
    });

    it('찾은 폼의 id로 삭제한다', async () => {
      formStore.findByExpoAndTypes.mockResolvedValue(existingForm);

      await service.delete(
        expoId,
        ParticipationType.TRAINEE,
        ApplicationType.PRE,
      );

      expect(formStore.deleteById).toHaveBeenCalledWith(existingForm.id);
    });
  });

  describe('findOne', () => {
    it('폼이 없으면 예외를 던진다', async () => {
      formStore.findByExpoAndTypes.mockResolvedValue(null);

      await expect(
        service.findOne(expoId, {
          type: createDto.participantType,
          applicationType: createDto.applicationType,
        }),
      ).rejects.toThrow(FormNotFoundException);
    });

    it('필드 스펙을 그대로 담아서 응답으로 변환한다', async () => {
      formStore.findByExpoAndTypes.mockResolvedValue({
        ...createDto,
        id: 'form-1',
        expoId,
        participationType: createDto.participantType,
        occupationOpenAt: null,
        dynamicForms: [{ ...createDto.dynamicForm[0], id: 1 }],
      });

      const result = await service.findOne(expoId, {
        type: createDto.participantType,
        applicationType: createDto.applicationType,
      });

      expect(result.id).toBe('form-1');
      expect(result.occupationOpenAt).toBeNull();
      expect(result.dynamicForm[0].jsonData).toEqual({
        '1': '온라인',
        '2': '오프라인',
      });
    });

    it('등록용 폼에 참여자군이 없으면 데이터가 깨진 것이라 조용히 넘기지 않고 오류를 던진다', async () => {
      formStore.findByExpoAndTypes.mockResolvedValue({
        ...createDto,
        id: 'form-1',
        expoId,
        participationType: null,
        dynamicForms: [],
      });

      await expect(
        service.findOne(expoId, {
          type: createDto.participantType,
          applicationType: createDto.applicationType,
        }),
      ).rejects.toThrow('등록용 폼에 참여자군이 없습니다.');
    });
  });

  describe('summarize', () => {
    it('저장소가 준 행에서 식별 값만 골라 돌려준다', async () => {
      formStore.findSummariesByExpoIds.mockResolvedValue([
        {
          expoId,
          participationType: ParticipationType.STANDARD,
          applicationType: ApplicationType.PRE,
          title: '섞여 들어온 값',
        },
      ]);

      await expect(service.summarize([expoId])).resolves.toEqual([
        {
          expoId,
          participationType: ParticipationType.STANDARD,
          applicationType: ApplicationType.PRE,
        },
      ]);
      expect(formStore.findSummariesByExpoIds).toHaveBeenCalledWith([expoId]);
    });
  });
});
