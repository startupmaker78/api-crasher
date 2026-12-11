import { bind, localize, numeral, setupLanguages, t, utc, utcDate } from './i18n.js';
import { catalogMakerMark } from './model-branding.js';
import { candidateModels, snapshotDate, communityDate } from './model-candidates.js';

const view = document.querySelector('#view');
const steps = [...document.querySelectorAll('.steps li')];
const initial = view.firstElementChild.cloneNode(true);
const errorKeys = new Set(`unsupported_provider gateway_unavailable catalog_unavailable invalid_key test_key_required key_limits_required
key_expiring budget_exhausted provider_denied provider_rate_limit provider_response outcome_unknown storage_unavailable
model_unavailable busy live_disabled run_already_submitted run_interrupted unavailable`.split(/\s+/));
const knownError = (key, fallback = 'unavailable') => errorKeys.has(key) ? key : fallback;

const el = (tag, cls, text) => {
  const node = document.createElement(tag);
  if (cls) node.className = cls;
  if (text !== undefined) node.textContent = text;
  return node;
};
const loc = (tag, cls, key, params) => bind(el(tag, cls), key, params);
const profileNames = { 'core-short/v1': 'API Crasher Core', 'mmlu-short/v1': 'MMLU', 'reasoning-pilot/v1': 'API Crasher Reasoning (Pilot)' };
function button(key, activate, primary = false) {
  const control = loc('button', primary ? 'btn btn--primary full-button' : 'back', key);
  control.type = 'button';
  control.addEventListener('click', activate);
  return control;
}
function screen(step, content) {
  steps.forEach((item, index) => {
    if (step === index) item.setAttribute('aria-current', 'step');
    else item.removeAttribute('aria-current');
  });
  view.replaceChildren(content);
  localize(content);
  const heading = content.querySelector('h2');
  heading.focus({ preventScroll: true });
  const rect = heading.getBoundingClientRect();
  if (rect.top < 74 || rect.bottom > innerHeight - 24) heading.scrollIntoView({ block: 'center' });
}
function section(title, intro, params) {
  const content = el('section', 'view-section');
  const heading = loc('h2', '', title);
  heading.id = 'active-title';
  heading.tabIndex = -1;
  content.setAttribute('aria-labelledby', heading.id);
  content.append(heading, loc('p', 'view-intro', intro, params));
  return content;
}
async function post(path, body, signal) {
  const response = await fetch(path, {
    method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body), redirect: 'error', cache: 'no-store', signal,
  });
  if (!response.ok) {
    const data = await response.json().catch(() => ({}));
    throw new Error(data.error ?? 'unavailable');
  }
  return response;
}

let connection = null;
let connecting = null;
let running = null;
function reset(note) {
  connection = null;
  const first = initial.cloneNode(true);
  first.querySelector('button').disabled = false;
  if (note) {
    const status = first.querySelector('#connection-status');
    status.hidden = false;
    bind(status, note);
  }
  screen(0, first);
}

if (await setupLanguages()) {
  view.querySelector('button').disabled = false;
  for (const count of document.querySelectorAll('[data-check-count]')) bind(count, () => numeral(Number(count.dataset.checkCount)));
  void updateGitHubStars();
}
async function updateGitHubStars() {
  try {
    const response = await fetch('https://api.github.com/repos/startupmaker78/api-crasher', {
      credentials: 'omit', referrerPolicy: 'no-referrer', redirect: 'error', signal: AbortSignal.timeout(4000),
    });
    if (!response.ok) return;
    const { stargazers_count: stars } = await response.json();
    if (!Number.isSafeInteger(stars) || stars < 0) return;
    const link = document.querySelector('.github-star');
    const count = link.querySelector('.github-count');
    const label = () => `${t('githubStar')} · ${numeral(stars)}`;
    bind(link, label, undefined, 'aria-label');
    bind(link, label, undefined, 'title');
    bind(count, () => numeral(stars, stars >= 10_000 ? { notation: 'compact' } : undefined));
    count.hidden = false;
  } catch {
    // Keep the GitHub link usable when its count isn't available.
  }
}
const strip = document.querySelector('#model-strip');
strip.setAttribute('data-motion-ready', '');

