#!/usr/bin/env python3
"""סיכום ובדיקה של כתב כמויות / הצעת מחיר / חשבון חלקי.

קלט: JSON (קובץ כארגומנט, או stdin). פלט: JSON.
    python3 scripts/boq_calc.py input.json
    python3 scripts/boq_calc.py --csv boq.csv [--discount 5] [--contingency 10] [--vat 0.18]
                                [--base-index 120 --current-index 126]

מבנה ה-JSON:
{
  "lines": [{"code": "02.01.0010", "description": "...", "unit": "מ\"ק", "qty": 45,
             "unit_price": 1250, "total": 56250, "executed_qty": 20, "chapter": "02"}],
  "discount_pct": 0, "contingency_pct": 0, "vat_rate": 0.18,
  "base_index": null, "current_index": null
}
רק qty חובה בכל שורה. CSV: שורת כותרת עם השדות של שורה (code, description, unit, qty, unit_price,
total, executed_qty, chapter) — באנגלית או בעברית (סעיף, תיאור, יחידה, כמות, מחיר, סה"כ, בוצע, פרק).
"""
import csv
import json
import re
import sys
from decimal import Decimal, ROUND_HALF_EVEN

VAT_RATE = 0.18  # מע"מ מ-1.1.2025
MAX_LINES = 2000
LINES_ECHO = 150
TOL_ABS = 1.0
TOL_REL = 0.001

UNITS = {
    'מ"ק': ['מק', 'קוב', 'm3', 'מ3'],
    'מ"ר': ['מר', 'm2', 'מ2'],
    'מ"א': ['מא', 'מטר', "מ'", 'מ', 'm', 'מטר אורך'],
    "יח'": ['יח', 'יחידה', 'יחידות', 'pcs', 'ea'],
    "קומפ'": ['קומפ', 'קומפלט', 'ק"פ', 'קפ', 'פאושלי', 'פאושל', 'ls'],
    'טון': ['t', 'ton'],
    'ק"ג': ['קג', 'kg'],
    'ליטר': ["ל'", 'l'],
    'ש"ע': ['שע', 'שעה', 'שעות', 'שעת עבודה', 'h'],
    'י"ע': ['יע', 'יום', 'ימים', 'יום עבודה'],
    'חודש': ['חודשים', "חוד'"],
}
ALIASES = {}
for _u, _a in UNITS.items():
    for _x in [_u] + _a:
        ALIASES[_x.lower()] = _u

FIELDS = ['code', 'chapter', 'description', 'unit', 'qty', 'unit_price', 'total', 'executed_qty']
HEB = {'סעיף': 'code', 'מס סעיף': 'code', 'פרק': 'chapter', 'תיאור': 'description', 'יחידה': 'unit',
       "יח'": 'unit', 'כמות': 'qty', 'מחיר': 'unit_price', 'מחיר יחידה': 'unit_price', "מחיר יח'": 'unit_price',
       'סה"כ': 'total', 'סכום': 'total', 'בוצע': 'executed_qty', 'כמות שבוצעה': 'executed_qty'}


class BoqError(ValueError):
    pass


def money(x):
    return float(Decimal(repr(float(x))).quantize(Decimal('0.01'), rounding=ROUND_HALF_EVEN)) + 0.0


def r1(x):
    return float(Decimal(repr(float(x))).quantize(Decimal('0.1'), rounding=ROUND_HALF_EVEN))


def norm_unit(raw):
    s = re.sub(r'\s+', ' ', str(raw or '').strip())
    s = re.sub('[״“”]', '"', s)
    s = re.sub("[׳`’]", "'", s)
    if not s:
        return '', False
    u = ALIASES.get(s.lower()) or ALIASES.get(re.sub('["\'.]', '', s).lower())
    return (u, True) if u else (s, False)


def number(d, key, required=False, minimum=None):
    v = d.get(key)
    if v is None or v == '':
        if required:
            raise BoqError(f'חסר שדה חובה: {key}')
        return None
    if isinstance(v, bool):
        raise BoqError(f'השדה {key} חייב להיות מספר')
    if isinstance(v, str):
        try:
            v = float(v.replace(',', '').replace('₪', '').strip())
        except ValueError:
            raise BoqError(f'השדה {key} חייב להיות מספר (קיבלתי "{d.get(key)}")')
    if not isinstance(v, (int, float)) or v != v or v in (float('inf'), float('-inf')):
        raise BoqError(f'השדה {key} חייב להיות מספר')
    if minimum is not None and v < minimum:
        raise BoqError(f'השדה {key} חייב להיות לפחות {minimum}')
    return v


