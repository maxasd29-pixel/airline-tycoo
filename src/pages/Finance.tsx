import { useState } from 'react';
import { useGame } from '../state/GameContext';
import { supabase } from '../lib/supabase';
import { money, pct, titleCase, uuid } from '../lib/format';
import { gameTimeAt } from '../engine/clock';
import { aircraftValueCents } from '../engine/flight';
import { model } from '../lib/models';
import { Card, ErrorText, Stat, useAsync } from '../components/ui';
import type { LedgerEntry } from '../lib/types';

const PERIODS: [string, number | null][] = [['Today', 1], ['7 days', 7], ['30 days', 30], ['Year', 365], ['All time', null]];
const PAGE = 50;

export default function Finance() {
  const g = useGame();
  const [period, setPeriod] = useState<number | null>(30);
  const [page, setPage] = useState(0);
  const [cat, setCat] = useState('');
  const sum = useAsync(async () => {
    const { data, error } = await supabase.rpc('finance_summary', { p_airline: g.airlineId, p_days: period });
    if (error) throw error;
    return data as any;
  }, [period, g.airlineId, g.versions.ledger]);
  const ledger = useAsync(async () => {
    let q = supabase.from('ledger_entries').select('*', { count: 'exact' }).eq('airline_id', g.airlineId!).order('id', { ascending: false }).range(page * PAGE, page * PAGE + PAGE - 1);
    if (cat) q = q.eq('category', cat);
    const { data, count } = await q;
    return { rows: (data as LedgerEntry[]) ?? [], count: count ?? 0 };
  }, [page, cat, g.airlineId, g.versions.ledger]);
  const ranking = useAsync(async () => (await supabase.rpc('world_rankings', { p_world: g.worldId })).data as any[], [g.worldId, g.versions.ledger]);
  const me = ranking.data?.find((r) => r.airline_id === g.airlineId);
  const f = g.finances;
  const s = sum.data;
  const opProfit = s ? s.revenue_cents - s.opex_cents : 0;
  const cats: [string, number][] = s ? Object.entries(s.by_category as Record<string, number>).sort((a, b) => a[1] - b[1]) : [];
  const year = g.anchor ? new Date(gameTimeAt(g.anchor, g.nowMs())).getUTCFullYear() : 2026;
  const fleetValue = g.myAircraft.filter((a) => a.ownership === 'owned').reduce((acc, a) => {
    const m = model(a.model_id);
    return acc + (m ? aircraftValueCents(m, g.settings, a.built_year, year, Number(a.condition_pct)) : 0);
  }, 0);
  const fmtDate = (iso: string) => (g.anchor ? new Date(gameTimeAt(g.anchor, Date.parse(iso))).toISOString().slice(0, 16).replace('T', ' ') : iso);

  return (
    <div className="page">
      <div className="row gap wrap">
        {PERIODS.map(([label, d]) => <button key={label} className={period === d ? 'primary small' : 'small'} onClick={() => setPeriod(d)}>{label}</button>)}
        <span className="fine">Periods are game days ({g.settings.sim_speed}x).</span>
      </div>
      <div className="stats-grid">
        <Stat label="Cash balance" value={money(f?.cash_cents)} />
        <Stat label="Revenue" value={money(s?.revenue_cents)} />
        <Stat label="Operating expenses" value={money(s?.opex_cents)} />
        <Stat label="Operating profit" value={money(opProfit, { sign: true })} tone={opProfit < 0 ? 'bad' : 'good'} />
        <Stat label="Profit margin" value={s?.revenue_cents ? pct(opProfit / s.revenue_cents, 1) : '-'} tip="Operating profit / revenue" />
        <Stat label="Net income" value={money(opProfit + (s?.asset_sales_cents ?? 0), { sign: true })} tip="Operating profit + gains from asset sales. Aircraft purchases are capital expenditure (not expenses), so they are not double counted." />
        <Stat label="Capital expenditure" value={money(s?.capex_cents)} tip="Aircraft purchases. They convert cash into fleet assets." />
        <Stat label="Debt" value={money(f?.debt_cents)} />
        <Stat label="Owned fleet value" value={money(fleetValue, { compact: true })} tip="Simulated market value of owned aircraft (age and condition adjusted)." />
        <Stat label="Company equity" value={money(Number(f?.cash_cents ?? 0) + fleetValue - Number(f?.debt_cents ?? 0), { compact: true })} tip="Cash + owned fleet value - debt" />
        <Stat label="Airline valuation" value={money(me?.valuation_cents, { compact: true })} tip="Cash + owned fleet - debt + 36x trailing 30-day operating profit (if positive)." />
      </div>
      <div className="grid2">
        <Card title="Profit & loss by category">
          <ErrorText error={sum.error} />
          <table className="table compact">
            <tbody>
              {cats.map(([c, v]) => (
                <tr key={c} className="clickable" onClick={() => { setCat(c); setPage(0); }}>
                  <td>{titleCase(c)}</td>
                  <td className={`right ${v < 0 ? 'neg' : 'pos'}`}>{money(v, { sign: true })}</td>
                </tr>
              ))}
            </tbody>
          </table>
          <p className="fine">Ledger kinds: revenue, opex (operating expenses), capex (aircraft purchases), financing (loan draw/repay principal), asset_sale, equity (founding capital).</p>
        </Card>
        <Loans />
      </div>
      <Card title={`Ledger${cat ? ` - ${titleCase(cat)}` : ''}`} actions={<>
        {cat && <button className="small" onClick={() => setCat('')}>All categories</button>}
        <button className="small" disabled={page === 0} onClick={() => setPage(page - 1)}>Newer</button>
        <span className="small">{page + 1} / {Math.max(1, Math.ceil((ledger.data?.count ?? 0) / PAGE))}</span>
        <button className="small" disabled={(page + 1) * PAGE >= (ledger.data?.count ?? 0)} onClick={() => setPage(page + 1)}>Older</button>
      </>}>
        <div className="table-wrap">
          <table className="table compact">
            <thead><tr><th>#</th><th>Game time</th><th>Category</th><th>Kind</th><th>Memo</th><th className="right">Amount</th><th className="right">Balance</th></tr></thead>
            <tbody>{ledger.data?.rows.map((l) => (
              <tr key={l.id}><td className="fine">{l.id}</td><td className="small">{fmtDate(l.occurred_at)}</td><td>{titleCase(l.category)}</td><td className="fine">{l.kind}</td><td className="fine">{l.memo ?? ''}</td>
                <td className={`right ${l.amount_cents < 0 ? 'neg' : 'pos'}`}>{money(l.amount_cents, { sign: true })}</td><td className="right">{money(l.balance_after_cents)}</td></tr>
            ))}</tbody>
          </table>
        </div>
        <p className="fine">Every cash movement is one ledger row with a unique idempotency key, so a flight can never be paid twice. Cash always equals the sum of the ledger.</p>
      </Card>
    </div>
  );
}