const candidatePanel = document.querySelector('#model-candidates');
const candidateSearch = candidatePanel.querySelector('#candidate-search');
const candidateProfile = candidatePanel.querySelector('#candidate-profile');
const candidateResults = candidatePanel.querySelector('#candidate-results');
const candidateEmpty = candidatePanel.querySelector('#candidate-empty');
const candidateDate = candidatePanel.querySelector('#candidate-date');
const candidateRange = candidatePanel.querySelector('#candidate-range');
const candidatePrev = candidatePanel.querySelector('#candidate-prev');
const candidateNext = candidatePanel.querySelector('#candidate-next');
const candidatePageSize = 6;
const developerNames = new Map([
  ['openai', 'OpenAI'], ['qwen', 'Qwen'], ['mistralai', 'Mistral AI'], ['google', 'Google'], ['meta-llama', 'Meta'],
  ['anthropic', 'Anthropic'], ['deepseek', 'DeepSeek'], ['minimax', 'MiniMax'], ['z-ai', 'Z.ai'],
]);
for (const [time, date] of [[candidateDate, snapshotDate], [candidatePanel.querySelector('#community-date'), communityDate]]) {
  time.dateTime = date;
  bind(time, () => utcDate(date));
  bind(time, () => utc(date), undefined, 'title');
}
bind(candidatePanel.querySelector('#candidate-count'), () => numeral(candidateModels.length));
const candidateStatus = { standard: 'catalogStandard', pilot: 'catalogPilot', listed: 'catalogListed' };
const candidateRows = candidateModels.map(([id, name, source, status]) => ({ id, name, source, status,
  text: `${name} ${id} ${source === 'or' ? 'OpenRouter' : 'Featherless'}`.toLowerCase() }));
function renderCandidate({ id, name, source, status }) {
  const namespace = id.split('/')[0];
  const row = el('li', 'candidate-card');
  const provider = el('bdi', 'candidate-maker', source === 'or' ? 'OpenRouter' : 'Featherless');
  const title = el('bdi', 'candidate-name', source === 'or' && developerNames.has(namespace) ? name.replace(/^[^:]+: /, '') : name);
  const modelId = el('code', '', id);
  modelId.dir = 'ltr';
  const badge = loc('span', 'candidate-badge', candidateStatus[status]);
  badge.dataset.status = status;
  row.append(provider, title, modelId, badge);
  return row;
}
let matchingCandidates = candidateRows;
let candidatePage = 0;
function renderCandidates() {
  const start = candidatePage * candidatePageSize;
  const end = Math.min(start + candidatePageSize, matchingCandidates.length);
  candidateResults.replaceChildren(...matchingCandidates.slice(start, end).map(renderCandidate));
  candidateResults.hidden = end === 0;
  candidateEmpty.hidden = end !== 0;
  candidatePrev.setAttribute('aria-disabled', String(start === 0));
  candidateNext.setAttribute('aria-disabled', String(end === matchingCandidates.length));
  bind(candidateRange, () => end ? `${numeral(start + 1)}–${numeral(end)} / ${numeral(matchingCandidates.length)}` : numeral(0));
}
function filterCandidates() {
  const words = candidateSearch.value.trim().toLowerCase().split(/\s+/);
  const filter = candidateProfile.value;
  matchingCandidates = candidateRows.filter(({ text, source, status }) =>
    (!filter || filter === status || filter === source) && words.every(word => text.includes(word)));
  candidatePage = 0;
  renderCandidates();
}
candidateSearch.addEventListener('input', filterCandidates);
candidateProfile.addEventListener('change', filterCandidates);
for (const [control, step] of [[candidatePrev, -1], [candidateNext, 1]]) {
  control.disabled = false;
  control.addEventListener('click', () => {
    if (control.getAttribute('aria-disabled') === 'true') return;
    candidatePage += step;
    renderCandidates();
    const bounds = candidateResults.getBoundingClientRect();
    if (bounds.top < 74) candidateResults.scrollIntoView({ block: 'start' });
  });
}
renderCandidates();
candidatePanel.querySelector('#candidate-filter').hidden = false;
candidatePanel.querySelector('#candidate-toolbar').hidden = false;

