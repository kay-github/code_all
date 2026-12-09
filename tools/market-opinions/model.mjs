export const CAMPS = { bull: '多方', neutral: '中性', bear: '空方' };
export const LIMITS = { name: 80, opinion: 3000, label: 80, levels: 24, people: 2000, bytes: 3_500_000 };
const FORMAT = 'market-opinions';
const ID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export class BoardError extends Error {}

function requireValue(condition, message) {
  if (!condition) throw new BoardError(message);
}

export function validId(value) {
  return typeof value === 'string' && ID.test(value);
}

function record(value) {
  requireValue(value && typeof value === 'object' && !Array.isArray(value), '记录必须是 JSON 对象');
  return value;
}

function field(value, max, name, optional = false) {
  requireValue(typeof value === 'string', `${name}必须是文本`);
  const trimmed = value.trim();
  requireValue(trimmed.length <= max && (optional || trimmed), `${name}须为 ${optional ? 0 : 1}–${max} 字`);
  return trimmed;
}

function campOf(value) {
  requireValue(typeof value === 'string' && Object.hasOwn(CAMPS, value), '阵营必须为多方、中性或空方');
  return value;
}

function dateOf(value) {
  requireValue(typeof value === 'string' && /^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d\.\d{3}Z$/.test(value)
    && Number.isFinite(Date.parse(value)) && new Date(value).toISOString() === value, '更新时间格式无效');
  return value;
}

function positionOf(value) {
  const { camp, opinion, levels } = record(value);
  requireValue(Array.isArray(levels) && levels.length <= LIMITS.levels, `具体点位最多填写 ${LIMITS.levels} 项`);
  return {
    camp: campOf(camp),
    opinion: field(opinion, LIMITS.opinion, '核心观点'),
    levels: levels.map(item => {
      const { label, value: number } = record(item);
      requireValue(typeof number === 'number' && Number.isFinite(number), '点位必须是有效数字');
      return { label: field(label, LIMITS.label, '点位说明', true), value: number };
    }),
  };
}

function personFields(value) {
  return { name: field(record(value).name, LIMITS.name, '人物名称'), ...positionOf(value) };
}

export function exportBoard(people) {
  return { format: FORMAT, version: 1, people };
}

export function readImport(value) {
  const { format, version, people } = record(value);
  requireValue(format === FORMAT && version === 1 && Array.isArray(people), '请选择本看板导出的 JSON 文件');
  requireValue(people.length <= LIMITS.people, `最多导入 ${LIMITS.people} 人`);
  const ids = new Set();
  return people.map((item, index) => {
    try {
      const { id, updatedAt, history } = record(item);
      requireValue(validId(id), '人物 ID 无效');
      requireValue(!ids.has(id.toLowerCase()), '文件内含有重复的人物 ID');
      ids.add(id.toLowerCase());
      requireValue(Array.isArray(history), '变更历史必须为数组');
      return {
        id: id.toLowerCase(),
        ...personFields(item),
        updatedAt: dateOf(updatedAt),
        history: history.map(entry => {
          const { at, before, after } = record(entry);
          return { at: dateOf(at), before: positionOf(before), after: positionOf(after) };
        }),
      };
    } catch (error) {
      if (!(error instanceof BoardError)) throw error;
      throw new BoardError(`第 ${index + 1} 条记录 · ${error.message}`);
    }
  });
}

export function additions(people, incoming) {
  const ids = new Set(people.map(person => person.id));
  return incoming.filter(person => !ids.has(person.id));
}

export function statistics(people) {
  const counts = { bull: 0, neutral: 0, bear: 0 };
  for (const person of people) counts[person.camp] += 1;
  const total = people.length;
  return { counts, total, sentiment: total ? (counts.bull - counts.bear) / total * 100 : null };
}

function currentPosition({ camp, opinion, levels }) {
  return { camp, opinion, levels };
}

function updatePerson(person, fields, at) {
  const before = currentPosition(person);
  const after = currentPosition(fields);
  const changed = JSON.stringify(before) !== JSON.stringify(after);
  if (!changed && fields.name === person.name) return person;
  return {
    id: person.id, ...fields, updatedAt: at,
    history: changed ? [...person.history, { at, before, after }] : person.history,
  };
}

export function applyOperation(people, operation, at) {
  const { action, personId, fields, target, backup } = record(operation);
  if (action === 'import') {
    const incoming = additions(people, readImport(backup));
    requireValue(people.length + incoming.length <= LIMITS.people, `看板最多保存 ${LIMITS.people} 人`);
    return incoming.length ? [...people, ...incoming] : people;
  }
  requireValue(validId(personId), '人物 ID 无效');
  const index = people.findIndex(person => person.id === personId);
  if (action === 'create') {
    requireValue(index < 0, '此人物已存在');
    requireValue(people.length < LIMITS.people, `看板最多保存 ${LIMITS.people} 人`);
    return [...people, { id: personId, ...personFields(fields), updatedAt: at, history: [] }];
  }
  requireValue(index >= 0, '该人物已不存在');
  const person = people[index];
  if (action === 'delete') return people.filter(item => item.id !== personId);
  if (action === 'edit') {
    const updated = updatePerson(person, personFields(fields), at);
    if (updated === person) return people;
    if (updated.camp !== person.camp) return [...people.filter(item => item.id !== personId), updated];
    return people.map(item => item === person ? updated : item);
  }
  requireValue(action === 'move', '不支持的看板操作');
  const { camp, anchorId, side } = record(target);
  const nextCamp = campOf(camp);
  requireValue(anchorId === null || validId(anchorId), '目标位置无效');
  requireValue(side === 'before' || side === 'after', '目标位置无效');
  if (anchorId === personId) return people;
  const next = people.filter(item => item !== person);
  const anchor = anchorId === null ? -1 : next.findIndex(item => item.id === anchorId && item.camp === nextCamp);
  requireValue(anchorId === null || anchor >= 0, '目标人物已移动');
  const updated = updatePerson(person, { name: person.name, ...currentPosition(person), camp: nextCamp }, at);
  next.splice(anchor < 0 ? next.length : anchor + (side === 'after' ? 1 : 0), 0, updated);
  const previousOrder = people.filter(item => item.camp === nextCamp);
  const nextOrder = next.filter(item => item.camp === nextCamp);
  return previousOrder.length === nextOrder.length && nextOrder.every((item, i) => item === previousOrder[i])
    ? people : next;
}
