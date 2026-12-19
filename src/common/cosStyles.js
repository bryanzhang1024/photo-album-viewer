// Stable IDs and labels mirror AgentConfig's style_taxonomy.json. Aliases are for search only.
const COS_STYLE_DEFINITIONS = [
  { id: 'bunny', label: '兔女郎', aliases: ['bunny', '兔耳'] },
  { id: 'maid', label: '女仆', aliases: ['maid', '女僕'] },
  { id: 'jk_uniform', label: 'JK／校服', aliases: ['jk', '校服', '水手服', '体操服'] },
  { id: 'ol_office', label: 'OL／职场', aliases: ['ol', '办公室', '职场', '西装'] },
  { id: 'nun', label: '修女', aliases: ['nun'] },
  { id: 'nurse', label: '护士', aliases: ['nurse'] },
  { id: 'swimwear', label: '泳装／死库水', aliases: ['泳衣', '比基尼', '死库水', 'bikini'] },
  { id: 'qipao', label: '旗袍', aliases: ['qipao', 'cheongsam'] },
  { id: 'hanfu', label: '古风／汉服', aliases: ['hanfu', '汉服', '古装'] },
  { id: 'kimono', label: '和服／浴衣', aliases: ['kimono', 'yukata'] },
  { id: 'formal_dress', label: '礼服', aliases: ['gown', '晚礼服'] },
  { id: 'wedding', label: '婚纱／花嫁', aliases: ['wedding', '新娘'] },
  { id: 'gothic_lolita', label: '哥特／洛丽塔', aliases: ['gothic', 'lolita', '洛丽塔'] },
  { id: 'lingerie', label: '内衣／透视', aliases: ['lingerie', '透视装'] },
  { id: 'sleepwear', label: '睡衣／居家', aliases: ['pajamas', '家居服'] },
  { id: 'stockings', label: '丝袜／足控', aliases: ['stockings', '黑丝', '白丝'] },
  { id: 'latex_leather', label: '胶衣／漆皮', aliases: ['latex', 'leather', '皮衣'] },
  { id: 'uniform_special', label: '空姐／警服／军装', aliases: ['空乘', '警察', '制服'] },
  { id: 'miko', label: '巫女', aliases: ['miko'] },
  { id: 'bondage', label: '束缚', aliases: ['bondage', '绳缚'] },
  { id: 'kemonomimi', label: '猫娘／兽耳', aliases: ['kemonomimi', '猫耳', '狐耳'] },
  { id: 'fantasy_demon', label: '魅魔／天使', aliases: ['succubus', 'angel', '恶魔'] },
  { id: 'sport', label: '运动／体操', aliases: ['sport', '健身', '运动服'] },
  { id: 'race_cheer', label: '赛车／啦啦队', aliases: ['racing', 'cheerleader', '赛车服'] },
  { id: 'holiday_season', label: '节日／季节', aliases: ['圣诞', '万圣节', '新年'] },
  { id: 'boudoir', label: '私房／纯欲', aliases: ['boudoir'] },
  { id: 'bath_wet', label: '浴室／湿身', aliases: ['bath', '浴缸', '泡澡'] },
  { id: 'duo_yuri', label: '双人／百合', aliases: ['duo', 'yuri'] }
];

const COS_STYLE_BY_ID = Object.fromEntries(COS_STYLE_DEFINITIONS.map(style => [style.id, style]));

function isKnownStyleId(id) {
  return typeof id === 'string' && Object.hasOwn(COS_STYLE_BY_ID, id);
}

function getStyleLabel(id) {
  return isKnownStyleId(id) ? COS_STYLE_BY_ID[id].label : null;
}

function normalizeStyleTags(value) {
  return Array.isArray(value) ? [...new Set(value.filter(isKnownStyleId))] : [];
}

module.exports = { COS_STYLE_DEFINITIONS, COS_STYLE_BY_ID, getStyleLabel, isKnownStyleId, normalizeStyleTags };