view.addEventListener('submit', async (event) => {
  if (event.target.id !== 'connect') return;
  event.preventDefault();
  if (connecting) return;
  const form = event.target;
  const status = form.querySelector('#connection-status');
  const submit = form.querySelector('button');
  const endpoint = form.querySelector('#endpoint');
  const key = form.querySelector('#key');
  for (const field of [endpoint, key]) {
    field.removeAttribute('aria-invalid');
    form.querySelector(`#${field.id}-error`).hidden = true;
  }
  for (const [field, code] of [[endpoint, 'unsupported_provider'], [key, 'invalid_key']]) {
    if (field.validity.valid) continue;
    const notice = form.querySelector(`#${field.id}-error`);
    field.setAttribute('aria-invalid', 'true');
    notice.hidden = false;
    bind(notice, code);
    status.hidden = false;
    bind(status, 'highlighted');
    field.focus();
    return;
  }
  const credentials = { baseUrl: endpoint.value.trim(), apiKey: key.value.trim() };
  const controller = new AbortController();
  connecting = controller;
  submit.disabled = true;
  status.hidden = false;
  bind(status, 'checking');
  try {
    const response = await post('/api/models', credentials, controller.signal);
    const catalog = await response.json();
    if (controller.signal.aborted) return;
    connection = credentials;
    key.value = '';
    showModels(catalog);
  } catch (error) {
    if (controller.signal.aborted) return;
    const field = ['unsupported_provider', 'catalog_unavailable'].includes(error.message) ? endpoint :
      ['invalid_key', 'test_key_required', 'key_limits_required', 'budget_exhausted'].includes(error.message) ? key : null;
    const text = knownError(error.message);
    bind(status, field ? 'highlighted' : text);
    if (field) {
      const notice = form.querySelector(`#${field.id}-error`);
      notice.hidden = false;
      bind(notice, text);
      field.setAttribute('aria-invalid', 'true');
      field.focus();
    }
  } finally {
    if (connecting === controller) connecting = null;
    submit.disabled = false;
  }
});

