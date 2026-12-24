const el = (id) => document.getElementById(id);
const node = (tag, text) => {
  const out = document.createElement(tag);
  if (text !== undefined) out.textContent = text;
  return out;
};
const money = (value) => (value / 100).toLocaleString('zh-CN', { maximumFractionDigits: 2 });
const format = (value, unit) =>
  value == null
    ? '—'
    : unit === '分'
      ? money(value)
      : value.toLocaleString('zh-CN', { maximumFractionDigits: 3 });
const by = {
  $ownerDepartment: (a) => a.departments.at(-1),
  $ownerPost: (a) => a.post,
  $company: (a) => a.company,
};
const { arrays, events } = await (await fetch('/catalog')).json();
const sources = new Map(),
  metrics = [];
for (const { address, label, fields, independent } of arrays) {
  const key = address.array.definition;
  if (!sources.has(key)) sources.set(key, { key, label, fields, ids: [], independent });
  const src = sources.get(key);
  src.ids.push(address.array.id);
  // A field must be readable on every selected instance.
  for (const k of Object.keys(src.fields)) if (!Object.hasOwn(fields, k)) delete src.fields[k];
}
for (const src of sources.values()) {
  const group = node('fieldset');
  group.append(node('legend', src.label));
  function add(label, grain, op, field, unit) {
    const id = 'metric_' + metrics.length;
    const box = node('input');
    box.id = id;
    box.type = 'checkbox';
    box.defaultChecked = ['duration', 'quantity', 'paid_cents'].includes(field);
    box.checked = box.defaultChecked;
    const line = node('label');
    line.append(box, label);
    group.append(line);
    metrics.push({ id, box, label, grain, field, unit, op, src });
  }
  for (const [key, f] of Object.entries(src.fields)) {
    if (['integer', 'minutes'].includes(f.type)) {
      add(f.label, src.independent ? 'actions' : 'current', 'sum', key, f.unit ?? '分钟');
    }
  }
  if (!src.independent) add('事项笔数', 'current', 'count', undefined, '笔');
  add(src.label + '动作次数', 'actions', 'count', undefined, '次');
  if (src.independent) {
    const filter = node('select');
    filter.setAttribute('aria-label', group.firstChild.textContent + '范围');
    filter.append(new Option('全部记录', ''));
    for (const event of events.filter((e) => src.ids.includes(e.arrayId))) {
      const time = new Date(event.at).toLocaleTimeString('zh-CN', {
        timeZone: 'Asia/Shanghai',
        hour: '2-digit',
        minute: '2-digit',
      });
      const what = Object.entries(event.changes)
        .filter(([k]) => src.fields[k]?.type !== 'text')
        .map(([k, v]) => v.after + (src.fields[k].unit ?? ''))
        .join(' ');
      filter.append(
        new Option(
          [time, event.operator.user.name, what || event.actionLabel].join(' '),
          event.eventId,
        ),
      );
    }
    src.filter = filter;
    group.append(filter);
  }
  el('metrics').append(group);
}
const options = (id, items, preferred = el(id).value) => {
  el(id).replaceChildren(...items.map((m) => new Option(m.label, m.id)));
  if (items.some((m) => m.id === preferred)) el(id).value = preferred;
};
let sequence = 0;
async function refresh(reset = false) {
  const current = ++sequence;
  const selected = metrics.filter((m) => m.box.checked);
  el('status').textContent = '';
  for (const id of ['result', 'trace', 'plan', 'count']) el(id).replaceChildren();
  el('focus').textContent = '原始记录';
  const op = el('op').value;
  el('factor').hidden = op !== 'scale';
  el('right').hidden = op === 'scale' || !op;
  el('left').hidden = !op;
  options('left', selected, reset ? metrics.find((m) => m.field === 'duration').id : undefined);
  const left = selected.find((m) => m.id === el('left').value);
  const others = selected.filter((m) => !['add', 'sub'].includes(op) || m.unit === left.unit);
  options('right', others, reset ? metrics.find((m) => m.field === 'quantity').id : undefined);
  if (!selected.length) {
    el('status').textContent = '请至少选择一项数据。';
    return;
  }
  const dim = el('group').value;
  const inputs = new Map();
  for (const m of selected) {
    const key = m.src.key + '/' + m.grain;
    if (!inputs.has(key)) inputs.set(key, { arrayIds: m.src.ids, grain: m.grain, measures: {} });
    if (m.src.filter?.value)
      inputs.get(key).where = [{ field: '$event', op: 'eq', value: m.src.filter.value }];
    inputs.get(key).measures[m.id] = { op: m.op, field: m.field };
  }
  const plan = { groupBy: [dim], sources: [...inputs.values()] };
  if (op) {
    if (op === 'scale' && (!el('factor').value || !el('factor').checkValidity())) {
      el('status').textContent = '请填写 0 至 100 之间的模拟系数。';
      return;
    }
    plan.calculate = [
      {
        as: 'extra',
        op,
        left: left.id,
        right: op === 'scale' ? Number(el('factor').value) : el('right').value,
      },
    ];
  }
  el('plan').textContent = JSON.stringify(plan, null, 2);
  const response = await fetch('/combine', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(plan),
  });
  const data = await response.json();
  if (current !== sequence) return;
  if (!response.ok) {
    el('status').textContent = data.error;
    return;
  }
  const { rows, units } = data;
  const cols = [...selected];
  if (op) cols.push({ id: 'extra', label: op === 'scale' ? '模拟值' : '计算值' });
  const header = el('result').createTHead().insertRow();
  header.append(node('th', el('group').selectedOptions[0].text));
  for (const { id, label } of cols) {
    const th = node('th', label);
    th.append(node('small', units[id] === '分' ? '元' : units[id]));
    header.append(th);
  }
  const body = el('result').createTBody();
  for (const row of rows) {
    const tr = body.insertRow();
    const group = arrays.map((a) => by[dim](a.address)).find((r) => r.id === row[dim]);
    const link = node('button', group?.name ?? row[dim]);
    tr.insertCell().append(link);
    for (const { id } of cols) {
      const cell = tr.insertCell();
      cell.textContent = format(row[id], units[id]);
      if (id === 'extra') cell.className = 'derived';
    }
    tr.onclick = () => {
      for (const r of body.rows) r.classList.toggle('active', r === tr);
      const relevant = events.filter(
        (e) =>
          by[dim](e.address).id === row[dim] &&
          selected.some(
            (m) =>
              m.src.ids.includes(e.arrayId) &&
              (!m.src.filter?.value || m.src.filter.value === e.eventId),
          ),
      );
      detail(link.textContent, relevant);
    };
  }
  body.rows[0]?.click();
}
function detail(label, items) {
  el('focus').textContent = label + ' · 原始记录';
  el('count').textContent = '本组 ' + items.length + ' 次动作 / 样本共 ' + events.length + ' 次';
  const table = el('trace');
  table.replaceChildren();
  const head = table.createTHead().insertRow();
  for (const title of ['时间', '经办人 / 操作岗', '动作 / 职责', '本次记录'])
    head.append(node('th', title));
  const body = table.createTBody();
  for (const e of items) {
    const tr = body.insertRow();
    const op = e.operator;
    function cell(title, subtitle) {
      const td = tr.insertCell();
      td.append(title, node('small', subtitle));
    }
    cell(
      new Date(e.at).toLocaleTimeString('zh-CN', {
        timeZone: 'Asia/Shanghai',
        hour: '2-digit',
        minute: '2-digit',
      }),
      e.eventId,
    );
    cell(op.user.name, op.post.name);
    cell(e.actionLabel, op.duty?.name ?? '未配置职责说明');
    const spec = sources.get(e.address.array.definition);
    const values = Object.entries(e.changes).map(([key, { after }]) => {
      const field = spec.fields[key];
      let value = after;
      if (typeof value === 'number')
        value = format(value, field.unit) + (field.unit === '分' ? ' 元' : (field.unit ?? ''));
      return field.label + ' ' + value;
    });
    const td = tr.insertCell();
    if (!values.length) td.textContent = '无数元变化';
    for (const v of values) td.append(node('div', v));
    td.append(node('small', [e.address.array.name, e.number].filter(Boolean).join(' · ')));
  }
}
function update(reset = false) {
  refresh(reset).catch(() => {
    el('status').textContent = '查询失败，请确认本地试用服务仍在运行。';
  });
}
function restore() {
  for (const m of metrics) m.box.checked = m.box.defaultChecked;
  for (const src of sources.values()) if (src.filter) src.filter.value = '';
  el('op').value = 'div';
  el('factor').value = '0.9';
  el('group').value = '$ownerDepartment';
  update(true);
}
document.addEventListener('change', () => update());
el('reset').onclick = restore;
restore();
