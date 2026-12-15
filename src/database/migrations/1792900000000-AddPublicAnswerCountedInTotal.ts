import { MigrationInterface, QueryRunner } from 'typeorm';

/**
 * 공개 설문 응답이 설문 행의 `total_answers`를 늘리지 않고 응답 행 수로 세어지도록 바뀌었다(#137). 기존 행과 배포 중
 * 예전 버전이 넣는 행은 이미 `total_answers`에 더해져 있으므로 기본값 true로 표시하고, 지금 버전은 false로 넣어 따로 센다.
 */
export class AddPublicAnswerCountedInTotal1792900000000 implements MigrationInterface {
  name = 'AddPublicAnswerCountedInTotal1792900000000';

  public async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(
      `ALTER TABLE "survey_public_answer" ADD "counted_in_total" boolean NOT NULL DEFAULT true`,
    );
    await queryRunner.query(
      `CREATE INDEX "IX_survey_public_answer_uncounted" ON "survey_public_answer" ("survey_id") WHERE "counted_in_total" = false`,
    );
  }

  public async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(
      `DROP INDEX "public"."IX_survey_public_answer_uncounted"`,
    );
    await queryRunner.query(
      `ALTER TABLE "survey_public_answer" DROP COLUMN "counted_in_total"`,
    );
  }
}