function showModels(catalog) {
  const selected = new Set();
  const profiles = catalog.profiles ?? [{ id: 'mmlu-short/v1', casesPerModel: catalog.casesPerModel }];
  const profilePicker = el('select');
  profilePicker.id = 'benchmark-profile';
  const profileLabel = loc('label', '', 'benchmark');
  profileLabel.htmlFor = profilePicker.id;
  const profileField = el('div', 'field');
  profileField.append(profileLabel, profilePicker);
  for (const profile of profiles) {
    const option = loc('option', '', () => `${profileNames[profile.id]} · ${numeral(profile.casesPerModel)} ${t('fixedQuestions')}`);
    option.value = profile.id;
    profilePicker.append(option);
  }
  if (profiles.some(({ id }) => id === 'core-short/v1')) profilePicker.value = 'core-short/v1';
  const activeProfile = () => profiles.find(({ id }) => id === profilePicker.value);
  const isSupported = (model, profile) => model.supportedProfiles?.includes(profile.id) ?? model.supported;
  const content = section('choose', 'catalog', { provider: catalog.providerName, count: catalog.models.length });
  const search = el('input');
  search.id = 'model-search';
  search.type = 'search';
  const searchLabel = loc('label', '', 'search');
  searchLabel.htmlFor = search.id;
  const searchField = el('div', 'field');
  searchField.append(searchLabel, search);
  const rows = el('fieldset', 'model-list live-models');
  rows.append(loc('legend', '', 'modelsToTest'));
  const empty = loc('p', 'view-note', 'empty');
  empty.setAttribute('role', 'status');
  const budget = el('p', 'view-note');
  budget.id = 'run-budget';
  budget.setAttribute('role', 'status');
  const consent = (text) => {
    const label = el('label', 'check-row');
    const input = el('input');
    input.type = 'checkbox';
    label.append(input, loc('span', '', text));
    return { label, input };
  };
  const confirm = consent('confirm');
  const share = consent('share');
  const go = button('go', () => void run(catalog, activeProfile(), [...selected], share.input.checked), true);
  const entries = [];
  let markNote;
  function refresh() {
    let visible = 0;
    let visibleMark = false;
    const query = search.value.trim().toLowerCase();
    const profile = activeProfile();
    const maximum = profile.maxModels ?? catalog.maxModels;
    for (const entry of entries) {
      const { id, baseline, status, label, input, mark } = entry;
      const supported = isSupported(entry, profile);
      label.hidden = !id.toLowerCase().includes(query);
      if (!label.hidden) {
        visible++;
        if (mark.firstElementChild) visibleMark = true;
      }
      input.disabled = !supported || (selected.size >= maximum && !selected.has(id));
      if (status.dataset.profile !== profile.id) {
        status.dataset.profile = profile.id;
        bind(status, () => supported ? `${numeral(profile.casesPerModel)} ${t('fixedQuestions')}${baseline && profile.id === 'mmlu-short/v1' ? ` · ${t('baselineReady')}` : ''}` : t('ineligible'));
      }
    }
    empty.hidden = visible > 0;
    if (markNote) {
      markNote.hidden = !visibleMark;
      if (visibleMark) rows.setAttribute('aria-describedby', markNote.id);
      else rows.removeAttribute('aria-describedby');
    }
    const count = selected.size * profile.casesPerModel;
    const params = { selected: selected.size, max: maximum, count };
    const tokens = selected.size * (profile.maxOutputTokensPerModel ?? 0);
    bind(budget, () => !count ? t('selectMax', params) : t('selection', params) + (tokens ? ` ${t('outputCap', { tokens })}` : ''));
    go.disabled = !count || !confirm.input.checked;
  }
  for (const { id, supported, supportedProfiles, baseline } of catalog.models) {
    const label = el('label', 'model-row');
    const input = el('input');
    input.type = 'checkbox';
    input.addEventListener('change', () => {
      if (input.checked) selected.add(id);
      else selected.delete(id);
      refresh();
    });
    const identity = el('span', 'model-identity');
    const mark = el('span', 'model-mark');
    mark.setAttribute('aria-hidden', 'true');
    const src = catalogMakerMark(catalog.provider, { id, supported });
    if (src) {
      const logo = el('img');
      logo.alt = '';
      logo.width = 32;
      logo.height = 32;
      logo.addEventListener('error', () => {
        logo.remove();
        refresh();
      }, { once: true });
      logo.src = src;
      mark.append(logo);
    }
    const name = el('code', '', id);
    name.dir = 'ltr';
    identity.append(mark, name);
    const status = el('small');
    label.append(input, identity, status);
    rows.append(label);
    entries.push({ id, supported, supportedProfiles, baseline, status, label, input, mark });
  }
  if (profiles.length > 1) content.append(profileField);
  content.append(searchField);
  if (entries.some(({ mark }) => mark.firstElementChild)) {
    markNote = el('p', 'view-note model-mark-note');
    markNote.id = 'model-mark-note';
    const credit = el('a', '', 'OpenAI');
    credit.href = '/assets/model-marks/NOTICE.txt';
    credit.dir = 'ltr';
    markNote.append(loc('span', '', 'catalogMakerMarks'), ' ', credit);
    content.append(markNote);
  }
  search.addEventListener('input', refresh);
  profilePicker.addEventListener('change', () => {
    const profile = activeProfile();
    const maximum = profile.maxModels ?? catalog.maxModels;
    let remaining = maximum;
    for (const id of selected) {
      const entry = entries.find(entry => entry.id === id);
      if (remaining > 0 && isSupported(entry, profile)) remaining--;
      else { selected.delete(id); entry.input.checked = false; }
    }
    confirm.input.checked = false;
    refresh();
  });
  confirm.input.addEventListener('change', refresh);
  refresh();
  content.append(rows, empty, budget);
  if (!catalog.budgetVerified) content.append(loc('p', 'field-error', 'unverified'));
  content.append(confirm.label, share.label, go, button('change', () => reset()));
  screen(1, content);
}

