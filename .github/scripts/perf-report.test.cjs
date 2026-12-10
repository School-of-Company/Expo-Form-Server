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
  assert.match(status.description, /첫 페이지 쿼리 수 조건마다 값이 다름/u);
  assert.match(
    status.description,
    /행당 바이트 상한을 넘었어요 \(상한 175 bytes, 이 PR 180 bytes\)/u,
  );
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
    /bytes\.total<\/sub> \(사라진 항목\)/u,
  );
});

test('기준선이 없으면 기존·차이를 — 로 두고, base 와 다른 기준선이면 표 아래 줄에 표시한다', () => {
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
  assert.match(body, /\| 기존 \(develop\) \| 해당 PR/u);
  assert.match(body, /\| — \| 7 \/ 7 \/ 7 \| — \|/u);
  const inexact = report.renderComment({
    judgments: [judgeFixture('result-pass')],
    meta: { ...meta, baselineExact: false },
  });
  assert.match(
    inexact,
    /기존 값: develop@bbbbbbb에서 잰 값 \(이 PR의 base 커밋에는/u,
  );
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

test('재실행끼리는 sha 와 상관없이 run·attempt 를 숫자로 비교해 오래된 것을 건너뛴다', () => {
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
      run: 3,
      attempt: 1,
    }),
    false,
    '낡은 sha 의 이전 실행이 새 댓글을 덮으면 안 된다',
  );
  assert.equal(
    report.shouldWrite(existing, {
      ...meta,
      sha: sha('c'),
      run: 11,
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
  assert.doesNotMatch(body, /\| 항목 \|/u);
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
  assert.match(
    fs.readFileSync(path.join(out, 'comment.md'), 'utf8'),
    /- jq 스키마 검사 실패/u,
  );
  assert.equal(
    JSON.parse(fs.readFileSync(path.join(out, 'status.json'), 'utf8')).state,
    'failure',
  );
  fs.rmSync(out, { recursive: true });
});

test('PR 이 상한 파일을 지우거나 null·잘못된 max 로 바꾸면 형식 오류다', () => {
  const run = (limitsFile) => {
    const out = fs.mkdtempSync(path.join(os.tmpdir(), 'perf-report-'));
    execFileSync(process.execPath, [
      path.join(__dirname, 'perf-report.cjs'),
      'render',
      '--results',
      path.join(fixtures, 'result-over'),
      '--limits-head',
      limitsFile,
      '--limits-base',
      path.join(fixtures, 'limits-base.json'),
      '--meta',
      JSON.stringify(meta),
      '--out',
      out,
    ]);
    const status = JSON.parse(
      fs.readFileSync(path.join(out, 'status.json'), 'utf8'),
    );
    fs.rmSync(out, { recursive: true });
    return status;
  };

  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'perf-limits-'));
  const write = (name, text) => {
    fs.writeFileSync(path.join(dir, name), text);
    return path.join(dir, name);
  };

  const bad = structuredClone(limitsBase);
  bad.metricSets['public-answers'].limits['bytes.perRow'].max = '999';
  for (const file of [
    path.join(dir, 'missing.json'),
    write('empty.json', ''),
    write('null.json', 'null'),
    write('bad.json', JSON.stringify(bad)),
  ]) {
    const status = run(file);
    assert.equal(status.state, 'failure', file);
    assert.match(status.description, /형식 오류/u, file);
  }

  fs.rmSync(dir, { recursive: true });
});

test('상한이 걸린 지표가 결과에서 빠지면 실패다', () => {
  const result = read('result-pass/public-answers.json');
  result.metrics = result.metrics.filter(
    (metric) => metric.id !== 'bytes.perRow',
  );
  const judgment = report.judge({
    result,
    baseline,
    limitsHead: limitsBase,
    limitsBase,
  });
  assert.deepEqual(judgment.missingLimited, ['bytes.perRow']);
  assert.equal(judgment.pass, false);
  assert.match(
    report.renderStatus({ judgments: [judgment], meta }).description,
    /bytes\.perRow 사라짐/u,
  );
});

test('params 비교는 키 순서와 상관없다', () => {
  const result = read('result-pass/public-answers.json');
  result.params = Object.fromEntries(
    Object.entries(result.params).toReversed(),
  );
  assert.equal(
    report.judge({ result, baseline, limitsHead: limitsBase, limitsBase })
      .paramsMismatch,
    false,
  );
});

test('& 엔티티와 # 이슈 참조도 무력화한다', () => {
  const escaped = report.escapeCell('&#64;octocat owner/repo#1 &lt;b&gt;');
  assert.doesNotMatch(escaped, /&#64;|&lt;/u);
  assert.doesNotMatch(escaped, /#1/u);
});

test('상한이 없어 판정하지 않은 지표는 통과 개수에 넣지 않는다', () => {
  const judgment = judgeFixture('result-pass', {
    limitsHead: null,
    limitsBase: null,
  });
  assert.match(
    report.renderStatus({ judgments: [judgment], meta }).description,
    /항목 2개 통과, 판정 안 함 4개/u,
  );
});

test('댓글이 GitHub 한도에 가까우면 표 행을 줄이고 60,000자를 넘지 않는다', () => {
  const judgments = Array.from({ length: 10 }, (_, index) => {
    const result = read('result-pass/public-answers.json');
    result.metricSet = `set-${index}`;
    result.metrics = Array.from({ length: 100 }, (__, metricIndex) => ({
      id: `m${metricIndex}.${'x'.repeat(90)}`,
      label: '<'.repeat(120),
      kind: 'max',
      unit: 'bytes',
      value: metricIndex,
    }));
    return report.judge({
      result,
      baseline: null,
      limitsHead: null,
      limitsBase: null,
    });
  });
  const body = report.renderComment({ judgments, meta });
  assert.ok(body.length <= 60_100, `길이 ${body.length}`);
  assert.match(body, /외 \d+개 행 생략/u);
});

test('상한 파일에 있는 묶음이 결과에서 통째로 빠지면(이름 변경 등) 형식 오류다', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'perf-renamed-'));
  const results = path.join(dir, 'results');
  fs.mkdirSync(results);
  const renamed = {
    ...read('result-pass/public-answers.json'),
    metricSet: 'renamed',
  };
  fs.writeFileSync(path.join(results, 'renamed.json'), JSON.stringify(renamed));
  const out = path.join(dir, 'out');
  execFileSync(process.execPath, [
    path.join(__dirname, 'perf-report.cjs'),
    'render',
    '--results',
    results,
    '--limits-head',
    path.join(fixtures, 'limits-base.json'),
    '--limits-base',
    path.join(fixtures, 'limits-base.json'),
    '--meta',
    JSON.stringify(meta),
    '--out',
    out,
  ]);
  const status = JSON.parse(
    fs.readFileSync(path.join(out, 'status.json'), 'utf8'),
  );
  assert.equal(status.state, 'failure');
  assert.match(status.description, /형식 오류/u);
  assert.match(
    fs.readFileSync(path.join(out, 'comment.md'), 'utf8'),
    /상한이 있는 지표 묶음이 결과에 없음: public-answers/u,
  );
  fs.rmSync(dir, { recursive: true });
});