def chapter_of(line):
    ch = str(line.get('chapter') or '').strip()
    if ch:
        return ch
    m = re.match(r'^(\d{1,3})[.\-/ ]', str(line.get('code') or '').strip())
    return m.group(1).zfill(2) if m else 'ללא פרק'


def chapter_key(ch):
    return (0, int(ch)) if ch.isdigit() else (1, ch)


def calc(data):
    if not isinstance(data, dict):
        raise BoqError('הקלט חייב להיות אובייקט JSON')
    unknown = set(data) - {'lines', 'discount_pct', 'contingency_pct', 'vat_rate', 'base_index', 'current_index'}
    if unknown:
        raise BoqError(f'שדה לא מוכר: {", ".join(sorted(unknown))}')
    lines = data.get('lines')
    if not isinstance(lines, list) or not lines:
        raise BoqError('חסר שדה חובה: lines (רשימת שורות)')
    if len(lines) > MAX_LINES:
        raise BoqError(f'יותר מדי שורות ({len(lines)}); לכל היותר {MAX_LINES} — פצל לפי פרקים')
    discount = number(data, 'discount_pct') or 0
    contingency_pct = number(data, 'contingency_pct', minimum=0) or 0
    vat = number(data, 'vat_rate', minimum=0)
    vat = VAT_RATE if vat is None else vat
    base, cur = number(data, 'base_index'), number(data, 'current_index')
    if (base is None) != (cur is None):
        raise BoqError('להצמדה צריך גם base_index וגם current_index')
    if base is not None and base <= 0:
        raise BoqError('השדה base_index חייב להיות גדול מ-0')

    issues, out, chapters, seen = [], [], {}, {}
    subtotal = executed_sub = 0.0
    has_exec = False
    for i, l in enumerate(lines):
        row = i + 1
        if not isinstance(l, dict):
            raise BoqError(f'שורה {row}: חייבת להיות אובייקט')
        bad = set(l) - set(FIELDS)
        if bad:
            raise BoqError(f'שורה {row}: שדה לא מוכר: {", ".join(sorted(bad))}')
        code = str(l.get('code') or '').strip()
        ref = code or f'שורה {row}'
        qty = number(l, 'qty', required=True)
        price = number(l, 'unit_price')
        stated = number(l, 'total')
        executed = number(l, 'executed_qty', minimum=0)
        unit, known = norm_unit(l.get('unit'))

        def issue(t, note):
            issues.append({'row': row, 'code': ref, 'type': t, 'note': note})

        if code:
            if code in seen:
                issue('duplicate_code', f'הסעיף {code} מופיע פעמיים (גם בשורה {seen[code]})')
            else:
                seen[code] = row
        if not unit:
            issue('missing_unit', 'אין יחידת מידה')
        elif not known:
            issue('unknown_unit', f'יחידה לא מוכרת: "{unit}" — לוודא שזו יחידת מדידה ולא טעות')
        if qty == 0:
            issue('zero_qty', 'כמות 0')
        if qty < 0:
            issue('negative_qty', 'כמות שלילית — זיכוי? לוודא שזו כוונה')
        if unit == "קומפ'" and qty != 1:
            issue('lump_sum_qty', f'סעיף קומפלט עם כמות {qty:g} (בדרך כלל 1)')

        if price is None:
            if stated is None:
                issue('missing_price', 'אין מחיר יחידה — הסעיף לא נכנס לסכום')
            total = stated or 0.0
        else:
            if price < 0:
                issue('negative_price', 'מחיר יחידה שלילי — לוודא שזו כוונה')
            total = money(qty * price)
            if stated is not None:
                diff = money(stated - total)
                if abs(diff) > max(TOL_ABS, abs(total) * TOL_REL):
                    issue('arithmetic', f'כתוב {stated:g}, אבל {qty:g} × {price:g} = {total:g} (הפרש {diff:g})')
        subtotal += total

        ch = chapter_of(l)
        c = chapters.setdefault(ch, {'chapter': ch, 'lines': 0, 'total': 0.0, 'executed_total': 0.0})
        c['lines'] += 1
        c['total'] += total
        o = {'row': row, 'code': code or None, 'description': str(l.get('description') or '').strip(),
             'unit': unit, 'qty': qty, 'unit_price': price, 'total': total}
        if stated is not None:
            o['stated_total'] = stated
        if executed is not None:
            has_exec = True
            up = price if price is not None else (total / qty if qty else 0)
            ex = money(executed * up)
            o.update(executed_qty=executed, executed_total=ex,
                     executed_pct=r1(executed / qty * 100) if qty > 0 else None)
            executed_sub += ex
            c['executed_total'] += ex
            if qty > 0 and executed > qty:
                issue('overrun', f'בוצע {executed:g} {unit} מתוך {qty:g} בכתב הכמויות ({o["executed_pct"]:g}%) — חריגה שדורשת אישור')
        out.append(o)

    def summarize(sub, reserve=True):
        # בלתי צפוי הוא רזרבה בתקציב — לא חלק מחשבון על מה שבוצע
        s = money(sub)
        d = money(-s * discount / 100)
        after = money(s + d)
        cont = money(after * contingency_pct / 100) if reserve else 0.0
        t = {'subtotal': s, 'discount': d, 'after_discount': after, 'contingency': cont}
        before = money(after + cont)
        if base is not None:
            t['indexation'] = money(before * (cur / base - 1))
            before = money(before + t['indexation'])
        t['before_vat'] = before
        t['vat'] = money(before * vat)
        t['total_with_vat'] = money(before + t['vat'])
        return t

    chs = []
    for c in sorted(chapters.values(), key=lambda c: chapter_key(c['chapter'])):
        r = {'chapter': c['chapter'], 'lines': c['lines'], 'total': money(c['total']),
             'share_pct': r1(c['total'] / subtotal * 100) if subtotal else 0}
        if has_exec:
            r['executed_total'] = money(c['executed_total'])
        chs.append(r)

    res = {'line_count': len(lines), 'totals': summarize(subtotal), 'chapters': chs, 'issues': issues}
    if has_exec:
        res['executed'] = summarize(executed_sub, reserve=False)
        res['executed']['pct_of_contract'] = r1(executed_sub / subtotal * 100) if subtotal else 0
    if len(lines) <= LINES_ECHO:
        res['lines'] = out
    else:
        res['lines_note'] = f'{len(lines)} שורות — הוחזרו רק פרקים וממצאים'
    res['meta'] = {'vat_rate': vat, 'discount_pct': discount, 'contingency_pct': contingency_pct,
                   'order': 'סכום ← הנחה ← בלתי צפוי ← הצמדה ← מע"מ',
                   'note': 'חישוב אריתמטי בלבד על הנתונים שנמסרו; הכמויות והמחירים — באחריות מי שמסר אותם'}
    return res