async function run(catalog, profile, modelIds, shareAggregates) {
  if (!connection || running) return;
  const runId = crypto.randomUUID();
  const body = { ...connection, runId, modelIds, confirmed: true, shareAggregates, benchmarkId: profile.id };
  connection = null;
  const controller = new AbortController();
  running = controller;
  const maximum = modelIds.length * profile.casesPerModel;
  const content = section('running', 'runningModels', { provider: catalog.providerName, count: modelIds.length });
  let completed = 0;
  const progressText = () => `${numeral(completed)} / ${numeral(maximum)}`;
  const count = loc('p', 'progress-number', progressText);
  const meter = el('progress');
  meter.max = maximum;
  meter.value = 0;
  bind(meter, 'progress', undefined, 'aria-label');
  let currentModel = null;
  const status = loc('p', 'view-note', () => currentModel ?? t('preflight'));
  status.setAttribute('role', 'status');
  content.append(count, meter, status, button('stop', () => {
    controller.abort();
    reset('run_interrupted');
  }));
  screen(1, content);
  try {
    const pending = post('/api/run', body, controller.signal);
    delete body.apiKey;
    const response = await pending;
    let buffer = '';
    for await (const chunk of response.body.pipeThrough(new TextDecoderStream())) {
      if (controller.signal.aborted) return;
      buffer += chunk;
      let end;
      while ((end = buffer.indexOf('\n')) >= 0) {
        const event = JSON.parse(buffer.slice(0, end));
        buffer = buffer.slice(end + 1);
        if (event.type === 'report') return showReport(event.report);
        if (event.type === 'progress') {
          completed = event.completed;
          count.textContent = progressText();
          meter.value = event.completed;
          if (event.model && currentModel !== event.model) { currentModel = event.model; status.textContent = currentModel; }
        }
      }
    }
    throw new Error('run_interrupted');
  } catch (error) {
    if (!controller.signal.aborted) reset(knownError(error.message, 'run_interrupted'));
  } finally {
    if (running === controller) running = null;
  }
}