// 독립 보안 리뷰 M1·M2: PR 쪽 상한 파일을 지우거나 비워서 판정을 끄는 길을 막는다.
function renderStatus({
  results = path.join(fixtures, 'result-over'),
  limitsHead,
  limitsBase,
}) {
  const out = fs.mkdtempSync(path.join(os.tmpdir(), 'perf-report-'));
  const args = [
    path.join(__dirname, 'perf-report.cjs'),
    'render',
    '--results',
    results,
    '--meta',
    JSON.stringify(meta),
    '--out',
    out,
  ];
  if (limitsHead !== undefined) {
    args.push('--limits-head', limitsHead);
  }

  if (limitsBase !== undefined) {
    args.push('--limits-base', limitsBase);
  }

  execFileSync(process.execPath, args);
  const status = JSON.parse(
    fs.readFileSync(path.join(out, 'status.json'), 'utf8'),
  );
  const body = fs.readFileSync(path.join(out, 'comment.md'), 'utf8');
  fs.rmSync(out, { recursive: true });
  return { status, body };
}

function writeLimits(mutate) {
  const limits = structuredClone(limitsBase);
  mutate(limits);
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'perf-limits-'));
  const file = path.join(dir, 'limits.json');
  fs.writeFileSync(file, JSON.stringify(limits));
  return file;
}

