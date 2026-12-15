import { MigrationInterface, QueryRunner } from 'typeorm';

/**
 * 박람회 프로젝션에 기능 설정(Expo-Expo-Server#287)을 더한다. 기능 키 → 실효값(`effectiveEnabled`)을 jsonb로
 * 둔다. 기존 행은 null이라 다음 이벤트가 올 때까지 기능 확인은 동기 조회로 넘어간다.
 */
export class AddExpoProjectionFeatures1793000000000 implements MigrationInterface {
  name = 'AddExpoProjectionFeatures1793000000000';

  public async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(
      `ALTER TABLE "expo_projection" ADD "features" jsonb`,
    );
  }

  public async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(
      `ALTER TABLE "expo_projection" DROP COLUMN "features"`,
    );
  }
}
