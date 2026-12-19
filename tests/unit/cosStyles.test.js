const {
  COS_STYLE_DEFINITIONS, COS_STYLE_BY_ID, getStyleLabel, isKnownStyleId, normalizeStyleTags
} = require('../../src/common/cosStyles');

test('the 28 canonical styles retain unique stable IDs and exact labels', () => {
  const canonical = [
    ['bunny', '兔女郎'], ['maid', '女仆'], ['jk_uniform', 'JK／校服'], ['ol_office', 'OL／职场'],
    ['nun', '修女'], ['nurse', '护士'], ['swimwear', '泳装／死库水'], ['qipao', '旗袍'],
    ['hanfu', '古风／汉服'], ['kimono', '和服／浴衣'], ['formal_dress', '礼服'], ['wedding', '婚纱／花嫁'],
    ['gothic_lolita', '哥特／洛丽塔'], ['lingerie', '内衣／透视'], ['sleepwear', '睡衣／居家'],
    ['stockings', '丝袜／足控'], ['latex_leather', '胶衣／漆皮'], ['uniform_special', '空姐／警服／军装'],
    ['miko', '巫女'], ['bondage', '束缚'], ['kemonomimi', '猫娘／兽耳'], ['fantasy_demon', '魅魔／天使'],
    ['sport', '运动／体操'], ['race_cheer', '赛车／啦啦队'], ['holiday_season', '节日／季节'],
    ['boudoir', '私房／纯欲'], ['bath_wet', '浴室／湿身'], ['duo_yuri', '双人／百合']
  ];
  expect(COS_STYLE_DEFINITIONS.map(({ id, label }) => [id, label])).toEqual(canonical);
  expect(new Set(COS_STYLE_DEFINITIONS.map(({ id }) => id)).size).toBe(28);
  for (const definition of COS_STYLE_DEFINITIONS) {
    expect(COS_STYLE_BY_ID[definition.id]).toBe(definition);
    expect(getStyleLabel(definition.id)).toBe(definition.label);
    expect(isKnownStyleId(definition.id)).toBe(true);
  }
});

test('classification tags preserve only canonical IDs in first occurrence order', () => {
  expect(normalizeStyleTags(['maid', '兔耳', null, 'bunny', 'maid', 'BUNNY', 'constructor', '__proto__']))
    .toEqual(['maid', 'bunny']);
  expect(normalizeStyleTags('maid')).toEqual([]);
  expect(isKnownStyleId('constructor')).toBe(false);
  expect(getStyleLabel('unknown')).toBeNull();
});
