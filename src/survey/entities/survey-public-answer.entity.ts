import {
  Column,
  CreateDateColumn,
  Entity,
  Index,
  JoinColumn,
  ManyToOne,
  PrimaryGeneratedColumn,
  type Relation,
} from 'typeorm';
import { Occupation } from '../../common/enums/occupation.enum.js';
import { SurveyEntity } from './survey.entity.js';

/**
 * 공개 설문 링크로 들어온 익명 설문 응답. 응답자 정보가 없어서 유저 서비스에 보낼 수 없고, 묶을 사람이
 * 없으니 답변을 이 서비스가 직접 저장한다 — "답변은 유저 서비스가 저장" 원칙의 유일한 예외다.
 *
 * 응답마다 생성한 `id`가 PK다. 같은 응답자가 여러 번 응답해도 막지 않는다.
 *
 * 현장 종이 QR로 응답을 받던 옛 테이블(`survey_qr_answer`)과는 별개다. 종이 QR 경로는 없어졌고 그 테이블은
 * 더 이상 쓰지 않는다(엔티티도 없다). 기본 키가 `(survey_id, token)`이라 공개 응답을 담으려고 바꾸면 개발
 * 서버의 자동 스키마 반영(`synchronize`)이 실패해서, 이름이 다른 새 테이블을 만들었다.
 */
// 리포트용 커서 페이지가 `survey_id`로 거르고 `(created_at, id)` 순서로 읽는 인덱스(#248). FK 컬럼 인덱스도 겸한다.
@Index('IX_survey_public_answer_cursor', ['surveyId', 'createdAt', 'id'])
// 설문 응답 수 집계용 부분 인덱스(`SurveyStore.countAnswers`). 집계 조건과 같아 인덱스만 읽고 센다.
@Index('IX_survey_public_answer_uncounted', ['surveyId'], {
  where: `"counted_in_total" = false`,
})
@Entity('survey_public_answer')
export class SurveyPublicAnswerEntity {
  @PrimaryGeneratedColumn('uuid')
  id: string;

  @Column({ type: 'uuid' })
  surveyId: string;

  @ManyToOne(() => SurveyEntity, { nullable: false, onDelete: 'CASCADE' })
  @JoinColumn({ name: 'survey_id' })
  survey: Relation<SurveyEntity>;

  /** `{ [문항id]: 값 }`. */
  @Column({ type: 'jsonb' })
  answers: Record<string, unknown>;

  /** 응답자가 고른 직업. 익명 응답을 직업별(초등학생·교사 등)로 나눠 보려고 문항이 아닌 컬럼으로 둔다. */
  @Column({ type: 'enum', enum: Occupation })
  occupation: Occupation;

  /**
   * 이 응답이 설문의 `totalAnswers`에 이미 더해져 있는지. 예전 버전은 응답할 때 `totalAnswers`를 늘렸고, 지금은 늘리지 않고
   * 이 값이 false인 행을 따로 센다(#137). 기본값이 true라 배포 중 예전 버전이 넣는 행도 예전 방식대로 맞는다.
   */
  @Column({ type: 'boolean', default: true })
  countedInTotal: boolean;

  @CreateDateColumn({ type: 'timestamptz' })
  createdAt: Date;
}
