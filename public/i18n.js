import { languages } from './locales/languages.js';
import { coreLabels } from './locales/core-labels.js';
import { landingLabels } from './locales/landing-labels.js';

const dictionaries = new Map();
const bindings = new WeakMap();
let locale = 'en';
const english = fetch('/locales/en.json').then(response => {
  if (!response.ok) throw new Error('Missing English dictionary');
  return response.json();
}).then(data => dictionaries.set('en', data));

export function t(key, params = {}) {
  return (dictionaries.get(locale)?.[key] ?? coreLabels[locale]?.[key] ?? landingLabels[locale]?.[key] ??
    dictionaries.get('en')?.[key] ?? coreLabels.en[key] ?? landingLabels.en[key] ?? key)
    .replace(/\{([a-z]+)\}/g, (original, name) => typeof params[name] === 'number'
      ? new Intl.NumberFormat(locale).format(params[name]) : params[name] == null ? original : `\u2068${params[name]}\u2069`);
}
export const numeral = (value, options) => new Intl.NumberFormat(locale, options).format(value);

export function bind(node, key, params, attribute = 'textContent') {
  const entries = bindings.get(node) ?? {};
  entries[attribute] = { key, params };
  bindings.set(node, entries);
  node.dataset.translated = '';
  translateNode(node);
  return node;
}

function translateNode(node) {
  if (node.dataset.t) node.textContent = t(node.dataset.t);
  if (node.dataset.tLabel) node.setAttribute('aria-label', t(node.dataset.tLabel));
  if (node.dataset.tTitle) node.title = t(node.dataset.tTitle);
  for (const [attribute, { key, params }] of Object.entries(bindings.get(node) ?? {})) {
    const text = typeof key === 'function' ? key() : t(key, params);
    if (attribute === 'textContent') node.textContent = text;
    else node.setAttribute(attribute, text);
  }
}

export const utc = date => new Intl.DateTimeFormat(locale, {
  dateStyle: 'medium', timeStyle: 'short', timeZone: 'UTC',
}).format(new Date(date)) + ' UTC';
export const utcDate = date => new Intl.DateTimeFormat(locale, { dateStyle: 'medium', timeZone: 'UTC' }).format(new Date(date));

export async function setupLanguages() {
  const trigger = document.querySelector('#language');
  const dialog = document.querySelector('#language-dialog');
  const options = dialog.querySelector('.language-options');
  const error = dialog.querySelector('.language-error');
  const currentLabel = document.querySelector('#current-language');
  const currentFlag = document.querySelector('#current-flag');
  const flagSrc = region => `/flags/${region}.svg`;
  const choices = new Map();
  for (const [code, label, region] of languages) {
    const item = document.createElement('li');
    const button = document.createElement('button');
    const flag = document.createElement('img');
    const name = document.createElement('bdi');
    button.type = 'button';
    button.className = 'language-option';
    button.dataset.locale = code;
    flag.className = 'flag';
    flag.width = 24;
    flag.height = 18;
    flag.alt = '';
    flag.dataset.src = flagSrc(region);
    name.lang = code;
    name.textContent = label;
    button.append(flag, name);
    item.append(button);
    options.append(item);
    choices.set(code, button);
  }
  let generation = 0;
  const apply = async (code, inDialog = false) => {
    const selected = languages.find(([candidate]) => candidate === code);
    if (!selected) return;
    const request = ++generation;
    const active = () => request === generation && (!inDialog || dialog.open);
    try {
      await english;
      if (!dictionaries.has(code)) {
        const response = await fetch(`/locales/${code}.json`);
        if (!response.ok) throw new Error();
        dictionaries.set(code, await response.json());
      }
    } catch {
      if (inDialog && active()) {
        error.hidden = false;
        error.textContent = t('unavailable');
      }
      return false;
    }
    if (!active()) return false;
    const [, label, region, direction = 'ltr'] = selected;
    locale = code;
    options.querySelector('[aria-current]')?.removeAttribute('aria-current');
    choices.get(code).setAttribute('aria-current', 'true');
    currentLabel.lang = code;
    currentLabel.textContent = label;
    currentFlag.src = flagSrc(region);
    document.documentElement.lang = code;
    document.documentElement.dir = direction;
    document.title = t('title');
    document.querySelector('meta[name=description]').content = t('description');
    document.querySelector('meta[property="og:title"]').content = t('title');
    document.querySelector('meta[property="og:description"]').content = t('headline');
    document.querySelectorAll('[data-t], [data-t-label], [data-t-title], [data-translated]').forEach(translateNode);
    translateMotion();
    return true;
  };
  // The animation kit creates its own button and updates it when playback changes.
  function translateMotion() {
    for (const control of document.querySelectorAll('.app-frame .loop-pause')) {
      const label = control.getAttribute('aria-label');
      const key = label === 'Pause animation' ? 'pauseMotion' : label === 'Play animation' ? 'playMotion' : control.dataset.motionLabel;
      if (!key || !dictionaries.has('en')) continue;
      if (control.dataset.motionLabel !== key) control.dataset.motionLabel = key;
      const value = t(key);
      if (label !== value) control.setAttribute('aria-label', value);
      if (control.title !== value) control.title = value;
    }
  }
  new MutationObserver(translateMotion).observe(document.querySelector('#workspace'), { subtree: true, childList: true, attributes: true, attributeFilter: ['aria-label'] });
  let pressedBackdrop = false;
  trigger.addEventListener('click', () => {
    if (dialog.open) return;
    generation++;
    pressedBackdrop = false;
    error.hidden = true;
    for (const flag of options.querySelectorAll('img[data-src]')) {
      flag.loading = 'lazy';
      flag.src = flag.dataset.src;
      delete flag.dataset.src;
    }
    dialog.showModal();
    options.scrollTop = 0;
    const current = choices.get(locale);
    current.focus({ preventScroll: true });
    current.scrollIntoView({ block: 'nearest' });
  });
  dialog.addEventListener('pointerdown', event => { pressedBackdrop = event.target === dialog; });
  dialog.addEventListener('click', event => {
    if (event.target === dialog && pressedBackdrop) dialog.close();
    pressedBackdrop = false;
  });
  dialog.addEventListener('close', () => { if (!dialog.open) trigger.focus({ preventScroll: true }); });
  options.addEventListener('click', async event => {
    const choice = event.target.closest('button[data-locale]');
    if (!choice || !dialog.open) return;
    error.hidden = true;
    if (await apply(choice.dataset.locale, true)) dialog.close();
  });
  const ready = await apply('en');
  trigger.disabled = !ready || typeof dialog.showModal !== 'function';
  return ready;
}

export function localize(root) {
  root.querySelectorAll('[data-t], [data-t-label], [data-translated]').forEach(translateNode);
}