function Loans() {
  const g = useGame();
  const offer = useAsync(async () => (await supabase.rpc('loan_offer', { p_airline: g.airlineId })).data as any, [g.airlineId, g.versions.ledger]);
  const loans = useAsync(async () => ((await supabase.from('loans').select('*').eq('airline_id', g.airlineId!).order('created_at', { ascending: false })).data as any[]) ?? [], [g.airlineId, g.versions.ledger]);
  const leases = useAsync(async () => ((await supabase.from('leases').select('*').eq('airline_id', g.airlineId!).eq('status', 'active')).data as any[]) ?? [], [g.airlineId, g.versions.ledger]);
  const [amount, setAmount] = useState(250000);
  const [term, setTerm] = useState(12);
  const [err, setErr] = useState<string | null>(null);
  const take = async () => {
    setErr(null);
    try { await g.call('take_loan', { p_airline: g.airlineId, p_amount_cents: Math.round(amount * 100), p_term_months: term, p_request: uuid() }); } catch (e: any) { setErr(e.message); }
  };
  const repay = async (id: string, cents: number) => {
    setErr(null);
    try { await g.call('repay_loan', { p_airline: g.airlineId, p_loan: id, p_amount_cents: cents, p_request: uuid() }); } catch (e: any) { setErr(e.message); }
  };
  const o = offer.data;
  const r = o ? Number(o.annual_rate) / 12 : 0;
  const payment = o && r > 0 ? (amount * 100 * r) / (1 - (1 + r) ** -term) : 0;
  return (
    <Card title="Loans & leases">
      {o && (
        <>
          <p className="small">Borrowing capacity <strong>{money(o.capacity_cents)}</strong> at <strong>{pct(o.annual_rate, 1)}</strong> per year. <span className="fine">{o.note}</span></p>
          <div className="row gap wrap">
            <label>Amount $<input type="number" min={10000} step={10000} value={amount} onChange={(e) => setAmount(Number(e.target.value))} /></label>
            <label>Term<select value={term} onChange={(e) => setTerm(Number(e.target.value))}>{o.terms_months.map((t: number) => <option key={t} value={t}>{t} game months</option>)}</select></label>
            <button className="primary" disabled={amount * 100 > o.capacity_cents} onClick={take}>Borrow</button>
          </div>
          <p className="fine">Payment about {money(payment)} every game month (principal + interest), collected automatically.</p>
        </>
      )}
      <table className="table compact">
        <tbody>
          {loans.data?.filter((l) => l.status === 'active').map((l) => (
            <tr key={l.id}>
              <td>Loan {money(l.principal_cents, { compact: true })} @ {pct(l.annual_rate, 1)}</td>
              <td>{l.payments_made}/{l.term_payments} paid</td>
              <td className="right">{money(l.remaining_cents)} left</td>
              <td><button className="small" onClick={() => repay(l.id, l.remaining_cents)}>Repay all</button></td>
            </tr>
          ))}
          {leases.data?.map((l) => (
            <tr key={l.id}><td>Lease</td><td>{l.payments_made} payments made</td><td className="right">{money(l.monthly_cents)}/month</td><td /></tr>
          ))}
        </tbody>
      </table>
      <p className="fine">Distressed airlines can sell aircraft, suspend routes and repay later; nobody is ever removed from the world. A formal bankruptcy/restructuring mechanic is Phase 3 (not built yet).</p>
      <ErrorText error={err} />
    </Card>
  );
}