function download(report) {
  const url = URL.createObjectURL(new Blob([JSON.stringify(report, null, 2)], { type: 'application/json' }));
  const link = el('a');
  link.href = url;
  link.download = 'api-crasher-results.json';
  document.body.append(link);
  link.click();
  link.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

function showReport(report) {
  const profileName = profileNames[report.benchmark?.id];
  const content = section('report', () => [profileName, report.providerName, utc(report.finishedAt)].filter(Boolean).join(' · '));
  const rulesOnly = Boolean(report.benchmark?.sections);
  content.append(loc('p', 'view-note', report.benchmark?.id === 'core-short/v1' ? 'coreIntro' : rulesOnly ? 'rulesOnly' : 'reportIntro'));
  const topicKeys = { 'Elementary mathematics': 'math', 'Formal logic': 'logic', 'High school statistics': 'stats', math: 'math', logic: 'logic', json: 'jsonOutput', instructions: 'instructionFollowing', multilingual: 'multilingual' };
  if (report.stopped) {
    content.append(loc('p', 'field-error', knownError(report.stopped, 'run_interrupted')));
    if (report.interruptedCase) content.append(loc('p', 'view-note', 'stoppedAt', report.interruptedCase));
  }
  if (!report.saved) content.append(loc('p', 'field-error', 'notSaved'));
  for (const [index, model] of report.models.entries()) {
    const details = el('details', 'report-details live-result');
    details.open = index === 0;
    const summary = el('summary');
    const name = el('code', '', model.id);
    name.dir = 'ltr';
    summary.append(name, loc('span', 'view-note', () => model.status === 'not_run' ? t('notRun') :
      t('modelScore', { correct: model.correct, wrong: model.mismatches, unscorable: model.unscorable }) +
      (model.status === 'incomplete' ? ` · ${t('incomplete')}` : '')));
    details.append(summary);
    const comparison = model.comparison;
    const baseline = { no_baseline: 'noBaseline', incomplete: 'baselineIncomplete', version_unverified: 'versionUnverified',
      same_on_cases: 'baselineDiff', different_on_cases: 'baselineDiff' }[comparison.status] ?? 'noBaseline';
    const scored = model.correct + model.mismatches;
    const { planned, correct, scorable, accuracy } = model.taskResults ?? { planned: report.casesPerModel,
      correct: model.correct, scorable: scored, accuracy: scored ? model.correct / scored : null };
    const evidence = el('dl', 'result-evidence');
    for (const [heading, text] of [
      ['evidenceScore', () => `${t('scoreLine', { planned, correct, scored: scorable })} · ${accuracy === null ? t('scoreNoAccuracy') : t('scoreAccuracy', { accuracy: numeral(accuracy, { style: 'percent', maximumFractionDigits: 1 }) })}`],
      ['evidenceComparison', () => t(baseline, { count: comparison.changedCases?.length, baseline: comparison.baselineId })],
      ['evidenceProvenance', 'reportProvenance'],
    ]) {
      const item = el('div');
      item.append(loc('dt', '', heading), loc('dd', '', text));
      evidence.append(item);
    }
    details.append(evidence);
    if (rulesOnly) {
      const scores = el('dl', 'core-scores');
      for (const [topic, planned] of Object.entries(report.benchmark.sections)) {
        const correct = model.cases.filter(item => item.topic === topic && item.outcome === 'correct').length;
        scores.append(loc('dt', '', topicKeys[topic]), loc('dd', '', () => `${numeral(correct)} / ${numeral(planned)}`));
      }
      details.append(scores);
    }
    const list = el('div', 'case-list');
    const changed = new Set(comparison.changedCases ?? []);
    for (const item of model.cases) {
      const row = el('div', 'case-item');
      if (item.outcome === 'mismatch' || changed.has(item.id)) row.dataset.alert = '';
      const topic = topicKeys[item.topic];
      const outcome = { correct: 'passed', mismatch: 'mismatch', unscorable: 'unscorable' }[item.outcome];
      row.append(loc('strong', '', () => `${topic ? t(topic) : item.topic} · ${item.id}`), loc('p', 'view-note', () => rulesOnly ? t(outcome) :
        `${item.outcome === 'mismatch' ? `${t('mismatch')} · ` : ''}${t('caseResult', { expected: item.expected, answer: item.choice ?? t('unscorable') })}`));
      if (item.outcome === 'unscorable') row.append(loc('p', 'view-note',
        item.finishReason === 'length' ? 'endedLength' : item.finishReason === 'content_filter' ? 'endedFilter' : 'endedFormat'));
      if (changed.has(item.id)) row.append(loc('p', 'view-note', 'outcomeDiff'));
      list.append(row);
    }
    if (model.cases.length) {
      list.tabIndex = 0;
      list.setAttribute('role', 'group');
      bind(list, 'caseResults', { model: model.id }, 'aria-label');
      details.append(list);
    }
    content.append(details);
  }
  content.append(button('download', () => download(report), true), button('another', () => reset()));
  screen(2, content);
}

addEventListener('pagehide', () => {
  connection = null;
  connecting?.abort();
  running?.abort();
  const field = view.querySelector('#key');
  if (field) field.value = '';
});
addEventListener('pageshow', (event) => { if (event.persisted) reset(); });
