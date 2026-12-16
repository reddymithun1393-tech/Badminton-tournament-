import { useEffect, useState, type FormEvent, type ReactNode } from 'react'
import { supabase } from './lib/supabase'
import { knockout, roundRobin, standings, validScore, type Match } from './lib/engine'

const tables = ['players', 'tournaments', 'events', 'entries', 'entry_players', 'matches', 'settings'] as const
type Data = Record<(typeof tables)[number], any[]>
const db = supabase!
const input = 'rounded border border-white/30 bg-[#0b1736] p-2'
const btn = 'rounded bg-[#c6ff3d] px-3 py-2 font-semibold text-[#0b1736] disabled:opacity-40'
const card = 'rounded-lg bg-white/5 p-4'

async function load(): Promise<Data> {
  const out = {} as Data
  for (const t of tables) {
    out[t] = []
    for (let from = 0; ; from += 1000) {
      const { data, error } = await db.from(t).select('*').order(t === 'entry_players' ? 'entry_id' : 'id').range(from, from + 999)
      if (error) throw error
      out[t].push(...data)
      if (data.length < 1000) break
    }
  }
  return out
}
const check = async (q: PromiseLike<{ error: { message: string } | null }>) => {
  const { error } = await q
  if (error) throw new Error(error.message)
}

