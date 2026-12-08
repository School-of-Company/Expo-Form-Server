import { ParticipationType } from '../common/enums/participation-type.enum.js';
import { createFormSchema } from './dto/create-form.request.dto.js';
import { ApplicationType } from './entities/application-type.enum.js';
import { FORM_TEMPLATES, FormCategory } from './form-templates.js';

describe('FORM_TEMPLATES', () => {
  it.each(Object.values(FormCategory))(
    '%s 기본 문항은 그대로 폼 생성 검증을 통과한다',
    (category) => {
      const result = createFormSchema.safeParse({
        title: '신청',
        informationText: '',
        participantType: ParticipationType.STANDARD,
        applicationType: Object.values(ApplicationType)[0],
        startDate: '2027-01-01T00:00:00',
        endDate: '2027-01-02T00:00:00',
        dynamicForm: FORM_TEMPLATES[category],
      });
      expect(result.error?.issues).toBeUndefined();
    },
  );
});
