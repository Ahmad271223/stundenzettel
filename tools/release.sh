#!/usr/bin/env bash
# Nach jeder Änderung an index.html, assets/ oder manifest ausführen.
# Benennt das App-Paket nach seinem Inhalt um und trägt neue Prüfsummen in sw.js ein,
# damit installierte Apps das Update sicher laden.
set -euo pipefail
cd "$(dirname "$0")/.."
python3 - <<'PY'
import glob, hashlib, os, re
h = lambda p: hashlib.md5(open(p, 'rb').read()).hexdigest()
main = glob.glob('assets/index-g*.js')[0]; pdf = glob.glob('assets/index.es-g*.js')[0]
text = lambda p: open(p, encoding='utf-8').read()
old = [os.path.basename(main), os.path.basename(pdf)]
body = text(main).replace(old[0], '@').replace(old[1], '@')
v = hashlib.md5(body.encode()).hexdigest()[:8]
new = [f'index-g{v}.js', f'index.es-g{v}.js']
for p in (main, pdf, 'index.html', 'sw.js'):
    s = text(p)
    for a, b in zip(old, new): s = s.replace(a, b)
    open(p, 'w', encoding='utf-8').write(s)
os.rename(main, 'assets/' + new[0]); os.rename(pdf, 'assets/' + new[1])
sw = text('sw.js')
for f in ('assets/cloud-config.js', 'assets/cloud.js', 'assets/supabase-2.121.0.js', 'assets/glass.css', 'assets/extras.js', 'assets/staff.js', 'assets/staff.css', 'mitarbeiter.html', 'assets/einvoice/pdf-lib-1.17.1.js', 'assets/einvoice/tssans-regular.ttf', 'assets/einvoice/tssans-bold.ttf', 'assets/einvoice/srgb.icc', 'index.html', 'manifest.webmanifest'):
    e = '{url:"%s",revision:"%s"}' % (f, h(f))
    sw, n = re.subn(r'\{url:"%s",revision:"[0-9a-f]+"\}' % re.escape(f), e, sw)
    if not n: sw = sw.replace('precacheAndRoute([', 'precacheAndRoute([' + e + ',', 1)
open('sw.js', 'w', encoding='utf-8').write(sw)
print('Version', v)
PY
