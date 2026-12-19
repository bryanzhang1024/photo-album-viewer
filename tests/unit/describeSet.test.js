import { describeSet } from '../../src/ui/data/cos';

const arty = { coserName: 'Arty亚缇' };

test.each([
  ['Arty亚缇-Bathroom（真爱版）（原创写真）', 'Bathroom（真爱版）'],
  ['Arty亚缇-Bathroom（原创写真）(写真合集)', 'Bathroom'],
  ['Arty亚缇-Bathroom（原创写真）（真爱版）', 'Bathroom（真爱版）'],
  ['Arty亚缇-Bathroom（原创写真） — 013 - Arty亚缇-Special Tier', 'Bathroom — 013 - Special Tier'],
  ['Arty亚缇-Bathroom（原创短集）— 030', 'Bathroom — 030'],
  ['Arty亚缇-Bathroom（原创写真） — Arty亚缇 -  Tier.4', 'Bathroom — Tier.4'],
  ['Arty亚缇-Bathroom（原创写真） — HarunaDF', 'Bathroom — HarunaDF'],
  ['Arty亚缇-Bathroom（原创写真）—Mysuite', 'Bathroom — Mysuite'],
  ['Arty亚缇-夜色—归途（原创写真） — 031', '夜色—归途 — 031'],
  ['Arty亚缇-夜色 — 归途（原创写真） — 031', '夜色 — 归途 — 031'],
  ['Arty亚缇-夜色 — 归途（原创写真）', '夜色 — 归途'],
  ['Arty亚缇 — Bathroom（原创写真）', 'Bathroom'],
  ['Arty亚缇工作室-Bathroom（原创写真）', 'Arty亚缇工作室-Bathroom'],
  ['Bathroom · Arty亚缇（原创写真）', 'Bathroom · Arty亚缇']
])('清洁卡片主行并保留版本信息：%s', (displayName, name) => {
  const set = Object.freeze({ displayName, originalName: '磁盘原名', type: '原创写真', imageCount: 10 });
  expect(describeSet(set, arty)).toEqual({ name, meta: '原创写真 · 10 张' });
  expect(set.originalName).toBe('磁盘原名');
  expect(set.displayName).toBe(displayName);
});

test('只清掉当前署名的确认别名，不清掉合作者或只匹配子串的名字', () => {
  const coserEntities = [
    { id: 'person:white', name: '白银81', aliases: ['白银'] },
    { id: 'person:co', name: '银月', aliases: ['白银-银月'] }
  ];
  const describe = displayName => describeSet({ displayName, coserEntities }, { coserName: '白银81' }).name;
  expect(describe('白银｜银月 - 温泉（写真合集）— 030')).toBe('银月 - 温泉 — 030');
  expect(describe('白银-银月｜温泉（写真合集）')).toBe('白银-银月｜温泉');
  expect(describe('白银月｜温泉（写真合集）')).toBe('白银月｜温泉');
  expect(describe('白银81｜温泉（写真合集） — 银月')).toBe('温泉 — 银月');
  expect(describeSet({ displayName: '白银81 - 温泉', coserEntities }, { coserName: '白银' }).name).toBe('温泉');
});

test('清洁标题回退到已有名字，也不丢掉正文里的破折号或非分类括号', () => {
  expect(describeSet({ originalName: 'Arty亚缇（原创写真）' }, arty).name).toBe('Arty亚缇（原创写真）');
  expect(describeSet({ displayName: 'Arty亚缇', originalName: '磁盘原名' }, arty).name).toBe('Arty亚缇');
  expect(describeSet({ displayName: '夜色 — 归途（导演版）' }).name).toBe('夜色 — 归途（导演版）');
  expect(describeSet({
    displayName: '爱宕（碧蓝航线）（角色Cos）',
    works: ['碧蓝航线']
  })).toEqual({ name: '爱宕', meta: '碧蓝航线' });
});
