'use strict';
// perf-report.cjs 단위 테스트. Node 내장 러너로 돈다: node --test .github/scripts/
// 기본 test(vitest **/*.spec.ts)·test:integration 과 섞이지 않게 이 위치·이름을 쓴다.
const assert = require('node:assert/strict');
const { execFileSync, spawnSync } = require('node:child_process');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { test } = require('node:test');
const report = require('./perf-report.cjs');

const fixtures = path.join(__dirname, 'perf-report-fixtures');
const read = (relative) =>
  JSON.parse(fs.readFileSync(path.join(fixtures, relative), 'utf8'));
const sha = (char) => char.repeat(40);
const meta = {
  sha: sha('a'),
  run: 456,
  attempt: 1,
  base: sha('b'),
  baselineSha: sha('b'),
  baselineExact: true,
};
const limitsHead = read('limits-head.json');
const limitsBase = read('limits-base.json');
const baseline = read('baseline/public-answers.json');

function judgeFixture(dir, limits = { limitsHead: limitsBase, limitsBase }) {
  return report.judge({
    result: read(`${dir}/public-answers.json`),
    baseline,
    ...limits,
  });
}

const row = (judgment, id) =>
  judgment.rows.find((candidate) => candidate.id === id);

test('모두 통과: 모든 지표가 상한 안이고 표본이 같으면 통과다', () => {
  const judgment = judgeFixture('result-pass');
  assert.equal(judgment.pass, true);
  assert.deepEqual(
    judgment.rows.map((candidate) => candidate.verdict),
    ['pass', 'pass', 'pass', 'pass', 'pass', 'pass'],
  );
  assert.equal(judgment.limitsChanged, false);
  assert.equal(judgment.detailsChanged, false);
  assert.equal(
    report.renderStatus({ judgments: [judgment], meta }).state,
    'success',
  );
});

test('상한 초과: 표본이 다른 invariant 와 상한을 넘은 max 가 각각 실패한다', () => {
  const judgment = judgeFixture('result-over');
  assert.equal(judgment.pass, false);
  assert.equal(row(judgment, 'queries.firstPage').reason, 'samples-differ');
  assert.equal(row(judgment, 'bytes.perRow').reason, 'over-limit');
  assert.equal(row(judgment, 'bytes.total').verdict, 'pass');
  assert.equal(judgment.detailsChanged, true);
  const status = report.renderStatus({ judgments: [judgment], meta });
  assert.equal(status.state, 'failure');
  assert.match(status.description, /queries\.firstPage 표본 다름/u);
  assert.match(status.description, /bytes\.perRow 180>175/u);
});

test('형식 오류: 표본이 하나인 invariant 와 음수 값은 검증에서 걸린다', () => {
  const { ok, errors } = report.validateResult(
    read('result-invalid/public-answers.json'),
    { fileName: 'public-answers.json' },
  );
  assert.equal(ok, false);
  assert.equal(errors.length, 2);
});

test('상한이 PR 과 base 에서 다르면 "(변경)" 과 상단 경고를 보이고 PR 쪽 상한으로 판정한다', () => {
  const judgment = judgeFixture('result-pass', { limitsHead, limitsBase });
  const changed = row(judgment, 'queries.nextPage');
  assert.deepEqual(changed.limit, { head: 3, base: 2, changed: true });
  assert.equal(judgment.limitsChanged, true);
  const body = report.renderComment({ judgments: [judgment], meta });
  assert.match(body, /2 → 3 \(변경\)/u);
  assert.match(body, /⚠️ 이 PR은 상한 파일/u);
});

test('상한이 없는 max 는 판정하지 않고, 상한이 없는 invariant 는 표본 일치만 본다', () => {
  const judgment = judgeFixture('result-pass', {
    limitsHead: null,
    limitsBase: null,
  });
  assert.equal(row(judgment, 'bytes.total').verdict, 'none');
  assert.equal(row(judgment, 'queries.firstPage').verdict, 'pass');
  assert.equal(judgment.pass, true);
});

test('stable=false 와 params 불일치는 지표와 상관없이 실패다', () => {
  const result = { ...read('result-pass/public-answers.json'), stable: false };
  assert.equal(
    report.judge({ result, baseline, limitsHead: limitsBase, limitsBase }).pass,
    false,
  );
  const other = {
    ...read('result-pass/public-answers.json'),
    params: { n: 1 },
  };
  const judgment = report.judge({
    result: other,
    baseline,
    limitsHead: limitsBase,
    limitsBase,
  });
  assert.equal(judgment.paramsMismatch, true);
  assert.equal(judgment.pass, false);
});

