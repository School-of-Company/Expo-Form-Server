#!/usr/bin/env node
'use strict';
/**
 * 성능 지표 결과(report/metric-schema.md)를 상한 파일로 판정하고 PR 댓글 본문과 커밋 상태 문구를 만든다.
 *
 * - 순수 계산만 한다. 네트워크·셸·PR 코드 실행은 하지 않는다(워크플로우가 맡는다).
 * - Node 표준 모듈에만 의존하고 지표 이름을 모른다. 다른 프로젝트에 그대로 복사해 쓸 수 있다.
 * - 결과 파일은 PR 코드가 만든 신뢰할 수 없는 입력이다. 검증한 뒤에도 댓글에 넣는 문자열은 모두 무력화한다.
 *
 * CLI:
 *   node perf-report.cjs render --results <dir> [--baseline <dir>] [--limits-head <file>] [--limits-base <file>]
 *                               [--format-error <text>] [--limits-error <text>] --meta <json> --out <dir>
 *   node perf-report.cjs should-write --meta <json> [--existing <file>] [--status-description <text>]
 *     (종료 코드 0 = 쓴다, 3 = 낡은 실행이라 건너뛴다)
 */
const fs = require('node:fs');
const path = require('node:path');

const MARKER = '<!-- perf-report -->';
const MAX_FILE_BYTES = 64 * 1024;
const MAX_FILES = 10;
const STATUS_MAX_CHARS = 140;
const CELL_MAX_CHARS = 120;

// ---------- 무력화 ----------