export default function App() {
  const [user, setUser] = useState(false)
  const [data, setData] = useState<Data>()
  const [msg, setMsg] = useState('')
  const [tab, setTab] = useState<'play' | 'rank'>('play')
  const [tid, setTid] = useState('')
  const [eid, setEid] = useState('')

  useEffect(() => {
    if (!supabase) return
    const { data: sub } = db.auth.onAuthStateChange((_, s) => setUser(!!s))
    return () => sub.subscription.unsubscribe()
  }, [])
  const refresh = () => load().then(setData)
  useEffect(() => { if (user) refresh().catch((e) => setMsg(e.message)) }, [user])

  async function run(job: () => Promise<unknown>) {
    setMsg('')
    try { await job() } catch (e) { setMsg(`Not saved: ${(e as Error).message}`) }
    await refresh().catch(() => setMsg('Connection lost. Check the internet and retry.'))
  }
  const submit = (fn: (f: Record<string, string>) => Promise<unknown>) => (e: FormEvent<HTMLFormElement>) => {
    e.preventDefault()
    const form = e.currentTarget
    const values = Object.fromEntries(new FormData(form)) as Record<string, string>
    run(async () => { await fn(values); form.reset() })
  }

  const shell = (body: ReactNode) => (
    <main className="min-h-screen bg-[#0b1736] p-4 text-white">
      <div className="mx-auto flex max-w-4xl flex-col gap-4">
        <h1 className="text-3xl font-bold">6th Cross Smashers</h1>
        {msg && <p role="alert" className="text-orange-300">{msg}</p>}
        {body}
      </div>
    </main>
  )
  if (!supabase) return shell(<p>Add your Supabase details to .env, then restart.</p>)
  if (!user) return shell(
    <form className="flex max-w-sm flex-col gap-3" onSubmit={async (e) => {
      e.preventDefault()
      const f = new FormData(e.currentTarget)
      const { error } = await db.auth.signInWithPassword({ email: String(f.get('email')), password: String(f.get('password')) })
      setMsg(error ? error.message : '')
    }}>
      <input className={input} name="email" type="email" placeholder="Email" required />
      <input className={input} name="password" type="password" placeholder="Password" required />
      <button className={btn}>Sign in</button>
    </form>,
  )
  if (!data) return shell(<p>Loading…</p>)

  const cfg = data.settings[0]
  if (!cfg) return shell(<p>No access. Add this account to the organisers table.</p>)
  const tour = data.tournaments.find((t) => t.id === tid)
  const events = data.events.filter((e) => e.tournament_id === tid)
  const event = events.find((e) => e.id === eid)
  const playersOf = (entry: string) => data.entry_players.filter((p) => p.entry_id === entry)
    .sort((a, b) => a.slot - b.slot).map((p) => data.players.find((x) => x.id === p.player_id))
  const label = (entry: string | null) => (entry ? playersOf(entry).map((p) => p?.full_name).join(' / ') : 'To be decided')
  const matchesOf = (id: string): Match[] => data.matches.filter((m) => m.event_id === id)
    .sort((a, b) => a.round_no - b.round_no || a.position - b.position)
  const entriesOf = (id: string) => data.entries.filter((e) => e.event_id === id)

  async function addEvent(f: Record<string, string>) {
    const size = f.category === 'doubles' ? 2 : 1
    const lines = f.names.split('\n').map((l) => l.split('/').map((n) => n.trim()).filter(Boolean)).filter((l) => l.length)
    const names = lines.flat().map((n) => n.toLowerCase())
    const seeds = Number(f.seeds) || 0
    if (lines.length < 2 || lines.some((l) => l.length !== size)) throw new Error(`Enter at least 2 lines with ${size} name(s) each`)
    if (new Set(names).size !== names.length) throw new Error('A player is listed twice')
    const id = crypto.randomUUID()
    await check(db.from('events').insert({ id, tournament_id: tid, name: f.name, category: f.category, format: f.format }))
    try {
      for (const [i, line] of lines.entries()) {
        const entry = crypto.randomUUID()
        await check(db.from('entries').insert({ id: entry, event_id: id, seed: i < seeds ? i + 1 : null }))
        for (const [s, name] of line.entries()) {
          let player = data!.players.find((p) => p.full_name.toLowerCase() === name.toLowerCase())?.id
          if (!player) {
            player = crypto.randomUUID()
            await check(db.from('players').insert({ id: player, full_name: name }))
          }
          await check(db.from('entry_players').insert({ entry_id: entry, event_id: id, player_id: player, slot: s + 1 }))
        }
      }
    } catch (e) {
      await db.from('events').delete().eq('id', id)
      throw e
    }
    setEid(id)
  }

  async function draw() {
    const list = entriesOf(eid)
    if (matchesOf(eid).length && !confirm('Regenerate? All results in this category will be erased.')) return
    const seeded = list.filter((e) => e.seed).sort((a, b) => a.seed - b.seed).map((e) => e.id)
    const made = event!.format === 'round_robin'
      ? roundRobin(eid, list.map((e) => e.id))
      : knockout(eid, seeded, list.filter((e) => !e.seed).map((e) => e.id))
    await check(db.from('matches').delete().eq('event_id', eid))
    await check(db.from('matches').insert(made))
  }

  async function update(m: Match, patch: object) {
    const { data: rows, error } = await db.from('matches').update(patch).eq('id', m.id).eq('version', m.version).select()
    if (error) throw new Error(error.message)
    if (!rows.length) throw new Error('Another organiser changed this match. Check it and try again.')
  }

  async function score(m: Match, f: Record<string, string>) {
    let a = Number(f.a), b = Number(f.b)
    if (f.type === 'walkover') [a, b] = f.side === 'a' ? [21, 0] : [0, 21]
    if (f.type === 'retirement') {
      const kept = f.side === 'a' ? b : a
      const winner = Math.min(30, Math.max(21, kept + 2))
      ;[a, b] = f.side === 'a' ? [winner, kept] : [kept, winner]
    }
    if (!validScore(a, b)) throw new Error('That is not a possible final score')
    const winner = a > b ? m.entry_a : m.entry_b
    const next = data!.matches.find((x) => x.id === m.winner_next_match)
    if (next?.status !== undefined && next.status !== 'waiting' && m.winner_entry && m.winner_entry !== winner)
      throw new Error('The next match has already started. Regenerate the category to change this winner.')
    await update(m, { status: 'finished', result_type: f.type, score_a: a, score_b: b, winner_entry: winner })
  }

  // Winner and runner-up of a fully played category.
  function places(id: string) {
    const ms = matchesOf(id)
    if (!ms.length || ms.some((m) => m.status !== 'finished')) return []
    if (ms[0].stage === 'round_robin')
      return standings(entriesOf(id).map((e) => e.id), ms, cfg.table_win_points, cfg.table_loss_points).slice(0, 2).map((r) => r.id)
    const final = ms[ms.length - 1]
    return [final.winner_entry!, final.winner_entry === final.entry_a ? final.entry_b! : final.entry_a!]
  }

  async function complete() {
    if (!events.length || events.some((e) => !places(e.id).length)) throw new Error('Finish every match first')
    // Freeze the order, including any drawing of lots, so rankings never change on reload.
    for (const e of events) {
      const [first, second] = places(e.id)
      await check(db.from('events').update({ rules: { first, second } }).eq('id', e.id))
    }
    await check(db.from('tournaments').update({ status: 'completed', completed_at: new Date().toISOString() }).eq('id', tid))
  }

  function ranking() {
    const done = new Set(data!.tournaments.filter((t) => t.status === 'completed').map((t) => t.id))
    return data!.players.map((p) => {
      const mine = data!.entry_players.filter((x) => x.player_id === p.id &&
        done.has(data!.events.find((e) => e.id === x.event_id)?.tournament_id))
      let won = 0, lost = 0, titles = 0, second = 0
      for (const x of mine) {
        const rules = data!.events.find((e) => e.id === x.event_id)!.rules
        if (rules.first === x.entry_id) titles++
        if (rules.second === x.entry_id) second++
        for (const m of matchesOf(x.event_id)) {
          if (m.result_type === 'bye' || ![m.entry_a, m.entry_b].includes(x.entry_id)) continue
          if (m.winner_entry === x.entry_id) won++; else lost++
        }
      }
      const played = new Set(mine.map((x) => data!.events.find((e) => e.id === x.event_id)!.tournament_id)).size
      const rate = won + lost ? Math.round((100 * won) / (won + lost)) : 0
      const pts = titles * cfg.title_points + second * cfg.runner_up_points + won * cfg.match_win_points + played * cfg.participation_points
      return { name: p.full_name, pts, titles, won, lost, rate, played }
    }).filter((r) => r.played).sort((a, b) => b.pts - a.pts || b.titles - a.titles || b.rate - a.rate)
  }

  const table = (head: string[], rows: (string | number)[][]) => (
    <div className="overflow-x-auto"><table className="w-full text-left">
      <thead><tr>{head.map((h) => <th key={h} className="p-2">{h}</th>)}</tr></thead>
      <tbody>{rows.map((r, i) => <tr key={i} className="border-t border-white/10">{r.map((c, j) => <td key={j} className="p-2">{c}</td>)}</tr>)}</tbody>
    </table></div>
  )
  const locked = tour?.status === 'completed'
  const ms = event ? matchesOf(event.id) : []

  return shell(<>
    <nav className="flex gap-2">
      <button className={btn} onClick={() => setTab('play')}>Tournaments</button>
      <button className={btn} onClick={() => setTab('rank')}>Rankings</button>
      <button onClick={() => run(refresh)}>Refresh</button>
      <button onClick={() => db.auth.signOut()}>Sign out</button>
    </nav>
    {tab === 'rank' ? <section className={card}>
      {table(['#', 'Player', 'Points', 'Titles', 'Won', 'Lost', 'Win %', 'Played'],
        ranking().map((r, i) => [i + 1, r.name, r.pts, r.titles, r.won, r.lost, r.rate, r.played]))}
    </section> : <>
      <section className={`${card} flex flex-col gap-3`}>
        <select className={input} value={tid} onChange={(e) => { setTid(e.target.value); setEid('') }}>
          <option value="">Choose a tournament</option>
          {data.tournaments.map((t) => <option key={t.id} value={t.id}>{t.name} ({t.held_on}, {t.status})</option>)}
        </select>
        <form className="flex flex-wrap gap-2" onSubmit={submit((f) => check(db.from('tournaments').insert({ name: f.name, held_on: f.held_on })))}>
          <input className={input} name="name" placeholder="New tournament name" required />
          <input className={input} name="held_on" type="date" required />
          <button className={btn}>Create</button>
        </form>
      </section>
      {tour && <section className={`${card} flex flex-col gap-3`}>
        <div className="flex flex-wrap gap-2">
          {events.map((e) => <button key={e.id} className={e.id === eid ? btn : input} onClick={() => setEid(e.id)}>{e.name}</button>)}
          <button className={input} onClick={() => run(locked
            ? () => check(db.from('tournaments').update({ status: 'active', completed_at: null }).eq('id', tid))
            : complete)}>{locked ? 'Reopen tournament' : 'Complete tournament'}</button>
        </div>
        {!locked && <details><summary>Add a category</summary>
          <form className="mt-2 flex flex-col gap-2" onSubmit={submit(addEvent)}>
            <input className={input} name="name" placeholder="Category name, e.g. Men's Doubles" required />
            <select className={input} name="category"><option value="singles">Singles</option><option value="doubles">Doubles</option></select>
            <select className={input} name="format"><option value="single_elimination">Knockout</option><option value="round_robin">Round Robin</option></select>
            <textarea className={input} name="names" rows={8} placeholder={'One entry per line. Doubles: Asha / Ravi\nPut seeded entries first.'} required />
            <input className={input} name="seeds" type="number" min="0" placeholder="How many top lines are seeds?" />
            <button className={btn}>Add category</button>
          </form>
        </details>}
      </section>}
      {event && <section className="flex flex-col gap-3">
        {!locked && <button className={btn} onClick={() => run(draw)}>{ms.length ? 'Regenerate fixtures' : 'Generate fixtures'}</button>}
        {event.format === 'round_robin' && ms.length > 0 && <div className={card}>
          {table(['Entry', 'P', 'W', 'L', 'For', 'Against', 'Diff', 'Pts'],
            standings(entriesOf(eid).map((e) => e.id), ms, cfg.table_win_points, cfg.table_loss_points)
              .map((r) => [label(r.id), r.played, r.won, r.lost, r.for, r.against, r.for - r.against, r.pts]))}
        </div>}
        {ms.filter((m) => m.result_type !== 'bye').map((m) => <div key={`${m.id}-${m.version}`} className={card}>
          <p>Round {m.round_no}: <b>{label(m.entry_a)}</b> vs <b>{label(m.entry_b)}</b>
            {m.status === 'finished' ? ` — ${m.score_a}–${m.score_b}` : m.status === 'on_court' ? ' — On court' : ''}</p>
          {!locked && m.entry_a && m.entry_b && <form className="mt-2 flex flex-wrap gap-2" onSubmit={submit((f) => score(m, f))}>
            {m.status === 'waiting' && <button type="button" className={input} onClick={() => run(() => update(m, { status: 'on_court' }))}>On court</button>}
            <input className={`${input} w-20`} name="a" type="number" min="0" max="30" placeholder="Left" defaultValue={m.score_a ?? ''} />
            <input className={`${input} w-20`} name="b" type="number" min="0" max="30" placeholder="Right" defaultValue={m.score_b ?? ''} />
            <select className={input} name="type"><option value="normal">Played</option><option value="walkover">Walkover</option><option value="retirement">Retirement</option></select>
            <select className={input} name="side"><option value="a">Left wins (walkover/retirement)</option><option value="b">Right wins (walkover/retirement)</option></select>
            <button className={btn}>Save result</button>
          </form>}
        </div>)}
      </section>}
    </>}
  </>)
}
