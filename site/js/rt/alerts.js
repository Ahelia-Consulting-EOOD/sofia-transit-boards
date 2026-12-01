// Service alerts from the city GTFS Realtime alerts feed, prepared for the
// on-board notice cards (type e, Annex 1 pages 14-27). Only what the feed
// carries is shown: the title is the name of the alert's effect (the feed's
// header_text is empty), the lines are the feed's informed entities, the text
// is the feed's description. Replacement transport and severity are not in
// the feed and are not invented. The rules are documented in
// docs/architecture.md, section „Динамичен изглед“.

import { translated } from '../gtfs-rt.js';
import { indexCore, compareRoutes } from '../schedule.js';
import { routeFor } from './surface.js';
import { TIME_ZONE } from '../metro-rt.js';

/** GTFS Realtime Alert.Effect → card title in Bulgarian and English. */
export const EFFECT = {
  NO_SERVICE: { bg: 'Нарушено движение', en: 'Disrupted service' },
  REDUCED_SERVICE: { bg: 'Намалено движение', en: 'Reduced service' },
  SIGNIFICANT_DELAYS: { bg: 'Закъснения', en: 'Significant delays' },
  DETOUR: { bg: 'Маршрутни промени', en: 'Route alteration' },
  ADDITIONAL_SERVICE: { bg: 'Допълнителни курсове', en: 'Additional service' },
  MODIFIED_SERVICE: { bg: 'Промени в движението', en: 'Modified service' },
  OTHER_EFFECT: { bg: 'Съобщение', en: 'Notice' },
  UNKNOWN_EFFECT: { bg: 'Съобщение', en: 'Notice' },
  STOP_MOVED: { bg: 'Преместена спирка', en: 'Stop moved' },
  NO_EFFECT: { bg: 'Информация', en: 'Information' },
  ACCESSIBILITY_ISSUE: { bg: 'Ограничена достъпност', en: 'Accessibility issue' },
};

/** GTFS Realtime Alert.Cause → name in Bulgarian and English. */
export const CAUSE = {
  UNKNOWN_CAUSE: null,
  OTHER_CAUSE: null,
  TECHNICAL_PROBLEM: { bg: 'техническа неизправност', en: 'technical problem' },
  STRIKE: { bg: 'стачка', en: 'strike' },
  DEMONSTRATION: { bg: 'демонстрация', en: 'demonstration' },
  ACCIDENT: { bg: 'произшествие', en: 'accident' },
  HOLIDAY: { bg: 'празник', en: 'holiday' },
  WEATHER: { bg: 'метеорологични условия', en: 'weather' },
  MAINTENANCE: { bg: 'ремонтни дейности', en: 'maintenance' },
  CONSTRUCTION: { bg: 'строителни работи', en: 'construction' },
  POLICE_ACTIVITY: { bg: 'действия на полицията', en: 'police activity' },
  MEDICAL_EMERGENCY: { bg: 'спешен медицински случай', en: 'medical emergency' },
};

const ENTITIES = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", nbsp: ' ', ndash: '–', mdash: '—', laquo: '«', raquo: '»', bdquo: '„', ldquo: '“', rdquo: '”', hellip: '…' };

/** Plain paragraphs of an HTML description: block tags end a paragraph, other tags are dropped, entities decoded. */
export function htmlToText(html) {
  if (!html) return [];
  const text = String(html)
    .replace(/<\s*br\s*\/?>/gi, '\n')
    .replace(/<\/\s*(p|div|li|h\d)\s*>/gi, '\n\n')
    .replace(/<[^>]*>/g, '')
    .replace(/&(#x[0-9a-f]+|#\d+|[a-z]+);/gi, (m, e) => {
      if (e[0] === '#') return String.fromCodePoint(e[1] === 'x' || e[1] === 'X' ? parseInt(e.slice(2), 16) : parseInt(e.slice(1), 10));
      return ENTITIES[e.toLowerCase()] ?? m;
    });
  return text.split(/\n\s*\n/).map((p) => p.replace(/[ \t ]+/g, ' ').replace(/\s*\n\s*/g, ' ').trim()).filter(Boolean);
}

