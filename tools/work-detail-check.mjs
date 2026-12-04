// my_work() detail text is translated by shape, numbers kept (src/lib/workDetail.js).
//   node --import ./tools/alias-loader.mjs tools/work-detail-check.mjs
import assert from 'node:assert/strict'
import i18n from '@/lib/i18n'
import { workDetail } from '@/lib/workDetail'

await i18n.changeLanguage('ar')
const cases = [
  ['Version 3', 'النسخة 3'],
  ['SDAIA due in 5 h', 'موعد إبلاغ سدايا خلال 5 ساعة'],
  ['High risk', 'خطر مرتفع'],
  ['critical · exception', 'حرجة · استثناء'],
  ['Medium', 'متوسط'],
  ['SDAIA deadline passed', 'انقضت مهلة إبلاغ سدايا'],
  ['Jane Doe', 'Jane Doe'],
  ['', ''],
]
for (const [input, want] of cases) assert.equal(workDetail(input), want, input)
await i18n.changeLanguage('en')
assert.equal(workDetail('Version 3'), 'Version 3')
assert.equal(workDetail('critical · exception'), 'Critical · exception')
console.log(`work detail: ${cases.length + 2} passed`)
