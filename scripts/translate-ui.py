"""Generate draft locale files offline; never used by the browser or the API."""
import json
import re
import sys
from pathlib import Path

root = Path(__file__).resolve().parents[1]
locales = root / 'public' / 'locales'
review_keys = ('language', 'add', 'go', 'report', 'keyNotice', 'unverified', 'confirm')
review = {}
for line in Path(__file__).with_name('locale-review.txt').read_text().splitlines():
    if not line or line.startswith('#'):
        continue
    code, *values = map(str.strip, line.split('|'))
    review[code] = dict(zip(review_keys, values, strict=True))
    review[code]['addHeading'] = review[code]['add']

def write_locale(code, result):
    result.update(review.get(code, {}))
    result.update({
        'ar': {
            'description': 'اختبر نماذج الذكاء الاصطناعي عبر بوابتك ونزّل النتائج.',
            'headline': 'هل تستجيب واجهة الذكاء الاصطناعي مثل النموذج الذي تقول إنها تستخدمه؟',
            'lead': 'أجرِ اختبارًا وقارن الإجابات بنتائج مرجعية.',
            'choose': 'اختر النماذج', 'running': 'الاختبار قيد التنفيذ',
            'stop': 'أوقف الاختبار', 'download': 'نزّل ملف JSON',
            'measureBaseline': 'تتطلب مقارنة النموذج المعلن نتائج مرجعية للإصدار نفسه وبالإعدادات نفسها. الاختلاف مؤشر، لا دليل على استبدال النموذج.',
            'provider_denied': 'رفضت البوابة الطلب. وجود النموذج في القائمة لا يضمن إمكانية استخدامه.',
        },
        'bn': {'provider_denied': 'গেটওয়ে অনুরোধটি প্রত্যাখ্যান করেছে। কোনো মডেল তালিকায় থাকলেই সেটি ব্যবহার করা যাবে, এমন নিশ্চয়তা নেই।'},
        'mr': {'noScript': 'चाचणी चालवण्यासाठी JavaScript आवश्यक आहे.'},
    }.get(code, {}))
    path = locales / f'{code}.json'
    staging = path.with_suffix('.tmp')
    staging.write_text(json.dumps(result, ensure_ascii=False, indent=2) + '\n')
    staging.replace(path)

if sys.argv[1:] == ['--review-only']:
    for code in review:
        write_locale(code, json.loads((locales / f'{code}.json').read_text()))
    sys.exit()

import ctranslate2
import sentencepiece

model = Path(sys.argv[1])
codes = re.findall(r"\['([a-z]+)',", (locales / 'languages.js').read_text())
if len(sys.argv) > 2:
    codes = sys.argv[2:]
source = json.loads((locales / 'en.json').read_text())
source.update({
    'addHeading': 'Connect the API', 'add': 'Connect API', 'change': 'Change the connected API',
    'go': 'Start the test', 'stop': 'Stop the test', 'running': 'The test is in progress',
    'console': 'Test console', 'benchmark': 'Model test', 'scoring': 'Score calculation',
    'baselineReady': 'Reference results available', 'noBaseline': 'There are no reference results for this model on this route.',
    'ineligible': 'Cannot be tested', 'unscorable': 'Cannot be scored', 'mismatch': 'Incorrect answer',
    'key': 'API key for testing', 'skip': 'Go to the main content', 'fixedQuestions': 'preselected questions',
    'keyNotice': 'Your provider may charge for tokens. Use a test key that expires within 24 hours and has a $5 USD spending limit.',
})
processor = sentencepiece.SentencePieceProcessor(model_file=str(model / 'sentencepiece.bpe.model'))
translator = ctranslate2.Translator(str(model), device='cpu', compute_type='int8', inter_threads=2, intra_threads=2)
# The translation model often alters placeholder spelling. Translate the surrounding
# text separately only if a placeholder token is lost; keep its exact runtime name.
# Translate ordinary sentences together. Protect variables and short technical labels
# whose meaning the dictionary model otherwise often confuses with a common word.
parameters = re.compile(r'(\{[a-z]+\})')
technical = re.compile(r'(\{[a-z]+\}|\b(?:API|MMLU|JSON|HTTPS|URL|USD|BYOK|UTC|IP|OpenAI|JavaScript)\b)')
protect = {'addHeading', 'add', 'change', 'key', 'endpoint', 'compatible', 'download', 'another', 'subset', 'source'}
markers = [' ZXQ ', ' ZXR ', ' ZXS ', ' ZXT ']

def translate(texts, code):
    tokens = [['__en__', *processor.encode(text, out_type=str), '</s>'] for text in texts]
    results = translator.translate_batch(tokens, target_prefix=[[f'__{code}__'] for _ in texts],
                                         max_batch_size=16, beam_size=2, max_decoding_length=128)
    return [processor.decode(result.hypotheses[0][1:]).strip() for result in results]

for code in codes:
    if code in ('en', 'ru'):
        continue
    keys, values = list(source), list(source.values())
    patterns = [technical if key in protect else parameters for key in keys]
    maps = [pattern.findall(value) for pattern, value in zip(patterns, values)]
    encoded = []
    for value, pattern in zip(values, patterns):
        counter = iter(markers)
        encoded.append(pattern.sub(lambda _: next(counter), value))
    translated = translate(encoded, code)
    fallback = {}
    for index, (value, mapping) in enumerate(zip(translated, maps)):
        for marker, parameter in zip(markers, mapping):
            value = re.sub(r'\b' + marker.strip() + r'\b', parameter, value, flags=re.I)
        if sorted(patterns[index].findall(value)) != sorted(mapping):
            fallback[index] = patterns[index].split(values[index])
        translated[index] = value
    segments = {(index, j): part.strip() for index, parts in fallback.items() for j, part in enumerate(parts)
                if j % 2 == 0 and any(ch.isalpha() for ch in part)}
    replacements = dict(zip(segments, translate(list(segments.values()), code))) if segments else {}
    for index, parts in fallback.items():
        translated[index] = ' '.join(replacements.get((index, j), part.strip()) for j, part in enumerate(parts) if part.strip())
    result = dict(zip(keys, translated))
    result['title'] = 'API Crasher: ' + result['eyebrow']
    for key in ('measureDetail', 'reportIntro', 'source', 'subset'):
        if 'MMLU' not in result[key]:
            result[key] += ' (MMLU)'
    if 'JSON' not in result['download']:
        result['download'] += ' (JSON)'
    write_locale(code, result)
    print(code, flush=True)