test('기준선에 없는 id 는 새 지표, 결과에서 사라진 id 는 사라진 지표로 표시한다', () => {
  const result = read('result-pass/public-answers.json');
  result.metrics = result.metrics.filter(
    (metric) => metric.id !== 'bytes.total',
  );
  result.metrics.push({
    id: 'bytes.extra',
    label: '새 지표',
    kind: 'max',
    unit: 'bytes',
    value: 1,
  });
  const judgment = report.judge({
    result,
    baseline,
    limitsHead: limitsBase,
    limitsBase,
  });
  assert.equal(row(judgment, 'bytes.extra').tag, 'new');
  assert.deepEqual(judgment.missing, ['bytes.total']);
  assert.match(
    report.renderComment({ judgments: [judgment], meta }),
    /bytes\.total<\/sub> \(사라진 지표\)/u,
  );
});

test('기준선이 없으면 Baseline·Impact 를 — 로 두고, base 와 다른 기준선이면 머리글에 표시한다', () => {
  const judgment = report.judge({
    result: read('result-pass/public-answers.json'),
    baseline: null,
    limitsHead: limitsBase,
    limitsBase,
  });
  const body = report.renderComment({
    judgments: [judgment],
    meta: { ...meta, baselineSha: undefined },
  });
  assert.match(body, /\| Baseline \| This PR/u);
  assert.match(body, /\| — \| 7 \/ 7 \/ 7 \| — \|/u);
  const inexact = report.renderComment({
    judgments: [judgeFixture('result-pass')],
    meta: { ...meta, baselineExact: false },
  });
  assert.match(inexact, /Baseline\(develop@bbbbbbb, base와 다름\)/u);
});