const baseLimitsFile = path.join(fixtures, 'limits-base.json');

test('M1: PR 쪽 상한에서 묶음을 통째로 지우면(metricSets 비움) 형식 오류다', () => {
  const head = writeLimits((limits) => {
    limits.metricSets = {};
  });
  const { status, body } = renderStatus({
    limitsHead: head,
    limitsBase: baseLimitsFile,
  });
  assert.equal(status.state, 'failure');
  assert.match(body, /PR에서 상한 묶음이 사라짐: public-answers/u);
});

test('M1: PR 쪽 상한에서 항목 하나를 지우면 형식 오류다', () => {
  const head = writeLimits((limits) => {
    delete limits.metricSets['public-answers'].limits['bytes.perRow'];
  });
  const { status, body } = renderStatus({
    limitsHead: head,
    limitsBase: baseLimitsFile,
  });
  assert.equal(status.state, 'failure');
  assert.match(body, /PR에서 상한이 사라짐: public-answers\/bytes\.perRow/u);
});

test('M1: PR 쪽 상한에서 params 를 지워도 base 의 측정 조건과 비교한다', () => {
  const head = writeLimits((limits) => {
    delete limits.metricSets['public-answers'].params;
  });
  const result = {
    ...read('result-pass/public-answers.json'),
    params: { n: 1 },
  };
  const judgment = report.judge({
    result,
    baseline,
    limitsHead: JSON.parse(fs.readFileSync(head, 'utf8')),
    limitsBase,
  });
  assert.equal(judgment.paramsMismatch, true);
  assert.equal(judgment.pass, false);
});

test('M1: metricSet 이름을 바꾸고 PR 쪽 상한을 비워도 base 에 있던 묶음이 결과에 없으면 형식 오류다', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'perf-renamed-'));
  fs.writeFileSync(
    path.join(dir, 'renamed.json'),
    JSON.stringify({
      ...read('result-over/public-answers.json'),
      metricSet: 'renamed',
    }),
  );
  const head = writeLimits((limits) => {
    limits.metricSets = {};
  });
  const { status } = renderStatus({
    results: dir,
    limitsHead: head,
    limitsBase: baseLimitsFile,
  });
  assert.equal(status.state, 'failure');
  fs.rmSync(dir, { recursive: true });
});

test('M1: 상한 값을 올리는 것은 PR 쪽 값으로 판정하고 "(변경)" 으로만 드러낸다', () => {
  const head = writeLimits((limits) => {
    limits.metricSets['public-answers'].limits['bytes.perRow'].max = 999;
  });
  const { status, body } = renderStatus({
    results: path.join(fixtures, 'result-pass'),
    limitsHead: head,
    limitsBase: baseLimitsFile,
  });
  assert.equal(status.state, 'success');
  assert.match(body, /175 bytes → 999 bytes \(변경\)/u);
});

test('M2: 상한 파일이 PR 과 base 양쪽 모두 없으면 형식 오류다', () => {
  const missing = path.join(os.tmpdir(), 'perf-limits-missing.json');
  const { status, body } = renderStatus({
    results: path.join(fixtures, 'result-pass'),
    limitsHead: missing,
    limitsBase: missing,
  });
  assert.equal(status.state, 'failure');
  assert.match(body, /상한 파일이 없음/u);
});
