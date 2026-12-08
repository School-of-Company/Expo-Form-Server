import { DynamicFormFieldType } from '../common/enums/dynamic-form-field-type.enum.js';
import {
  Occupation,
  SCHOOL_OCCUPATIONS,
} from '../common/enums/occupation.enum.js';
import type { NewDynamicFormField } from './dynamic-form-field.js';
import { DynamicFormType } from './entities/dynamic-form-type.enum.js';

/** 행사 카테고리. 박람회 신청 폼을 만들 때 고르는 기본 문항 세트다(#314). */
export enum FormCategory {
  /** 교육 박람회 — 공통 + 직업·소속 학교·동행자. */
  EDUCATION = 'EDUCATION',
  /** 일반·문화 행사 — 공통 문항만. */
  GENERAL = 'GENERAL',
}

const field = (
  title: string,
  formType: DynamicFormFieldType,
  dynamicFormType = DynamicFormType.DEFAULT,
  extra: Partial<NewDynamicFormField> = {},
): NewDynamicFormField => ({
  title,
  formType,
  requiredStatus: true,
  jsonData: {},
  otherJson: null,
  dynamicFormType,
  ...extra,
});

const name = field('이름', DynamicFormFieldType.SENTENCE, DynamicFormType.NAME);
const phone = field(
  '연락처',
  DynamicFormFieldType.SENTENCE,
  DynamicFormType.PHONE_NUMBER,
);
const privacyConsent = field(
  '개인정보 수집 동의',
  DynamicFormFieldType.CHECKBOX,
  DynamicFormType.DEFAULT,
  {
    jsonData: { '1': '개인정보 수집·이용에 동의합니다.' },
  },
);

const occupationLabels: Record<
  Exclude<Occupation, Occupation.SCHOOL_STAFF>,
  string
> = {
  [Occupation.KINDERGARTEN_STUDENT]: '유치원생',
  [Occupation.ELEMENTARY_STUDENT]: '초등학생',
  [Occupation.MIDDLE_SCHOOL_STUDENT]: '중학생',
  [Occupation.HIGH_SCHOOL_STUDENT]: '고등학생',
  [Occupation.PARENT]: '학부모',
  [Occupation.GENERAL]: '일반인',
  [Occupation.TEACHER]: '교사',
  [Occupation.PRE_SERVICE_TEACHER]: '예비교사',
};

/**
 * 카테고리별 기본 문항. 폼을 만들 때 클라이언트가 이걸 받아 고친 뒤 생성 요청에 그대로 싣는다 — 생성 시점에
 * 복사되므로 템플릿을 바꿔도 기존 박람회 폼에는 반영되지 않는다. 일반 참가자(STANDARD) 폼 기준이다.
 */
export const FORM_TEMPLATES: Record<FormCategory, NewDynamicFormField[]> = {
  [FormCategory.EDUCATION]: [
    name,
    phone,
    field('직업', DynamicFormFieldType.DROPDOWN, DynamicFormType.OCCUPATION, {
      jsonData: occupationLabels,
    }),
    // 소속 학교는 바로 위 직업(index 2)이 교사·예비교사일 때만 보인다.
    field('소속 학교', DynamicFormFieldType.SENTENCE, DynamicFormType.SCHOOL, {
      otherJson: {
        hasEtc: false,
        conditional: { parentIndex: 2, triggerValues: [...SCHOOL_OCCUPATIONS] },
      },
    }),
    field('동행자', DynamicFormFieldType.COMPANION, DynamicFormType.DEFAULT, {
      requiredStatus: false,
    }),
    privacyConsent,
  ],
  [FormCategory.GENERAL]: [name, phone, privacyConsent],
};