test('악의적 입력: 백틱·멘션·링크·HTML·개행·표 구분자가 본문에서 무력화되고 긴 문자열은 잘린다', () => {
  const judgment = judgeFixture('result-malicious');
  const body = report.renderComment({ judgments: [judgment], meta });
  // 마커·메타 줄과 우리가 만든 기준선 머리글(develop@<sha>)·<sub> 태그는 신뢰된 문구라 뺀다.
  const userText = body
    .split('\n')
    .slice(2)
    .join('\n')
    .replaceAll(/develop@[0-9a-f]{7}/gu, '')
    .replaceAll(/<\/?sub>/gu, '');
  assert.doesNotMatch(userText, /`/u, '백틱이 남으면 코드 형식을 깰 수 있다');
  assert.doesNotMatch(userText, /@(?!\u{200B})\w/u, '멘션이 살아 있다');
  assert.doesNotMatch(userText, /https?:\/\//u, '자동 링크가 살아 있다');
  assert.doesNotMatch(userText, /www\.evil/u);
  assert.doesNotMatch(
    userText,
    /(?<!\\)[<[]/u,
    '이스케이프되지 않은 < 또는 [ 가 있다',
  );
  assert.doesNotMatch(
    userText,
    /\| injected \|/u,
    '개행으로 표를 깨면 안 된다',
  );
  assert.equal(
    body.split('\n').filter((line) => line.startsWith(report.MARKER)).length,
    1,
    '마커를 위조하면 안 된다',
  );
  const longCell = body.split('\n').find((line) => line.includes('AAAA'));
  assert.ok(longCell.includes('…'), '긴 라벨은 잘려야 한다');
});

test('스키마 한도를 넘는 긴 문자열은 형식 오류다', () => {
  const result = read('result-pass/public-answers.json');
  result.metrics[0].label = 'A'.repeat(201);
  assert.equal(report.validateResult(result).ok, false);
});

test('커밋 상태 description 은 140자를 넘지 않고 끝의 run=<id>.<attempt> 를 지킨다', () => {
  const result = read('result-over/public-answers.json');
  for (const metric of result.metrics) {
    metric.id = `${metric.id}.${'x'.repeat(60)}`;
  }

  const judgment = report.judge({
    result,
    baseline: null,
    limitsHead: null,
    limitsBase: null,
  });
  judgment.rows.forEach((candidate) =>
    Object.assign(candidate, { verdict: 'fail', reason: 'samples-differ' }),
  );
  const { description } = report.renderStatus({
    judgments: [judgment],
    meta: { ...meta, run: 46_228_538_662, attempt: 12 },
  });
  assert.ok([...description].length <= 140, `길이 ${[...description].length}`);
  assert.match(description, / · run=46228538662\.12$/u);
});

test('같은 sha 의 재실행은 run·attempt 를 숫자로 비교해 오래된 것을 건너뛴다', () => {
  const body = report.renderComment({
    judgments: [],
    meta: { ...meta, run: 10, attempt: 9 },
  });
  const existing = report.parseMeta(body);
  assert.deepEqual(existing, { sha: sha('a'), run: 10, attempt: 9 });
  assert.equal(
    report.shouldWrite(existing, { ...meta, run: 10, attempt: 10 }),
    true,
    '10 > 9 를 문자열로 비교하면 틀린다',
  );
  assert.equal(
    report.shouldWrite(existing, { ...meta, run: 10, attempt: 8 }),
    false,
  );
  assert.equal(
    report.shouldWrite(existing, { ...meta, run: 9, attempt: 99 }),
    false,
  );
  assert.equal(
    report.shouldWrite(existing, {
      ...meta,
      sha: sha('c'),
      run: 1,
      attempt: 1,
    }),
    true,
  );
  assert.equal(report.shouldWrite(null, meta), true);
  assert.deepEqual(report.parseStatusRun('✅ 지표 6개 통과 · run=12.3'), {
    run: 12,
    attempt: 3,
  });
});

test('jq 검사식과 validateResult 가 픽스처마다 같은 판정을 내린다', (t) => {
  if (spawnSync('jq', ['--version']).status !== 0) {
    t.skip('jq 없음');
    return;
  }

  for (const dir of [
    'result-pass',
    'result-over',
    'result-invalid',
    'result-malicious',
    'baseline',
  ]) {
    const file = path.join(fixtures, dir, 'public-answers.json');
    const jqOk =
      spawnSync('jq', [
        '-e',
        '-f',
        path.join(__dirname, 'perf-result-schema.jq'),
        file,
      ]).status === 0;
    const nodeOk = report.validateResult(
      JSON.parse(fs.readFileSync(file, 'utf8')),
    ).ok;
    assert.equal(jqOk, nodeOk, dir);
  }
});

test('CLI render: 형식 오류 폴더면 표 없이 오류 목록과 failure 상태를 쓴다', () => {
  const out = fs.mkdtempSync(path.join(os.tmpdir(), 'perf-report-'));
  execFileSync(process.execPath, [
    path.join(__dirname, 'perf-report.cjs'),
    'render',
    '--results',
    path.join(fixtures, 'result-invalid'),
    '--baseline',
    path.join(fixtures, 'baseline'),
    '--limits-head',
    path.join(fixtures, 'limits-base.json'),
    '--limits-base',
    path.join(fixtures, 'limits-base.json'),
    '--meta',
    JSON.stringify(meta),
    '--out',
    out,
  ]);
  const body = fs.readFileSync(path.join(out, 'comment.md'), 'utf8');
  assert.match(body, /### 측정 결과 형식 오류 ❌/u);
  assert.doesNotMatch(body, /\| 지표 \|/u);
  assert.equal(
    JSON.parse(fs.readFileSync(path.join(out, 'status.json'), 'utf8')).state,
    'failure',
  );
  fs.rmSync(out, { recursive: true });
});

test('CLI render: 결과 파일이 64KB 를 넘거나 개수가 많으면 형식 오류다', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'perf-results-'));
  fs.writeFileSync(
    path.join(dir, 'public-answers.json'),
    ' '.repeat(64 * 1024 + 1),
  );
  assert.match(report.loadResults(dir).errors[0], /바이트보다 큼/u);
  for (let index = 0; index < 11; index++) {
    fs.writeFileSync(path.join(dir, `x${index}.json`), '{}');
  }

  assert.match(report.loadResults(dir).errors[0], /개수/u);
  fs.rmSync(dir, { recursive: true });
});

test('CLI render: 워크플로우가 넘긴 검사 실패 사유는 결과가 유효해도 형식 오류로 남는다', () => {
  const out = fs.mkdtempSync(path.join(os.tmpdir(), 'perf-report-'));
  execFileSync(process.execPath, [
    path.join(__dirname, 'perf-report.cjs'),
    'render',
    '--results',
    path.join(fixtures, 'result-pass'),
    '--format-error',
    'jq 스키마 검사 실패',
    '--meta',
    JSON.stringify(meta),
    '--out',
    out,
  ]);
  assert.match(fs.readFileSync(path.join(out, 'comment.md'), 'utf8'), /- jq 스키마 검사 실패/u);
  assert.equal(JSON.parse(fs.readFileSync(path.join(out, 'status.json'), 'utf8')).state, 'failure');
  fs.rmSync(out, { recursive: true });
});