/** 표 칸·문장에 넣을 신뢰할 수 없는 문자열을 무력화한다: 백틱·멘션·링크·HTML·표 구분자·개행. */
function escapeCell(input, max = CELL_MAX_CHARS) {
  let text = String(input)
    .replaceAll(/[\u0000-\u001F\u007F\u2028\u2029]+/gu, ' ')
    .replaceAll('\\', '\\\\')
    .replaceAll('&', '&amp;')
    .replaceAll('#', '#\u200B')
    .replaceAll('`', 'ˋ')
    .replaceAll('@', '@\u200B')
    .replaceAll('|', '\\|')
    .replaceAll(/[[\]<>]/gu, (char) => `\\${char}`)
    .replaceAll(/:\/\//gu, ':\u200B//')
    .replaceAll(/www\./giu, (match) => `${match.slice(0, 3)}\u200B.`)
    .trim();
  const chars = Array.from(text);
  if (chars.length > max) {
    text = `${chars.slice(0, max - 1).join('')}…`;
  }

  return text;
}

// ---------- 검증 ----------

const isNonNeg = (value) => typeof value === 'number' && Number.isFinite(value) && value >= 0 && value <= 1e12;
const isStr = (value, max) => typeof value === 'string' && Array.from(value).length <= max;
const isPlainObject = (value) => typeof value === 'object' && value !== null && !Array.isArray(value);

/** 스키마 v1 검사. perf-result-schema.jq 와 같은 규칙이다. 오류 문구에는 입력 값을 넣지 않는다. */
function validateResult(json, { fileName } = {}) {
  const errors = [];
  const check = (condition, message) => {
    if (!condition) {
      errors.push(message);
    }
  };

  if (!isPlainObject(json)) {
    return { ok: false, errors: ['최상위가 객체가 아님'] };
  }

  check(json.schemaVersion === 1, 'schemaVersion이 1이 아님');
  check(typeof json.metricSet === 'string' && /^[a-z0-9-]{1,64}$/u.test(json.metricSet), 'metricSet 형식이 틀림');
  if (fileName !== undefined && errors.length === 0) {
    check(fileName === `${json.metricSet}.json`, '파일 이름과 metricSet이 다름');
  }

  check(isStr(json.title, 300), 'title이 없거나 너무 김');
  check(typeof json.stable === 'boolean', 'stable이 불리언이 아님');
  check(
    isPlainObject(json.params)
      && Object.keys(json.params).length <= 50
      && Object.values(json.params).every((value) => ['string', 'number', 'boolean'].includes(typeof value) && Array.from(String(value)).length <= 200),
    'params 형식이 틀림',
  );
  check(
    isPlainObject(json.env) && Object.keys(json.env).length <= 50 && Object.values(json.env).every((value) => isStr(value, 200)),
    'env 형식이 틀림',
  );
  check(
    isPlainObject(json.details)
      && Object.keys(json.details).length <= 20
      && Object.values(json.details).every((list) => Array.isArray(list) && list.length <= 500 && list.every((item) => isStr(item, 2000))),
    'details 형식이 틀림',
  );

  const { metrics } = json;
  if (!Array.isArray(metrics) || metrics.length < 1 || metrics.length > 100) {
    errors.push('metrics가 1~100개 배열이 아님');
    return { ok: false, errors };
  }

  for (const [index, metric] of metrics.entries()) {
    const at = `metrics[${index}]`;
    if (!isPlainObject(metric)) {
      errors.push(`${at}가 객체가 아님`);
      continue;
    }

    check(typeof metric.id === 'string' && /^[A-Za-z0-9._-]{1,100}$/u.test(metric.id), `${at}.id 형식이 틀림`);
    check(isStr(metric.label, 200), `${at}.label이 없거나 너무 김`);
    check(typeof metric.unit === 'string' && /^[A-Za-z0-9%/_-]{1,20}$/u.test(metric.unit), `${at}.unit 형식이 틀림`);
    check(isNonNeg(metric.value), `${at}.value가 0 이상의 유한한 수가 아님`);
    check(metric.kind === 'max' || metric.kind === 'invariant', `${at}.kind가 max·invariant가 아님`);
    if (metric.kind === 'invariant') {
      check(
        Array.isArray(metric.samples)
          && metric.samples.length >= 2
          && metric.samples.length <= 20
          && metric.samples.every((sample) => isPlainObject(sample) && isStr(sample.label, 100) && isNonNeg(sample.value)),
        `${at}.samples가 2~20개의 {label, value}가 아님`,
      );
    }
  }

  const ids = metrics.map((metric) => metric?.id);
  check(new Set(ids).size === ids.length, '지표 id가 겹침');
  return { ok: errors.length === 0, errors };
}

/** 상한 파일은 최소한의 모양만 본다. 틀리면 null 로 다루고 호출자가 형식 오류로 알린다. */
function validateLimits(json) {
  return isPlainObject(json)
    && json.schemaVersion === 1
    && isPlainObject(json.metricSets)
    && Object.values(json.metricSets).every((set) => isPlainObject(set)
      && (set.params === undefined || isPlainObject(set.params))
      && isPlainObject(set.limits)
      && Object.values(set.limits).every((limit) => isPlainObject(limit) && isNonNeg(limit.max)));
}

// ---------- 판정 ----------

const canonical = (value) => (Array.isArray(value)
  ? value.map(canonical)
  : (isPlainObject(value) ? Object.fromEntries(Object.keys(value).toSorted().map((key) => [key, canonical(value[key])])) : value));
const sameJson = (a, b) => JSON.stringify(canonical(a)) === JSON.stringify(canonical(b));
const sampleValues = (metric) => (metric.kind === 'invariant' ? metric.samples.map((sample) => sample.value) : [metric.value]);

function limitFor(limits, metricSet, id) {
  const max = limits?.metricSets?.[metricSet]?.limits?.[id]?.max;
  return isNonNeg(max) ? max : null;
}

/** 지표 묶음 하나를 판정한다. 기준선은 표시에만 쓰고 판정에 넣지 않는다. */
function judge({ result, baseline, limitsHead, limitsBase }) {
  const set = result.metricSet;
  const headSet = limitsHead?.metricSets?.[set];
  const baseSet = limitsBase?.metricSets?.[set];
  const baselineById = new Map((baseline?.metrics ?? []).map((metric) => [metric.id, metric]));
  // PR 쪽 상한에서 params 를 지워 검사를 피하지 못하게, 없으면 base 쪽 조건과 비교한다.
  const expectedParams = headSet?.params ?? baseSet?.params;
  const paramsMismatch = expectedParams !== undefined && !sameJson(expectedParams, result.params);
  let limitsChanged = !sameJson(headSet ?? null, baseSet ?? null);

  const rows = result.metrics.map((metric) => {
    const thisSamples = sampleValues(metric);
    const base = baselineById.get(metric.id);
    const comparable = base !== undefined && base.unit === metric.unit;
    const head = limitFor(limitsHead, set, metric.id);
    const before = limitFor(limitsBase, set, metric.id);
    const limit = head === null && before === null ? null : { head, base: before, changed: head !== before };

    let verdict = 'none';
    let reason = null;
    if (metric.kind === 'invariant' && !thisSamples.every((value) => value === metric.value)) {
      verdict = 'fail';
      reason = 'samples-differ';
    } else if (head !== null && metric.value > head) {
      verdict = 'fail';
      reason = 'over-limit';
    } else if (head !== null || metric.kind === 'invariant') {
      verdict = 'pass';
    }

    return {
      id: metric.id,
      label: metric.label,
      kind: metric.kind,
      unit: metric.unit,
      sampleLabels: metric.kind === 'invariant' ? metric.samples.map((sample) => sample.label) : [],
      thisPr: { value: metric.value, samples: thisSamples },
      baseline: comparable ? { value: base.value, samples: sampleValues(base) } : null,
      limit,
      verdict,
      reason,
      tag: base === undefined && baseline ? 'new' : null,
    };
  });

  const present = new Set(result.metrics.map((metric) => metric.id));
  const known = [...Object.keys(headSet?.limits ?? {}), ...baselineById.keys()];
  const missing = [...new Set(known)].filter((id) => !present.has(id));
  // 상한이 걸린 지표가 결과에서 빠지면 판정을 피한 것이라 실패로 본다.
  const missingLimited = missing.filter((id) => limitFor(limitsHead, set, id) !== null);
  limitsChanged ||= rows.some((row) => row.limit?.changed);

  return {
    metricSet: set,
    title: result.title,
    params: result.params,
    stable: result.stable,
    paramsMismatch,
    limitsChanged,
    rows,
    missing,
    missingLimited,
    detailsChanged: baseline ? !sameJson(baseline.details, result.details) : null,
    pass: result.stable && !paramsMismatch && missingLimited.length === 0 && rows.every((row) => row.verdict !== 'fail'),
  };
}

// ---------- 표시 ----------

function formatValue(value, unit) {
  if (unit === 'bytes' && value >= 1024) {
    return `${(value / 1024).toFixed(1)} KB`;
  }

  return unit === 'count' ? String(value) : `${value} ${escapeCell(unit, 20)}`;
}

function formatNumbers(numbers, unit) {
  return numbers.map((value) => formatValue(value, unit)).join(' / ');
}

function formatImpact(row) {
  if (row.baseline === null) {
    return '—';
  }

  const signed = (delta) => (delta > 0 ? `+${delta}` : String(delta));
  if (row.kind === 'invariant' && row.baseline.samples.length === row.thisPr.samples.length) {
    return row.thisPr.samples.map((value, index) => signed(value - row.baseline.samples[index])).join(' / ');
  }

  const delta = row.thisPr.value - row.baseline.value;
  if (row.unit === 'count' || row.baseline.value === 0) {
    return signed(delta);
  }

  const ratio = (delta / row.baseline.value) * 100;
  return `${ratio > 0 ? '+' : ''}${ratio.toFixed(1)}%`;
}

function formatLimit(row) {
  if (row.limit === null) {
    return '—';
  }

  const show = (value) => (value === null ? '—' : formatValue(value, row.unit));
  return row.limit.changed ? TEXT.limitChanged(show(row.limit.base), show(row.limit.head)) : show(row.limit.head);
}

/** 사람이 읽는 문구. 판정과 상관없이 말만 바꿀 때는 여기만 고친다. 함수 인자는 이미 무력화·서식된 값이다. */
const TEXT = {
  columns: {
    item: '항목',
    baseline: (branch) => `기존 (${branch})`,
    thisPr: '해당 PR',
    impact: '차이',
    limit: '상한',
    verdict: '통과 여부',
  },
  intro: '이 PR 때문에 API를 한 번 부를 때 나가는 쿼리나 응답 크기가 늘었는지 확인했어요.',
  baselineFrom: (ref, exact) => `기존 값: ${ref}에서 잰 값${exact ? '' : ' (이 PR의 base 커밋에는 측정 결과가 없어 가장 가까운 커밋 값을 씀)'}`,
  pass: '✅',
  noLimit: '— (상한 없음)',
  overLimit: (limit, value) => `❌ 상한을 넘었어요. (상한 ${limit}, 이 PR ${value})`,
  samplesDiffer: '❌ 조건에 따라 값이 달라졌어요. 늘 같아야 하는 항목이에요.',
  newMetric: ' (새 항목)',
  missingMetric: '(사라진 항목)',
  missingLimited: '❌ 상한이 있는 항목이 결과에서 빠졌어요.',
  limitChanged: (before, after) => `${before} → ${after} (변경)`,
  limitsFileChanged: '> ⚠️ 이 PR은 상한 파일(perf/limits.json)을 바꿉니다. "(변경)" 칸을 확인하세요.',
  unstable: '> ❌ 같은 실행 안에서 두 번 잰 값이 달라졌어요. 값을 믿을 수 없어요.',
  paramsMismatch: '> ❌ 측정 조건이 상한 파일에 적힌 조건과 달라요. 같은 상한으로 비교할 수 없어요.',
  rowsOmitted: (count) => `외 ${count}개 행 생략`,
  statusPass: (passed, unjudged) => `✅ 항목 ${passed}개 통과${unjudged > 0 ? `, 판정 안 함 ${unjudged}개` : ''}`,
  statusOverLimit: (label, limit, value) => `${label} 상한을 넘었어요 (상한 ${limit}, 이 PR ${value})`,
  statusSamplesDiffer: (label) => `${label} 조건마다 값이 다름`,
};

function renderTable(judgment, meta, maxRows = Infinity) {
  const columns = TEXT.columns;
  const lines = [
    `### ${escapeCell(judgment.metricSet, 64)}: ${escapeCell(judgment.title, 200)} ${judgment.pass ? '✅' : '❌'}`,
    '',
  ];
  if (!judgment.stable) {
    lines.push(TEXT.unstable, '');
  }

  if (judgment.paramsMismatch) {
    lines.push(TEXT.paramsMismatch, '');
  }

  lines.push(
    TEXT.intro,
    '',
    `| ${columns.item} | ${columns.baseline('develop')} | ${columns.thisPr} | ${columns.impact} | ${columns.limit} | ${columns.verdict} |`,
    '|---|---|---|---|---|---|',
  );
  // 실패한 행을 먼저 남기고, 넘친 행은 개수만 적는다.
  const ordered = judgment.rows.toSorted((a, b) => Number(b.verdict === 'fail') - Number(a.verdict === 'fail'));
  const shown = ordered.slice(0, maxRows);
  for (const row of shown) {
    const label = row.sampleLabels.length > 0
      ? `${escapeCell(row.label)} (${row.sampleLabels.map((text) => escapeCell(text, 40)).join(' / ')})`
      : escapeCell(row.label);
    const name = `${label} <sub>${escapeCell(row.id, 100)}</sub>${row.tag === 'new' ? TEXT.newMetric : ''}`;
    const verdict = row.verdict === 'fail'
      ? (row.reason === 'over-limit' ? TEXT.overLimit(formatValue(row.limit.head, row.unit), formatValue(row.thisPr.value, row.unit)) : TEXT.samplesDiffer)
      : (row.verdict === 'pass' ? TEXT.pass : TEXT.noLimit);
    lines.push(
      `| ${name} | ${row.baseline ? formatNumbers(row.baseline.samples, row.unit) : '—'} | ${formatNumbers(row.thisPr.samples, row.unit)} | ${formatImpact(row)} | ${formatLimit(row)} | ${verdict} |`,
    );
  }

  if (shown.length < judgment.rows.length) {
    lines.push(`| ${TEXT.rowsOmitted(judgment.rows.length - shown.length)} | | | | | |`);
  }

  for (const id of judgment.missing) {
    const failed = judgment.missingLimited.includes(id);
    lines.push(`| — <sub>${escapeCell(id, 100)}</sub> ${TEXT.missingMetric} | — | — | — | — | ${failed ? TEXT.missingLimited : '—'} |`);
  }

  const params = Object.entries(judgment.params)
    .map(([key, value]) => `${escapeCell(key, 40)}=${escapeCell(value, 40)}`)
    .join(', ');
  const details = judgment.detailsChanged === null ? '기준선 없음' : (judgment.detailsChanged ? '기준선과 다름' : '기준선과 같음');
  if (meta.baselineSha) {
    lines.push('', `<sub>${TEXT.baselineFrom(`develop@${meta.baselineSha.slice(0, 7)}`, meta.baselineExact)}</sub>`);
  }

  lines.push('', `details: ${details} · stable: ${judgment.stable ? '예' : '아니오'} · params: ${params}`);
  return lines.join('\n');
}

const SHA = /^[0-9a-f]{40}$/u;
const RUN_URL = /^https:\/\/github\.com\/[\w.-]+\/[\w.-]+\/actions\/runs\/\d+$/u;

function metaLine(meta) {
  return `<!-- perf-meta sha=${meta.sha} run=${meta.run} attempt=${meta.attempt} base=${meta.base ?? '-'} -->`;
}

const COMMENT_MAX_CHARS = 60_000;

/** 댓글 본문. GitHub 댓글 한도(65,536자)를 넘지 않게 표 행을 줄여 다시 만들고, 그래도 길면 자른다. */
function renderComment(input) {
  for (const maxRows of [Infinity, 30, 10, 0]) {
    const body = renderCommentWith(input, maxRows);
    if (body.length <= COMMENT_MAX_CHARS) {
      return body;
    }
  }

  return `${renderCommentWith(input, 0).slice(0, COMMENT_MAX_CHARS)}\n\n(본문이 길어 잘렸습니다)\n`;
}

function renderCommentWith({ judgments, meta, formatErrors = [], measureFailed = false }, maxRows) {
  const lines = [MARKER, metaLine(meta), ''];
  if (judgments.some((judgment) => judgment.limitsChanged)) {
    lines.push(TEXT.limitsFileChanged, '');
  }

  if (measureFailed) {
    const link = RUN_URL.test(meta.runUrl ?? '') ? ` [측정 실행](${meta.runUrl})` : '';
    lines.push(`### 측정 실패 ❌`, '', `측정 워크플로우가 성공하지 않았습니다.${link}`, '');
  }

  if (formatErrors.length > 0) {
    lines.push('### 측정 결과 형식 오류 ❌', '');
    for (const error of formatErrors.slice(0, 10)) {
      lines.push(`- ${escapeCell(error, 200)}`);
    }

    if (formatErrors.length > 10) {
      lines.push(`- 외 ${formatErrors.length - 10}건`);
    }

    lines.push('');
  }

  for (const judgment of judgments) {
    lines.push(renderTable(judgment, meta, maxRows), '');
  }

  lines.push(`<sub>run ${meta.run}.${meta.attempt} · 측정 ${meta.sha.slice(0, 7)}${meta.baselineSha ? ` · 기준선 ${meta.baselineSha.slice(0, 7)}` : ''}</sub>`);
  return `${lines.join('\n')}\n`;
}

function truncateChars(text, max) {
  const chars = Array.from(text);
  return chars.length <= max ? text : `${chars.slice(0, max - 1).join('')}…`;
}

/** 커밋 상태. description 끝의 run=<id>.<attempt> 는 자르지 않는다. */
function renderStatus({ judgments, meta, formatErrors = [], measureFailed = false }) {
  const suffix = ` · run=${meta.run}.${meta.attempt}`;
  const failures = [];
  if (measureFailed) {
    failures.push('측정 실패');
  }

  if (formatErrors.length > 0) {
    failures.push('측정 결과 형식 오류');
  }

  for (const judgment of judgments) {
    const items = [];
    if (!judgment.stable) {
      items.push('stable=false');
    }

    if (judgment.paramsMismatch) {
      items.push('형식 오류(params 다름)');
    }

    for (const id of judgment.missingLimited) {
      items.push(`${id} 사라짐`);
    }

    for (const row of judgment.rows.filter((candidate) => candidate.verdict === 'fail')) {
      const label = truncateChars(row.label, 40);
      items.push(row.reason === 'samples-differ'
        ? TEXT.statusSamplesDiffer(label)
        : TEXT.statusOverLimit(label, formatValue(row.limit.head, row.unit), formatValue(row.thisPr.value, row.unit)));
    }

    if (items.length > 0) {
      failures.push(`${judgment.metricSet}: ${items.join(', ')}`);
    }
  }

  const state = failures.length === 0 ? 'success' : 'failure';
  const rows = judgments.flatMap((judgment) => judgment.rows);
  const passed = rows.filter((row) => row.verdict === 'pass').length;
  const unjudged = rows.length - passed;
  const head = state === 'success'
    ? TEXT.statusPass(passed, unjudged)
    : `❌ ${failures.join('; ')}`;
  const room = STATUS_MAX_CHARS - Array.from(suffix).length;
  return { state, description: `${truncateChars(head, room)}${suffix}` };
}

// ---------- 낡은 실행 비교 ----------

function parseMeta(body) {
  const match = /^<!-- perf-meta sha=([0-9a-f]{40}) run=(\d+) attempt=(\d+) /mu.exec(String(body ?? ''));
  return match ? { sha: match[1], run: Number(match[2]), attempt: Number(match[3]) } : null;
}

function parseStatusRun(description) {
  const match = / · run=(\d+)\.(\d+)$/u.exec(String(description ?? ''));
  return match ? { run: Number(match[1]), attempt: Number(match[2]) } : null;
}

/**
 * run, attempt 를 숫자로 비교해 더 새롭거나 같을 때만 쓴다. sha 와 상관없이 비교한다: 댓글은 PR 하나에 하나라,
 * head 확인과 쓰기 사이에 끼어든 낡은 실행이 새 결과를 덮지 않게 한다(run id 는 저장소 안에서 커진다).
 */
function shouldWrite(existing, meta) {
  if (existing === null) {
    return true;
  }

  return meta.run > existing.run || (meta.run === existing.run && meta.attempt >= existing.attempt);
}

// ---------- 파일 읽기와 CLI ----------

/** 폴더의 결과 파일을 읽고 검증한다. 신뢰할 수 없는 입력이라 크기·개수를 먼저 본다. */
function loadResults(dir) {
  const errors = [];
  if (!dir || !fs.existsSync(dir)) {
    return { results: [], errors: ['결과 파일이 없음'] };
  }

  const names = fs.readdirSync(dir).filter((name) => !name.startsWith('.'));
  if (names.length === 0 || names.length > MAX_FILES) {
    return { results: [], errors: [`결과 파일 개수가 1~${MAX_FILES}개가 아님(${names.length}개)`] };
  }

  const results = [];
  for (const name of names.toSorted()) {
    const file = path.join(dir, name);
    const stat = fs.lstatSync(file);
    if (!stat.isFile() || !name.endsWith('.json')) {
      errors.push('JSON 파일이 아닌 항목이 있음');
      continue;
    }

    if (stat.size > MAX_FILE_BYTES) {
      errors.push(`결과 파일이 ${MAX_FILE_BYTES}바이트보다 큼`);
      continue;
    }

    let json;
    try {
      json = JSON.parse(fs.readFileSync(file, 'utf8'));
    } catch {
      errors.push('결과 파일이 JSON이 아님');
      continue;
    }

    const checked = validateResult(json, { fileName: name });
    if (checked.ok) {
      results.push(json);
    } else {
      errors.push(...checked.errors);
    }
  }

  return { results, errors };
}

function readJsonOrNull(file) {
  if (!file || !fs.existsSync(file) || fs.statSync(file).size === 0) {
    return null;
  }

  try {
    const json = JSON.parse(fs.readFileSync(file, 'utf8'));
    return json === null ? undefined : json;
  } catch {
    return undefined;
  }
}

function parseArgs(argv) {
  const args = {};
  for (let index = 0; index < argv.length; index += 2) {
    args[argv[index].replace(/^--/u, '')] = argv[index + 1] ?? '';
  }

  return args;
}

function parseMetaArg(raw) {
  const meta = JSON.parse(raw);
  if (!SHA.test(meta.sha) || !Number.isSafeInteger(meta.run) || !Number.isSafeInteger(meta.attempt)) {
    throw new Error('meta 형식이 틀림');
  }

  for (const key of ['base', 'baselineSha']) {
    if (meta[key] !== undefined && meta[key] !== null && !SHA.test(meta[key])) {
      throw new Error(`meta.${key} 형식이 틀림`);
    }
  }

  return meta;
}

function render(args) {
  const meta = parseMetaArg(args.meta);
  const measureFailed = meta.measureConclusion !== undefined && meta.measureConclusion !== 'success';
  const { results, errors } = measureFailed ? { results: [], errors: [] } : loadResults(args.results);
  // 워크플로우가 먼저 한 검사(jq -e, 아티팩트 크기)의 실패 사유. 고정 문구만 넘어온다.
  if (!measureFailed && args['format-error']) {
    errors.unshift(args['format-error']);
  }
  const baselines = new Map(loadResults(args.baseline).results.map((json) => [json.metricSet, json]));
  if (baselines.size === 0) {
    meta.baselineSha = undefined;
  }

  const limitsHead = readJsonOrNull(args['limits-head']);
  const limitsBase = readJsonOrNull(args['limits-base']);
  if (limitsHead !== null && (limitsHead === undefined || !validateLimits(limitsHead))) {
    errors.push('PR의 상한 파일 형식이 틀림');
  }

  if (args['limits-error']) {
    errors.push(args['limits-error']);
  }

  // base 에 상한이 있는데 PR 쪽 상한 파일이 없으면 판정이 모두 꺼지므로 형식 오류로 본다.
  if (limitsHead === null && limitsBase !== null) {
    errors.push('PR에서 상한 파일이 사라짐');
  }

  // 상한 파일이 양쪽 다 없으면 아무것도 판정하지 않고 통과하므로 형식 오류로 본다.
  if (limitsHead === null && limitsBase === null) {
    errors.push('상한 파일이 없음');
  }

  const validBase = limitsBase && validateLimits(limitsBase) ? limitsBase : null;
  const validHead = limitsHead && validateLimits(limitsHead) ? limitsHead : null;
  // base 에 있던 묶음이나 상한 항목을 PR 쪽에서 지우면 그 판정이 꺼지므로 형식 오류로 본다. 값을 바꾸는 것은
  // "(변경)" 표시와 경고로 드러내고 PR 쪽 값으로 판정한다.
  if (validHead && validBase) {
    for (const [set, baseSet] of Object.entries(validBase.metricSets)) {
      const headSet = validHead.metricSets[set];
      if (headSet === undefined) {
        errors.push(`PR에서 상한 묶음이 사라짐: ${set}`);
        continue;
      }

      for (const id of Object.keys(baseSet.limits).filter((key) => headSet.limits[key] === undefined)) {
        errors.push(`PR에서 상한이 사라짐: ${set}/${id}`);
      }
    }
  }

  // 상한이 있는 묶음이 결과에서 통째로 빠지면(예: metricSet 이름 변경) 판정을 피한 것이라 형식 오류로 본다.
  if ((validHead || validBase) && errors.length === 0 && !measureFailed) {
    const present = new Set(results.map((result) => result.metricSet));
    const limited = new Set([...Object.keys(validHead?.metricSets ?? {}), ...Object.keys(validBase?.metricSets ?? {})]);
    for (const set of [...limited].filter((name) => !present.has(name))) {
      errors.push(`상한이 있는 지표 묶음이 결과에 없음: ${set}`);
    }
  }

  const judgments = errors.length > 0
    ? []
    : results.map((result) => judge({ result, baseline: baselines.get(result.metricSet) ?? null, limitsHead: validHead, limitsBase: validBase }));
  const input = { judgments, meta, formatErrors: errors, measureFailed };

  fs.mkdirSync(args.out, { recursive: true });
  fs.writeFileSync(path.join(args.out, 'comment.md'), renderComment(input));
  fs.writeFileSync(path.join(args.out, 'status.json'), `${JSON.stringify(renderStatus(input))}\n`);
}

function main(argv) {
  const [command, ...rest] = argv;
  const args = parseArgs(rest);
  if (command === 'render') {
    render(args);
    return 0;
  }

  if (command === 'should-write') {
    const meta = parseMetaArg(args.meta);
    const fromComment = args.existing && fs.existsSync(args.existing) ? parseMeta(fs.readFileSync(args.existing, 'utf8')) : null;
    const fromStatus = parseStatusRun(args['status-description']);
    const ok = shouldWrite(fromComment, meta) && shouldWrite(fromStatus === null ? null : { ...fromStatus, sha: meta.sha }, meta);
    return ok ? 0 : 3;
  }

  process.stderr.write('사용: perf-report.cjs render|should-write ...\n');
  return 2;
}

if (require.main === module) {
  process.exitCode = main(process.argv.slice(2));
}

module.exports = {
  MARKER,
  escapeCell,
  validateResult,
  validateLimits,
  judge,
  renderComment,
  renderStatus,
  parseMeta,
  parseStatusRun,
  shouldWrite,
  loadResults,
  main,
};
