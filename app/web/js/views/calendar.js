import { get } from '../api.js';
import { h, pageHead, rule, fmtDate, empty } from '../ui.js';

const DAY = 86400000;
const iso = (d) => d.toISOString().slice(0, 10);

export async function render(el, ctx) {
  const offset = Number(ctx.query.get('m') || 0);
  const now = new Date();
  const from = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth() + offset, 1));
  const to = new Date(Date.UTC(from.getUTCFullYear(), from.getUTCMonth() + 1, 0));
  const cal = await get(`/v1/calendar?from=${iso(from)}&to=${iso(to)}`);
  const days = Math.round((to - from) / DAY) + 1;
  const month = new Intl.DateTimeFormat('pt-MZ', { month: 'long', year: 'numeric', timeZone: 'UTC' }).format(from);

  el.append(pageHead('Equipa', 'Calendário', 'Férias e ausências da equipa. Motivos confidenciais aparecem apenas como "Ausente".',
    h('a.btn.btn--sm.btn--ghost', { href: `#/calendario?m=${offset - 1}` }, '← Mês anterior'),
    h('a.btn.btn--sm.btn--ghost', { href: `#/calendario?m=${offset + 1}` }, 'Mês seguinte →')));
  el.append(rule(month, null));

  const byPerson = new Map();
  for (const e of cal.events) {
    if (!byPerson.has(e.employeeId)) byPerson.set(e.employeeId, { name: e.name, items: [] });
    byPerson.get(e.employeeId).items.push(e);
  }
  if (!byPerson.size) el.append(empty('Ninguém ausente neste mês.'));
  else {
    const rows = [...byPerson.values()].sort((a, b) => a.name.localeCompare(b.name, 'pt'));
    el.append(h('div.cal', rows.map((p) => {
      const bar = h('div.cal-bar');
      const desc = [];
      for (const e of p.items) {
        const s = Math.max(0, (Date.parse(e.start) - from) / DAY), en = Math.min(days - 1, (Date.parse(e.end) - from) / DAY);
        const span = h('span', { class: e.status === 'PENDING_APPROVAL' ? 'pending' : '', title: `${e.label || (e.status === 'PENDING_APPROVAL' ? 'Férias (pendente)' : 'Férias')}: ${fmtDate(e.start)} – ${fmtDate(e.end)}` });
        span.style.left = (s / days) * 100 + '%'; span.style.width = ((en - s + 1) / days) * 100 + '%';
        bar.append(span);
        desc.push(`${e.type === 'leave' ? (e.status === 'PENDING_APPROVAL' ? 'Férias pendentes' : 'Férias') : e.label} de ${fmtDate(e.start)} a ${fmtDate(e.end)}`);
      }
      bar.setAttribute('role', 'img'); bar.setAttribute('aria-label', desc.join('; '));
      return h('div.cal-row', h('span', p.name), bar);
    })));
    el.append(h('p.xs.muted', 'Azul: férias aprovadas ou ausência. Riscado: pedido por aprovar.'));
  }
  if (cal.holidays.length) {
    el.append(rule('Feriados da empresa', null));
    el.append(h('ul.ruled', cal.holidays.map((d) => h('li', h('span.main', d.name), h('span.small', fmtDate(d.day))))));
  }
}
