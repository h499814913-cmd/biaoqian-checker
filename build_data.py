import re
import html
import json
import os

SRC = '../招标文件条款自查表.html'
OUT_DIR = '.'
os.makedirs(OUT_DIR, exist_ok=True)
raw = open(SRC, encoding='utf-8').read()

sections = re.split(r'<h2>', raw)[1:]
projects = []
for sec in sections:
    title = html.unescape(re.match(r'(.*?)</h2>', sec, re.S).group(1)).strip()
    meta = html.unescape(re.search(r'<div class="meta">(.*?)</div>', sec, re.S).group(1)).strip()
    meta_items = [x.strip() for x in meta.split('｜') if x.strip()]
    actions = [html.unescape(x).strip() for x in re.findall(r'<li>(.*?)</li>', sec, re.S)]
    clauses = []
    for risk, row in re.findall(r'<tr class="(red|yellow|green)">(.*?)</tr>', sec, re.S):
        tds = re.findall(r'<td>(.*?)</td>', row, re.S)
        assert len(tds) == 7, (title, tds[:2])
        cid_raw = html.unescape(tds[1]).strip()
        substantive = cid_raw.endswith('★')
        cid = cid_raw.rstrip('★')
        requirement = html.unescape(tds[3]).strip()
        materials = html.unescape(tds[5]).strip()
        cell = tds[6]
        loc = html.unescape(re.search(r'<span class="loc">(.*?)</span>', cell, re.S).group(1)).strip()
        qs = [html.unescape(x).strip() for x in re.findall(r'<span class="q">(.*?)</span>', cell, re.S)]
        quote = basis = note = ''
        for q in qs:
            if q.startswith('原文：'):
                quote = q[len('原文：'):]
            elif q.startswith('判定依据：'):
                basis = q[len('判定依据：'):]
            else:
                note = q
        hr = '<span class="hr">' in cell
        assert quote and basis, cid
        clauses.append({
            'id': cid, 'risk': risk, 'substantive': substantive,
            'requirement': requirement, 'materials': materials,
            'locator': loc, 'quote': quote, 'basis': basis,
            'note': note, 'hr': hr,
        })
    key = 'A' if cid.startswith('A') else 'B'
    projects.append({'key': key, 'title': title, 'meta': meta,
                     'metaItems': meta_items, 'actions': actions, 'clauses': clauses})

data = {
    'app': {'name': '标前自查官', 'subtitle': '条款自查引擎',
            'tagline': '给一份招标文件，30 秒生成废标风险自查表，每条都带原文出处。',
            'disclaimer': '以上为辅助筛查，不替代专业标书人员；判定请以招标文件原文为准。',
            'substantiveNote': '「实质性」为合规判定标记（依据招标文件中"实质性/否决/无效"等后果表述认定），招标文件原文中并无 ★/▲ 符号。',
            'pageNote': '招标文件为 DOCX，无固定分页，条款级页码无法确认，出处页记 null，以章节／条款号定位。'},
    'projects': projects,
}

with open('data.js', 'w', encoding='utf-8') as f:
    f.write('// 标前自查官 数据文件 —— 改条款数据只改本文件（或由生成脚本重新生成）\n')
    f.write('// 数据来源：《招标文件条款自查表.html》184 条，未改写条款内容。\n')
    f.write('window.BIAOQIAN_DATA = ')
    json.dump(data, f, ensure_ascii=False, indent=1)
    f.write(';\n')

for p in projects:
    cs = p['clauses']
    from collections import Counter
    print(p['key'], p['title'][:30], 'total', len(cs), dict(Counter(c['risk'] for c in cs)),
          'hr', sum(c['hr'] for c in cs), 'substantive', sum(c['substantive'] for c in cs),
          'actions', len(p['actions']))
print('total clauses', sum(len(p['clauses']) for p in projects))
print('data.js bytes', os.path.getsize('data.js'))