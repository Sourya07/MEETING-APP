import type { Person } from './api';

const norm = (s?: string) => String(s || '').toLowerCase().replace(/[^\p{L}\p{N} ]/gu, ' ').trim();

/** Same matching the server uses: full name, then first name, then contains. */
export function findPerson(people: Person[] = [], owner?: string): Person | null {
  const o = norm(owner);
  if (!o || o === 'unassigned') return null;
  return people.find((p) => norm(p.name) === o)
    || people.find((p) => o.split(' ')[0] === norm(p.name).split(' ')[0])
    || people.find((p) => o.includes(norm(p.name)) || norm(p.name).includes(o))
    || null;
}

/** Where a person would be pinged, e.g. "Slack + Discord", or null if nowhere. */
export function pingWhere(p: Person | null) {
  if (!p) return null;
  const at = [p.slack && 'Slack', p.discord && 'Discord', p.email && 'email'].filter(Boolean);
  return at.length ? at.join(' + ') : null;
}