/**
 * The alerts in force at refS or starting later, as entities with their
 * nearest active period: [{id, alert, period {start, end}, current}]. An alert
 * without active_period is in force until the feed drops it.
 */
export function activeAlerts(feed, refS) {
  const out = [];
  for (const e of feed?.entity ?? []) {
    const a = e.alert;
    if (!a || e.is_deleted) continue;
    const periods = (a.active_period ?? []).map((p) => ({ start: p.start ? Number(p.start) : null, end: p.end ? Number(p.end) : null }));
    if (!periods.length) { out.push({ id: e.id, alert: a, period: { start: null, end: null }, current: true }); continue; }
    const live = periods.filter((p) => p.end === null || p.end >= refS).sort((x, y) => (x.start ?? 0) - (y.start ?? 0));
    if (!live.length) continue;
    const p = live[0];
    out.push({ id: e.id, alert: a, period: p, current: p.start === null || p.start <= refS });
  }
  return out;
}

/**
 * Alerts of the same text, cause, effect and period merged into one: the city
 * feed repeats a notice once per line it names. Returns [{ids, alert, period,
 * current, routeIds, stopIds, routeTypes}] in feed order.
 */
export function mergeAlerts(list) {
  const byKey = new Map();
  for (const x of list) {
    const a = x.alert;
    const key = [a.cause, a.effect, x.period.start, x.period.end, translated(a.header_text, 'bg'), translated(a.description_text, 'bg')].join('\u0000');
    let m = byKey.get(key);
    if (!m) { m = { ids: [], alert: a, period: x.period, current: x.current, routeIds: [], stopIds: [], routeTypes: [] }; byKey.set(key, m); }
    m.ids.push(x.id);
    for (const ie of a.informed_entity ?? []) {
      if (ie.route_id && !m.routeIds.includes(ie.route_id)) m.routeIds.push(ie.route_id);
      if (ie.stop_id && !m.stopIds.includes(ie.stop_id)) m.stopIds.push(ie.stop_id);
      if (ie.route_type !== undefined && !ie.route_id && !ie.stop_id && !m.routeTypes.includes(ie.route_type)) m.routeTypes.push(ie.route_type);
    }
  }
  return [...byKey.values()];
}

/**
 * The merged alerts that concern a selection: those that name one of its
 * stops, one of the lines that call at it, or the whole mode of such a line
 * (GTFS route_type 0 tram, 3 bus, 11 trolleybus, 1 metro).
 */
export function alertsForSelection(merged, core, stopIds, routeIds) {
  const stops = new Set(stopIds);
  const routes = new Set(routeIds);
  const types = new Set([...routes].map((id) => ROUTE_TYPE[routeFor(core, id).type]));
  return merged.filter((m) => m.stopIds.some((s) => stops.has(s)) || m.routeIds.some((r) => routes.has(r)) || m.routeTypes.some((t) => types.has(Number(t))));
}

const ROUTE_TYPE = { tram: 0, metro: 1, bus: 3, trolley: 11 };
const fmtDate = new Intl.DateTimeFormat('bg-BG', { timeZone: TIME_ZONE, day: '2-digit', month: '2-digit', year: 'numeric' });
const fmtTime = new Intl.DateTimeFormat('bg-BG', { timeZone: TIME_ZONE, hour: '2-digit', minute: '2-digit', hourCycle: 'h23' });

/**
 * A period bound as dd.mm.yyyy, with the time when it is not a day edge.
 * The city feed writes calendar dates as midnight UTC (start) and 23:59:59
 * UTC (end): the notice „Считано от 25.11.2026“ starts at 1795564800, which is
 * 25.11.2026 00:00 UTC and 02:00 in Sofia. Such a bound is shown as the UTC
 * date without a time; any other bound is shown in Sofia time.
 */
export function when(s, isEnd) {
  const sod = ((s % 86400) + 86400) % 86400;
  if (isEnd ? sod === 86399 : sod === 0) {
    const d = new Date(s * 1000);
    return `${String(d.getUTCDate()).padStart(2, '0')}.${String(d.getUTCMonth() + 1).padStart(2, '0')}.${d.getUTCFullYear()}`;
  }
  const d = new Date(s * 1000);
  const date = fmtDate.format(d).replace(/\s*г\.?$/, '');
  const t = fmtTime.format(d);
  const dayEdge = isEnd ? t === '23:59' : t === '00:00';
  return dayEdge ? date : `${date} ${t}`;
}

