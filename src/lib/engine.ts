export type Match = {
  id: string; event_id: string; stage: 'round_robin' | 'knockout'; round_no: number; position: number
  entry_a: string | null; entry_b: string | null; status: 'waiting' | 'on_court' | 'finished'
  result_type: string | null; score_a: number | null; score_b: number | null; winner_entry: string | null
  winner_next_match: string | null; winner_next_slot: 'a' | 'b' | null; version: number
}
export type Draft = Omit<Match, 'version'>

export function shuffle<T>(list: T[]): T[] {
  const a = [...list]
  for (let i = a.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1))
    ;[a[i], a[j]] = [a[j], a[i]]
  }
  return a
}
const blank = (event_id: string, stage: Match['stage'], round_no: number, position: number): Draft => ({
  id: crypto.randomUUID(), event_id, stage, round_no, position, entry_a: null, entry_b: null,
  status: 'waiting', result_type: null, score_a: null, score_b: null, winner_entry: null,
  winner_next_match: null, winner_next_slot: null,
})

export function roundRobin(eventId: string, ids: string[]): Draft[] {
  const ring: (string | null)[] = shuffle(ids)
  if (ring.length % 2) ring.push(null)
  const out: Draft[] = []
  for (let r = 0; r < ring.length - 1; r++) {
    for (let i = 0; i < ring.length / 2; i++) {
      const a = ring[i], b = ring[ring.length - 1 - i]
      if (a && b) out.push({ ...blank(eventId, 'round_robin', r + 1, i), entry_a: a, entry_b: b })
    }
    ring.splice(1, 0, ring.pop()!)
  }
  return out
}

/** seeded = entry ids in seed order. Returned final-first so next-match links already exist on insert. */
export function knockout(eventId: string, seeded: string[], others: string[]): Draft[] {
  const ranked = [...seeded, ...shuffle(others)]
  let order = [1]
  while (order.length < ranked.length) order = order.flatMap((s) => [s, order.length * 2 + 1 - s])
  const rounds = Math.log2(order.length)
  const all: Draft[][] = []
  for (let r = rounds; r >= 1; r--) {
    const row = Array.from({ length: order.length / 2 ** r }, (_, i) => blank(eventId, 'knockout', r, i))
    const next = all[all.length - 1]
    if (next) row.forEach((m, i) => {
      m.winner_next_match = next[i >> 1].id
      m.winner_next_slot = i % 2 ? 'b' : 'a'
    })
    all.push(row)
  }
  all[all.length - 1].forEach((m, i) => {
    m.entry_a = ranked[order[2 * i] - 1] ?? null
    m.entry_b = ranked[order[2 * i + 1] - 1] ?? null
    const lone = m.entry_a && m.entry_b ? null : m.entry_a ?? m.entry_b
    if (lone) Object.assign(m, { status: 'finished', result_type: 'bye', winner_entry: lone })
  })
  return all.flat()
}

export const validScore = (a: number, b: number) =>
  Number.isInteger(a) && Number.isInteger(b) && a !== b && Math.min(a, b) >= 0 &&
  Math.max(a, b) === Math.min(30, Math.max(21, Math.min(a, b) + 2))

export function standings(ids: string[], matches: Match[], win = 2, loss = 0) {
  const rows = new Map(ids.map((id) => [id, { id, played: 0, won: 0, lost: 0, for: 0, against: 0, pts: 0, lot: Math.random() }]))
  const done = matches.filter((m) => m.status === 'finished' && m.result_type !== 'bye')
  for (const m of done) {
    for (const [id, f, a] of [[m.entry_a!, m.score_a!, m.score_b!], [m.entry_b!, m.score_b!, m.score_a!]] as const) {
      const r = rows.get(id)!
      const won = m.winner_entry === id
      r.played++; r.for += f; r.against += a; r.pts += won ? win : loss
      if (won) r.won++; else r.lost++
    }
  }
  const diff = (r: { for: number; against: number }) => r.for - r.against
  const list = [...rows.values()]
  const head = (x: string, y: string) => {
    const m = done.find((m) => [m.entry_a, m.entry_b].includes(x) && [m.entry_a, m.entry_b].includes(y))
    return !m ? 0 : m.winner_entry === x ? -1 : 1
  }
  return list.sort((x, y) => {
    if (x.pts !== y.pts) return y.pts - x.pts
    const tied = list.filter((r) => r.pts === x.pts)
    const same = tied.filter((r) => diff(r) === diff(x) && r.for === x.for)
    return (tied.length === 2 ? head(x.id, y.id) : 0) || diff(y) - diff(x) || y.for - x.for ||
      (tied.length > 2 && same.length === 2 ? head(x.id, y.id) : 0) || x.lot - y.lot
  })
}
