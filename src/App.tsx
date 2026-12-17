import { useEffect, useState, type FormEvent, type ReactNode } from 'react'
import { supabase } from './lib/supabase'
import { knockout, roundRobin, standings, validScore, type Match } from './lib/engine'

const tables = ['players', 'tournaments', 'events', 'entries', 'entry_players', 'matches', 'settings'] as const
type Data = Record<(typeof tables)[number], any[]>
const db = supabase!
const input = 'field'
const btn = 'btn'
const card = 'card'

function Shuttle() {
  return <div className="stage" aria-hidden="true"><div className="shuttle">
    {Array.from({ length: 14 }, (_, i) => <i key={i} style={{ transform: `rotateY(${(i * 360) / 14}deg) translateZ(34px) rotateX(-22deg)` }} />)}
    <b />
  </div></div>
}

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
    const move = (e: PointerEvent) => {
      const root = document.documentElement.style
      root.setProperty('--x', String(e.clientX / innerWidth - 0.5))
      root.setProperty('--y', String(e.clientY / innerHeight - 0.5))
    }
    addEventListener('pointermove', move)
    return () => removeEventListener('pointermove', move)
  }, [])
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
    <main className="min-h-screen p-4 text-white">
      <div className="mx-auto flex max-w-4xl flex-col gap-4">
        <Shuttle />
        <h1 className="title">6th Cross Smashers</h1>
        {msg && <p role="alert" className="text-orange-300">{msg}</p>}
        {body}
      </div>
    </main>
  )
  if (!supabase) return shell(<p>Add your Supabase details to .env, then restart.</p>)
  if (!user) return shell(
    <form className="card mx-auto flex w-full max-w-sm flex-col gap-3" onSubmit={async (e) => {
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
  const event = events.find((e) => e.id === eid) ?? events[0]
  const playersOf = (entry: string) => data.entry_players.filter((p) => p.entry_id === entry)
    .sort((a, b) => a.slot - b.slot).map((p) => data.players.find((x) => x.id === p.player_id))
  const label = (entry: string | null) => (entry ? playersOf(entry).map((p) => p?.full_name).join(' / ') : 'To be decided')
  const matchesOf = (id: string): Match[] => data.matches.filter((m) => m.event_id === id)
    .sort((a, b) => a.round_no - b.round_no || a.position - b.position)
  const entriesOf = (id: string) => data.entries.filter((e) => e.event_id === id)

  async function create(f: Record<string, string>) {
    const teams = f.teams.split('\n').map((l) => l.split('/').map((n) => n.trim()).filter(Boolean)).filter((l) => l.length)
    const names = teams.flat().map((n) => n.toLowerCase())
    if (teams.length < 2 || teams.some((t) => t.length !== 2)) throw new Error('Enter at least 2 teams, each like Asha / Ravi')
    if (new Set(names).size !== names.length) throw new Error('A player is listed twice')
    const tournament = crypto.randomUUID(), id = crypto.randomUUID()
    await check(db.from('tournaments').insert({ id: tournament, name: f.name, held_on: f.held_on }))
    try {
      await check(db.from('events').insert({ id, tournament_id: tournament, name: 'Doubles', category: 'doubles', format: f.format }))
      const known = new Map(data!.players.map((p) => [p.full_name.toLowerCase(), p.id]))
      const entries: string[] = []
      for (const team of teams) {
        const entry = crypto.randomUUID()
        entries.push(entry)
        await check(db.from('entries').insert({ id: entry, event_id: id }))
        for (const [s, name] of team.entries()) {
          let player = known.get(name.toLowerCase())
          if (!player) {
            player = crypto.randomUUID()
            await check(db.from('players').insert({ id: player, full_name: name }))
          }
          await check(db.from('entry_players').insert({ entry_id: entry, event_id: id, player_id: player, slot: s + 1 }))
        }
      }
      await check(db.from('matches').insert(f.format === 'round_robin' ? roundRobin(id, entries) : knockout(id, [], entries)))
    } catch (e) {
      await db.from('tournaments').delete().eq('id', tournament)
      throw e
    }
    setTid(tournament)
  }

  async function draw() {
    const eid = event!.id
    const list = entriesOf(eid)
    if (!confirm('Shuffle again? All results will be erased.')) return
    const ids = list.map((e) => e.id)
    const made = event!.format === 'round_robin' ? roundRobin(eid, ids) : knockout(eid, [], ids)
    await check(db.from('matches').delete().eq('event_id', eid))
    await check(db.from('matches').insert(made))
  }

  async function update(m: Match, patch: object) {
    const { data: rows, error } = await db.from('matches').update(patch).eq('id', m.id).eq('version', m.version).select()
    if (error) throw new Error(error.message)
    if (!rows.length) throw new Error('Another organiser changed this match. Check it and try again.')
  }

  async function score(m: Match, f: Record<string, string>) {
    const a = Number(f.a), b = Number(f.b)
    if (!validScore(a, b)) throw new Error('Not a possible score. Play to 21, win by 2, maximum 30.')
    const winner = a > b ? m.entry_a : m.entry_b
    const next = data!.matches.find((x) => x.id === m.winner_next_match)
    if (next?.status === 'finished' && m.winner_entry !== winner) throw new Error('The next match is already played.')
    // A changed league result can change who plays the final.
    const final = m.stage === 'round_robin' ? matchesOf(m.event_id).find((x) => x.stage !== 'round_robin') : undefined
    if (final?.status === 'finished') throw new Error('The final is already played. Shuffle fixtures to start again.')
    if (final) await check(db.from('matches').delete().eq('id', final.id))
    await update(m, { status: 'finished', result_type: 'normal', score_a: a, score_b: b, winner_entry: winner })
  }

  // Winner and runner-up of a fully played category.
  function places(id: string) {
    const ms = matchesOf(id)
    if (!ms.length || ms.some((m) => m.status !== 'finished')) return []
    const league = ms.filter((m) => m.stage === 'round_robin')
    if (league.length && league.length === ms.length) {
      // Two teams have already played each other, so no separate final.
      if (entriesOf(id).length > 2) return []
      return standings(entriesOf(id).map((e) => e.id), ms, cfg.table_win_points, cfg.table_loss_points).map((r) => r.id)
    }
    const final = ms[ms.length - 1]
    return [final.winner_entry!, final.winner_entry === final.entry_a ? final.entry_b! : final.entry_a!]
  }

  async function createFinal() {
    const league = matchesOf(event!.id)
    const [first, second] = standings(entriesOf(event!.id).map((e) => e.id), league, cfg.table_win_points, cfg.table_loss_points)
    await check(db.from('matches').insert({ event_id: event!.id, stage: 'final', position: 0,
      round_no: Math.max(...league.map((m) => m.round_no)) + 1, entry_a: first.id, entry_b: second.id }))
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
          <option value="">Open a tournament</option>
          {data.tournaments.map((t) => <option key={t.id} value={t.id}>{t.name} ({t.held_on})</option>)}
        </select>
        <details><summary>New tournament</summary>
          <form className="mt-2 flex flex-col gap-2" onSubmit={submit(create)}>
            <input className={input} name="name" placeholder="Tournament name" required />
            <input className={input} name="held_on" type="date" required />
            <select className={input} name="format"><option value="single_elimination">Knockout</option><option value="round_robin">Round Robin</option></select>
            <textarea className={input} name="teams" rows={6} placeholder={'One team per line\nAsha / Ravi\nKiran / Manu'} required />
            <button className={btn}>Create fixtures</button>
          </form>
        </details>
      </section>
      {tour && <button className={btn} onClick={() => run(locked
        ? () => check(db.from('tournaments').update({ status: 'active', completed_at: null }).eq('id', tid))
        : complete)}>{locked ? 'Reopen tournament' : 'Finish tournament and update rankings'}</button>}
      {event && <section className="flex flex-col gap-3">
        {!locked && <button className={btn} onClick={() => run(draw)}>Shuffle fixtures</button>}
        {event.format === 'round_robin' && ms.length > 0 && <div className={card}>
          {table(['Entry', 'P', 'W', 'L', 'For', 'Against', 'Diff', 'Pts'],
            standings(entriesOf(event.id).map((e) => e.id), ms.filter((m) => m.stage === 'round_robin'), cfg.table_win_points, cfg.table_loss_points)
              .map((r) => [label(r.id), r.played, r.won, r.lost, r.for, r.against, r.for - r.against, r.pts]))}
        </div>}
        {ms.filter((m) => m.result_type !== 'bye').map((m) => <div key={`${m.id}-${m.version}`} className={card}>
          <p>{event.format === 'round_robin' && m.stage !== 'round_robin' ? '🏆 Final' : `Round ${m.round_no}`}: <b>{label(m.entry_a)}</b> vs <b>{label(m.entry_b)}</b>
            {m.status === 'finished' ? ` — ${m.score_a}–${m.score_b}` : ''}</p>
          {!locked && m.entry_a && m.entry_b && <form className="mt-2 flex gap-2" onSubmit={submit((f) => score(m, f))}>
            <input className="field w-20" name="a" type="number" min="0" max="30" defaultValue={m.score_a ?? ''} aria-label="First team score" required />
            <input className="field w-20" name="b" type="number" min="0" max="30" defaultValue={m.score_b ?? ''} aria-label="Second team score" required />
            <button className={btn}>Save</button>
          </form>}
        </div>)}
        {!locked && event.format === 'round_robin' && entriesOf(event.id).length > 2 && ms.length > 0 &&
          ms.every((m) => m.stage === 'round_robin' && m.status === 'finished') &&
          <button className={btn} onClick={() => run(createFinal)}>Create final: top 2 teams</button>}
      </section>}
    </>}
  </>)
}
