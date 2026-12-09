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
  /** 진로·취업 박람회 — 공통 + 참가자 유형·학력/전공·관심 직무·희망 취업 지역. */
  CAREER = 'CAREER',
  /** 창업·스타트업 행사 — 공통 + 참가자 유형·소속/회사명·직함·관심 창업 분야. */
  STARTUP = 'STARTUP',
  /** 산업·기술 전시(B2B) — 공통 + 참가자 유형·회사명·부서·직함·관심 품목. */
  B2B = 'B2B',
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

/** 순번 키(`1`부터) 선택지. 직업 외 선택형 문항은 운영자가 고칠 예시 보기다. */
const choices = (...values: string[]) =>
  Object.fromEntries(values.map((value, index) => [String(index + 1), value]));

const pick = (...keys: Array<keyof typeof occupationLabels>) =>
  Object.fromEntries(keys.map((key) => [key, occupationLabels[key]]));

/**
 * 참가자 유형 드롭다운. 기본 대상은 학생·일반인이고, 그 밖의 유형은 운영자가 박람회마다 더한 이름이 그대로 키다
 * (User 서비스 박람회별 참가자 유형과 같은 규칙). 박람회 유형 목록에도 같은 이름을 더해야 신청이 통과한다.
 */
const participantType = (...extraTypes: string[]) =>
  field('참가자 유형', DynamicFormFieldType.DROPDOWN, DynamicFormType.OCCUPATION, {
    jsonData: {
      ...pick(
        Occupation.ELEMENTARY_STUDENT,
        Occupation.MIDDLE_SCHOOL_STUDENT,
        Occupation.HIGH_SCHOOL_STUDENT,
        Occupation.GENERAL,
      ),
      ...Object.fromEntries(extraTypes.map((type) => [type, type])),
    },
  });

const optional = { requiredStatus: false };
const jobTitle = field('직함', DynamicFormFieldType.SENTENCE, DynamicFormType.DEFAULT, optional);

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
    field('동행자', DynamicFormFieldType.COMPANION, DynamicFormType.DEFAULT, optional),
    privacyConsent,
  ],
  [FormCategory.CAREER]: [
    name,
    phone,
    participantType('구직자', '기업 담당자'),
    field('학력', DynamicFormFieldType.DROPDOWN, DynamicFormType.DEFAULT, {
      jsonData: choices('고졸', '전문대 재학·졸업', '대학 재학·졸업', '대학원'),
    }),
    field('전공', DynamicFormFieldType.SENTENCE, DynamicFormType.DEFAULT, optional),
    field('관심 직무', DynamicFormFieldType.MULTIPLE, DynamicFormType.DEFAULT, {
      jsonData: choices('개발', '디자인', '기획·마케팅', '영업', '생산·제조', '연구', '기타'),
    }),
    // 지역 필드 타입(REGION)은 광주·전남·그 외 고정이라 시도 목록은 일반 드롭다운으로 둔다.
    field('희망 취업 지역', DynamicFormFieldType.DROPDOWN, DynamicFormType.DEFAULT, {
      jsonData: choices(
        '서울', '부산', '대구', '인천', '광주', '대전', '울산', '세종', '경기',
        '강원', '충북', '충남', '전북', '전남', '경북', '경남', '제주', '해외', '무관',
      ),
    }),
    privacyConsent,
  ],
  [FormCategory.STARTUP]: [
    name,
    phone,
    participantType('창업가', '투자자'),
    field('소속/회사명', DynamicFormFieldType.SENTENCE),
    jobTitle,
    field('관심 창업 분야', DynamicFormFieldType.MULTIPLE, DynamicFormType.DEFAULT, {
      jsonData: choices('AI', '교육', '헬스케어', '핀테크', '제조·하드웨어', '콘텐츠', '기타'),
    }),
    privacyConsent,
  ],
  [FormCategory.B2B]: [
    name,
    phone,
    participantType('바이어', '기업 담당자'),
    field('회사명', DynamicFormFieldType.SENTENCE),
    field('부서', DynamicFormFieldType.SENTENCE, DynamicFormType.DEFAULT, optional),
    jobTitle,
    field('관심 품목', DynamicFormFieldType.MULTIPLE, DynamicFormType.DEFAULT, {
      jsonData: choices('소프트웨어·IT 솔루션', '장비·부품', '소재', '에너지', '서비스', '기타'),
    }),
    privacyConsent,
  ],
  [FormCategory.GENERAL]: [name, phone, privacyConsent],
};