/** The period line of a card, as on the originals: „От … до …:“ / "From … until …:". */
export function periodLine(period, lang) {
  const { start, end } = period;
  if (lang === 'en') {
    if (start && end) return `From ${when(start)} until ${when(end, true)}:`;
    if (start) return `From ${when(start)}:`;
    if (end) return `Until ${when(end, true)}:`;
    return '';
  }
  if (start && end) return `От ${when(start)} до ${when(end, true)}:`;
  if (start) return `От ${when(start)}:`;
  if (end) return `До ${when(end, true)}:`;
  return '';
}

/**
 * Everything one card shows, in language `lang` ("bg" or "en").
 * Returns {kind: "alert" | "news", lang, lines [{routeId, short, type, night,
 * excursion, metro (1-4 or 0)}], modes [type], title, header (or ""), period, paragraphs,
 * cause (or null), url (or null), fallback (true when the feed had no text in
 * `lang` and another language is shown), effect, causeCode, current}.
 */
export function alertCardModel(m, core, lang) {
  const a = m.alert;
  const ix = indexCore(core);
  const lines = m.routeIds.map((id) => routeFor(core, id)).sort(compareRoutes).map((r) => ({
    routeId: r.id, short: r.short, type: r.type, night: !!r.night, excursion: !!r.excursion, metro: r.type === 'metro' ? Number(/\d+/.exec(r.short)?.[0] ?? 0) : 0,
  }));
  const modes = [...new Set(lines.map((l) => l.type))];
  const has = (ts) => (ts?.translation ?? []).some((t) => t.language === lang && t.text && t.text.trim());
  const descHtml = translated(a.description_text, lang) ?? '';
  const header = (translated(a.header_text, lang) ?? '').trim();
  const title = (EFFECT[a.effect] ?? EFFECT.UNKNOWN_EFFECT)[lang];
  const cause = CAUSE[a.cause]?.[lang] ?? null;
  const stops = m.stopIds.map((id) => ix.stops.get(id)).filter(Boolean).map((s) => (lang === 'en' ? s.nameEn : s.name) + (s.code ? ` (${s.code})` : ''));
  return {
    kind: a.effect === 'ADDITIONAL_SERVICE' ? 'news' : 'alert',
    lang,
    lines,
    modes,
    title,
    header,
    period: periodLine(m.period, lang),
    paragraphs: htmlToText(descHtml),
    stops,
    cause,
    url: translated(a.url, lang) || null,
    fallback: !has(a.description_text) && !!descHtml,
    effect: a.effect,
    causeCode: a.cause,
    current: m.current,
  };
}

/**
 * The text of the ticker on a metro screen: one sentence per alert of the
 * surface lines around the station, in Bulgarian and then in English; the
 * description is not shown, only the effect and the lines. A metro line is
 * named by the digit of its number, as everywhere on the boards: „метро 1“.
 * Returns {bg, en} or null when there is nothing to say.
 */
export function tickerText(merged, core) {
  if (!merged.length) return null;
  const part = (m, lang) => {
    const lines = m.routeIds.map((id) => routeFor(core, id)).sort(compareRoutes);
    const label = (EFFECT[m.alert.effect] ?? EFFECT.UNKNOWN_EFFECT)[lang];
    const names = lines.map((r) => (lang === 'en' ? MODE_EN : MODE_BG)[r.type] + ' ' + lineNumber(r)).join(', ');
    return names ? `${label}: ${names}.` : `${label}.`;
  };
  return { bg: merged.map((m) => part(m, 'bg')).join('  '), en: merged.map((m) => part(m, 'en')).join('  ') };
}

const lineNumber = (r) => (r.type === 'metro' ? /\d+/.exec(r.short)?.[0] ?? r.short : r.short);
const MODE_BG = { bus: 'автобус', tram: 'трамвай', trolley: 'тролейбус', metro: 'метро' };
const MODE_EN = { bus: 'bus', tram: 'tram', trolley: 'trolleybus', metro: 'metro' };
