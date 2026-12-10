const PLACEHOLDER_IDS = new Set(['coser:__unknown__', 'coser:__singletons__']);

function normalizeEntityList(items, fallbackNames, prefix) {
  const seen = new Set();
  const result = [];
  const source = Array.isArray(items) && items.length
    ? items
    : (Array.isArray(fallbackNames) ? fallbackNames.map(name => ({ id: `${prefix}:${name}`, name })) : []);
  for (const item of source) {
    const id = typeof item?.id === 'string' ? item.id.trim() : '';
    const name = typeof item?.name === 'string' ? item.name.trim() : '';
    if (!id || !name || PLACEHOLDER_IDS.has(id) || seen.has(id)) continue;
    seen.add(id);
    result.push({
      id,
      name,
      ...(typeof item.liked === 'boolean' ? { liked: item.liked } : {})
    });
  }
  return result;
}

export function resolveSetEntities(set) {
  if (!set) return { cosers: [], characters: [] };
  return {
    cosers: normalizeEntityList(set.coserEntities, set.cosers, 'coser'),
    characters: normalizeEntityList(set.characterEntities, set.characters, 'character')
  };
}

export function buildCardEntityLinks(set, { viewKind = 'all', currentEntityId = null } = {}) {
  const { cosers, characters } = resolveSetEntities(set);
  const links = [];
  if (viewKind !== 'cosers' && cosers.length) {
    const first = cosers.find(item => item.id !== currentEntityId);
    if (first) links.push({ viewKind: 'cosers', entity: first, kindLabel: '署名' });
  }
  if (viewKind !== 'characters' && characters.length) {
    const first = characters.find(item => item.id !== currentEntityId);
    if (first) links.push({ viewKind: 'characters', entity: first, kindLabel: '角色' });
  }
  return links;
}

export function buildAllEntityLinks(set, { currentEntityId = null } = {}) {
  const { cosers, characters } = resolveSetEntities(set);
  const links = [];
  for (const entity of cosers) {
    if (entity.id !== currentEntityId) links.push({ viewKind: 'cosers', entity, kindLabel: '署名' });
  }
  for (const entity of characters) {
    if (entity.id !== currentEntityId) links.push({ viewKind: 'characters', entity, kindLabel: '角色' });
  }
  return links;
}

export function buildEntityMenuItems(set, { currentEntityId = null, onOpenEntity } = {}) {
  if (!onOpenEntity) return [];
  return buildAllEntityLinks(set, { currentEntityId }).map(link => ({
    key: `jump:${link.viewKind}:${link.entity.id}`,
    label: link.viewKind === 'cosers'
      ? `查看「${link.entity.name}」的全部作品`
      : `查看角色「${link.entity.name}」的全部作品`,
    onSelect: () => onOpenEntity(link.viewKind, link.entity)
  }));
}