def read_csv(path):
    with open(path, encoding='utf-8-sig', newline='') as f:
        rows = list(csv.DictReader(f))
    lines = []
    for r in rows:
        line = {}
        for k, v in r.items():
            if k is None:
                continue
            key = k.strip()
            key = HEB.get(key, key.lower())
            if key in FIELDS and v not in (None, ''):
                line[key] = v.strip()
        if line:
            lines.append(line)
    return lines


def main(argv):
    args = list(argv)
    opts = {}
    flags = {'--discount': 'discount_pct', '--contingency': 'contingency_pct', '--vat': 'vat_rate',
             '--base-index': 'base_index', '--current-index': 'current_index'}
    csv_path = None
    rest = []
    while args:
        a = args.pop(0)
        if a == '--csv':
            csv_path = args.pop(0)
        elif a in flags:
            opts[flags[a]] = float(args.pop(0))
        else:
            rest.append(a)
    if csv_path:
        data = {'lines': read_csv(csv_path), **opts}
    else:
        text = open(rest[0], encoding='utf-8').read() if rest else sys.stdin.read()
        data = json.loads(text)
        if isinstance(data, list):
            data = {'lines': data}
        data.update(opts)
    print(json.dumps(calc(data), ensure_ascii=False, indent=1))


if __name__ == '__main__':
    try:
        main(sys.argv[1:])
    except BoqError as e:
        print(json.dumps({'error': str(e)}, ensure_ascii=False))
        sys.exit(1)
