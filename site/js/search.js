// Search over stop names (Bulgarian and English), stop codes and metro
// stations. Pure functions, used by app.js and tested in Node.

const fold = (s) => String(s).toLocaleLowerCase('bg').replace(/[„“"'.,()–-]/g, ' ').replace(/\s+/g, ' ').trim();

/**
 * Search entries for the metro stations and the served surface poles.
 * poles: the result of map.js servedPoles(core).
 * Returns [{kind, id, name, nameEn, code, text}] where text is the folded search text.
 */
export function buildSearchIndex(core, poles) {
  const out = [];
  for (const st of core.stations) {
    out.push({ kind: 'station', id: st.id, name: st.name, nameEn: st.nameEn, code: '', text: fold(`${st.name} ${st.nameEn} метро metro`) });
  }
  for (const p of poles) {
    out.push({ kind: 'stop', id: p.code, name: p.name, nameEn: p.nameEn, code: p.code, text: fold(`${p.name} ${p.nameEn}`) });
  }
  return out;
}

/**
 * Entries matching query q, best first, at most `limit`. A query of digits
 * matches stop codes (with or without leading zeros: "328" finds 0328); other
 * queries match when every word starts a word of the name. Stations come before
 * stops with the same quality of match.
 */
export function search(index, q, limit = 12) {
  const query = fold(q);
  if (!query) return [];
  const scored = [];
  if (/^\d+$/.test(query)) {
    const n = String(+query);
    for (const e of index) {
      if (!e.code) continue;
      const c = String(+e.code);
      if (e.code === query || c === n) scored.push([0, e]);
      else if (e.code.startsWith(query) || c.startsWith(n)) scored.push([1, e]);
    }
  } else {
    const words = query.split(' ');
    for (const e of index) {
      const tw = e.text.split(' ');
      if (!words.every((w) => tw.some((t) => t.startsWith(w)))) continue;
      const nameStarts = fold(e.name).startsWith(query) || fold(e.nameEn).startsWith(query);
      scored.push([(nameStarts ? 0 : 2) + (e.kind === 'station' ? 0 : 1), e]);
    }
  }
  scored.sort((a, b) => a[0] - b[0] || a[1].name.localeCompare(b[1].name, 'bg') || a[1].code.localeCompare(b[1].code));
  return scored.slice(0, limit).map((x) => x[1]);
}
