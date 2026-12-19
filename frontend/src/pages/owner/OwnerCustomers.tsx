import { downloadXlsx } from '../../lib/xlsx';
import { useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { apiError, del, get, post, put } from '../../lib/api';
import { Badge, Button, ConfirmButton, Empty, Input, Loading, Modal, PageHeader, QueryBoundary, Select, Stat, Table, Textarea } from '../../components/ui';
import { fmtDateTime, money, titleCase } from '../../lib/utils';
import { isIndianMobile, MOBILE_MESSAGE } from '../../lib/phone';

type Customer = { manual_id?: string; source?: string; key: string; name: string; mobile: string | null; email: string | null; city: string | null; bookings: number; cancelled: number; spent: number; last_booking: string | null };
type Data = { customers: Customer[]; summary: { customers: number; repeat: number; bookings: number; cancellations: number } };

const csvCell = (v: unknown) => `"${String(v ?? '').replace(/"/g, '""')}"`;
export function downloadCsv(name: string, header: string[], rows: unknown[][]) {
  const body = [header, ...rows].map((r) => r.map(csvCell).join(',')).join('\r\n');
  const url = URL.createObjectURL(new Blob(['﻿' + body], { type: 'text/csv;charset=utf-8' }));
  const a = document.createElement('a'); a.href = url; a.download = name; document.body.appendChild(a); a.click(); a.remove(); setTimeout(() => URL.revokeObjectURL(url), 1000);
}

/** Everyone who booked with this owner, one row each, as on JusGo's Customers page. */
/** one line of a customer's account: a booking charged (debit), a payment, discount or cancellation (credit), a refund (debit) */
interface LedgerEntry { at: string; bookingId: string; reference: string; kind: 'booked' | 'received' | 'discount' | 'cancelled' | 'refund'; label: string; detail: string; debit: number; credit: number }
const r2 = (n: number) => Math.round(n * 100) / 100;
/** a running balance in plain words: what the customer still owes, or what they paid extra */
const balanceText = (n: number) => (r2(n) < 0 ? `${money(-r2(n))} due` : r2(n) > 0 ? `${money(r2(n))} extra` : money(0));
const tone = (n: number) => (r2(n) < 0 ? 'text-danger' : r2(n) > 0 ? 'text-ok' : 'text-muted');
const dayOf = (iso: string) => new Date(iso).toLocaleDateString('en-CA', { timeZone: 'Asia/Kolkata' });
const shortDate = (iso: string) => new Date(iso).toLocaleDateString('en-IN', { timeZone: 'Asia/Kolkata', day: 'numeric', month: 'short', year: 'numeric' });
const shortTime = (iso: string) => new Date(iso).toLocaleTimeString('en-IN', { timeZone: 'Asia/Kolkata', hour: 'numeric', minute: '2-digit' });
const fmtDay = (d: string) => shortDate(`${d}T12:00:00+05:30`);
const ICON: Record<LedgerEntry['kind'], string> = { booked: '🏟️', received: '💰', discount: '🏷️', cancelled: '✖️', refund: '↩️' };

/** A customer's account with the venue: what they were charged, what they paid, and what is still due, line by line. */
export function CustomerLedger({ customer, ledger }: { customer: { mobile?: string | null; city?: string | null; email?: string | null }; ledger: LedgerEntry[] }) {
  const [filter, setFilter] = useState(false);
  const [from, setFrom] = useState(''); const [to, setTo] = useState('');
  const before = r2(ledger.filter((e) => from && dayOf(e.at) < from).reduce((n, e) => n + e.credit - e.debit, 0));
  const shown = ledger.filter((e) => (!from || dayOf(e.at) >= from) && (!to || dayOf(e.at) <= to));
  let run = before;
  const rows = shown.map((e) => { run = r2(run + e.credit - e.debit); return { ...e, balance: run }; });
  const charged = r2(shown.reduce((n, e) => n + e.debit, 0)), paid = r2(shown.reduce((n, e) => n + e.credit, 0));
  const closing = r2(before + paid - charged);
  const clear = () => { setFrom(''); setTo(''); setFilter(false); };
  return (
    <div className="space-y-4 text-sm">
      <p className="text-muted">{[customer.mobile, customer.city, customer.email].filter(Boolean).join(' · ') || 'No contact details'}{(customer as any).note ? ` · ${(customer as any).note}` : ''}</p>

      <div className="grid grid-cols-3 gap-2 sm:gap-3">
        <div className="rounded-xl border border-line p-3"><p className="text-xs text-muted">Total charged</p><p className="text-lg font-bold">{money(charged)}</p></div>
        <div className="rounded-xl border border-line p-3"><p className="text-xs text-muted">Total paid</p><p className="text-lg font-bold">{money(paid)}</p></div>
        <div aria-label="Balance" className={`rounded-xl border p-3 ${closing < 0 ? 'border-danger/40 bg-danger/10' : closing > 0 ? 'border-ok/40 bg-ok/10' : 'border-line'}`}>
          <p className="text-xs text-muted">{closing < 0 ? 'Still to pay' : closing > 0 ? 'Paid extra' : 'Balance'}</p>
          <p className={`text-lg font-bold ${tone(closing)}`}>{closing === 0 ? 'All paid ✓' : money(Math.abs(closing))}</p></div>
      </div>
      <p className="-mt-2 text-xs text-muted">{closing < 0 ? `${money(-closing)} still to be paid by the customer.` : closing > 0 ? `${money(closing)} paid extra: it is with you.` : 'Nothing is due from this customer.'}</p>

      <div className="flex flex-wrap items-end gap-2">
        {!filter ? <Button variant="ghost" className="!py-1.5" onClick={() => setFilter(true)}>📅 Filter by date</Button> : (<>
          <div className="w-40"><Input label="From" type="date" value={from} max={to || undefined} onChange={(e) => setFrom(e.target.value)} /></div>
          <div className="w-40"><Input label="To" type="date" value={to} min={from || undefined} onChange={(e) => setTo(e.target.value)} /></div>
          <Button variant="ghost" className="!py-2" onClick={clear}>Clear</Button></>)}
      </div>

      <div className="overflow-x-auto rounded-xl border border-line">
        <table className="w-full min-w-[560px] text-sm" aria-label="Customer history">
          <thead className="bg-surface2/60 text-left text-xs text-muted"><tr>
            <th className="px-3 py-2 font-semibold">Date</th><th className="px-3 py-2 font-semibold">Details</th>
            <th className="px-3 py-2 text-right font-semibold">Charged</th><th className="px-3 py-2 text-right font-semibold">Paid</th><th className="px-3 py-2 text-right font-semibold">Balance</th></tr></thead>
          <tbody className="divide-y divide-line">
            {from && <tr className="bg-surface2/30"><td className="px-3 py-2 text-muted" colSpan={4}>Balance before {fmtDay(from)}</td><td className={`px-3 py-2 text-right font-semibold ${tone(before)}`}>{balanceText(before)}</td></tr>}
            {rows.length === 0 ? <tr><td colSpan={5} className="px-3 py-6 text-center text-muted">{ledger.length ? 'Nothing on these dates.' : 'No bookings or payments yet.'}</td></tr> : rows.map((e, i) => (
              <tr key={`${e.bookingId}-${e.kind}-${i}`}>
                <td className="whitespace-nowrap px-3 py-2.5">{shortDate(e.at)}<span className="block text-xs text-muted">{shortTime(e.at)}</span></td>
                <td className="px-3 py-2.5"><span aria-hidden className="mr-1">{ICON[e.kind]}</span><b>{e.label}</b><span className="block text-xs text-muted">{e.detail}</span></td>
                <td className="px-3 py-2.5 text-right">{e.debit ? money(e.debit) : <span className="text-muted">–</span>}</td>
                <td className="px-3 py-2.5 text-right text-ok">{e.credit ? money(e.credit) : <span className="text-muted">–</span>}</td>
                <td className={`whitespace-nowrap px-3 py-2.5 text-right font-semibold ${tone(e.balance)}`}>{balanceText(e.balance)}</td></tr>))}
          </tbody>
          {rows.length > 0 && <tfoot className="border-t-2 border-line font-bold"><tr>
            <td className="px-3 py-2.5" colSpan={2}>Total</td><td className="px-3 py-2.5 text-right">{money(charged)}</td><td className="px-3 py-2.5 text-right text-ok">{money(paid)}</td>
            <td className={`whitespace-nowrap px-3 py-2.5 text-right ${tone(closing)}`}>{balanceText(closing)}</td></tr></tfoot>}
        </table>
      </div>
      <p className="text-xs text-muted"><b>Charged</b>: bookings, and refunds you gave back. <b>Paid</b>: payments, discounts, and cancelled bookings. <b>Balance</b>: what the customer still owes (due) or paid extra.</p>
    </div>
  );
}

export function OwnerCustomersPage() {
  const qc = useQueryClient();
  const [form, setForm] = useState<{ id?: string; name: string; mobile: string; city: string; note: string } | null>(null); const [formErr, setFormErr] = useState('');
  const [search, setSearch] = useState('');
  const [sel, setSel] = useState<Customer | null>(null);
  const q = useQuery({ queryKey: ['owner-customers', search], queryFn: () => get<Data>('/owner/customers', search ? { search } : {}), placeholderData: (prev) => prev });
  const history = useQuery({ queryKey: ['owner-customer-history', sel?.key], enabled: !!sel, queryFn: () => get<{ bookings: any[]; ledger: LedgerEntry[] }>('/owner/customers/history', { key: sel!.key }) });
  const refresh = () => qc.invalidateQueries({ queryKey: ['owner-customers'] });
  const saveCustomer = useMutation({
    mutationFn: () => { const body = { name: form!.name.trim(), mobile: form!.mobile.replace(/[\s-]/g, ''), city: form!.city.trim(), note: form!.note.trim() }; return form!.id ? put(`/owner/customers/${form!.id}`, body) : post('/owner/customers', body); },
    onSuccess: () => { setForm(null); refresh(); }, onError: (e) => setFormErr(apiError(e)),
  });
  const removeCustomer = useMutation({ mutationFn: (id: string) => del(`/owner/customers/${id}`), onSuccess: refresh });
  const goSave = () => { setFormErr(''); if (form!.name.trim().length < 2) return setFormErr('Enter the name'); if (!isIndianMobile(form!.mobile.replace(/[\s-]/g, ''))) return setFormErr(MOBILE_MESSAGE); if (form!.city.trim().length < 2) return setFormErr('Enter the city'); saveCustomer.mutate(); };
  const csv = () => q.data && downloadXlsx('customers.xlsx', ['Customer', 'Mobile', 'Email', 'City', 'Bookings', 'Cancelled', 'Total spent', 'Last booking'],
    q.data.customers.map((c) => [c.name, c.mobile, c.email, c.city, c.bookings, c.cancelled, c.spent, c.last_booking ? fmtDateTime(c.last_booking) : '']));
  return (
    <div>
      <PageHeader title="Customers" subtitle="Everyone who booked with you: booking customers, opponents and event customers, one row each."
        actions={<><Button variant="ghost" onClick={csv} disabled={!q.data?.customers.length}>⬇ Download Excel</Button></>} />
      <div className="mb-5 max-w-md"><Input label="Search" placeholder="Name, mobile or booking ID" value={search} onChange={(e) => setSearch(e.target.value)} /></div>
      <QueryBoundary q={q}>{(d) => (
        <div className="space-y-5">
          <div className="grid grid-cols-2 gap-3 sm:gap-4 sm:grid-cols-4">
            <Stat label="Customers" value={d.summary.customers} /><Stat label="Repeat customers" value={d.summary.repeat} accent />
            <Stat label="Total bookings" value={d.summary.bookings} /><Stat label="Cancellations" value={d.summary.cancellations} />
          </div>
          {d.customers.length === 0
            ? <Empty icon="👥" title={search ? 'No customers match' : 'No customers yet'} hint={search ? 'Try a different search.' : 'People who book with you appear here, with their bookings and payments.'} />
            : <Table rows={d.customers.map((c) => ({ ...c, id: c.key }))} onRow={(c: any) => setSel(c)} columns={[
              { key: 'name', header: 'Customer', render: (c: any) => <div><b>{c.name}</b>{c.bookings > 1 && <Badge status="approved">Repeat</Badge>}<div className="text-xs text-muted">{c.email ?? ''}</div></div> },
              { key: 'mobile', header: 'Mobile', render: (c: any) => c.mobile ?? '—' }, { key: 'city', header: 'City', render: (c: any) => c.city ?? '—' },
              { key: 'bookings', header: 'Bookings' }, { key: 'cancelled', header: 'Cancelled' },
              { key: 'spent', header: 'Total spent', render: (c: any) => money(c.spent) },
              { key: 'last_booking', header: 'Last booking', render: (c: any) => (c.last_booking ? fmtDateTime(c.last_booking) : '—') },
              { key: 'actions', header: '', render: (c: any) => c.manual_id ? (
                <span className="flex gap-2" onClick={(e) => e.stopPropagation()}>
                  <Button variant="ghost" className="!py-1" onClick={() => { setForm({ id: c.manual_id, name: c.name, mobile: c.mobile ?? '', city: c.city ?? '', note: c.note ?? '' }); setFormErr(''); }}>Edit</Button>
                  <ConfirmButton variant="danger" className="!py-1" message={`Delete ${c.name} from your customers? Their bookings are kept.`} onConfirm={() => removeCustomer.mutate(c.manual_id)}>Delete</ConfirmButton></span>) : null }]} />}
        </div>)}
      </QueryBoundary>
      <Modal open={!!form} onClose={() => setForm(null)} title={form?.id ? 'Edit customer' : 'Add customer'}>
        {form && <div className="space-y-3">
          <Input mandatory label="Customer name" autoComplete="off" value={form.name} onChange={(e) => setForm({ ...form, name: e.target.value })} />
          <Input mandatory label="Mobile" type="tel" inputMode="tel" autoComplete="off" value={form.mobile} readOnly={!!form.id} onChange={(e) => setForm({ ...form, mobile: e.target.value })} placeholder="9876543210" hint={form.id ? 'The mobile links this customer to their bookings, so it stays the same.' : undefined} />
          <Input mandatory label="City" autoComplete="off" value={form.city} onChange={(e) => setForm({ ...form, city: e.target.value })} />
          <Textarea label="Note (optional)" rows={2} maxLength={200} value={form.note} onChange={(e) => setForm({ ...form, note: e.target.value })} placeholder="For example: plays every Sunday morning" />
          <p className="-mt-2 text-xs text-muted">Up to 200 characters.</p>
          {formErr && <p role="alert" className="text-sm text-danger">{formErr}</p>}
          <div className="flex justify-end gap-2"><Button variant="ghost" onClick={() => setForm(null)}>Cancel</Button><Button loading={saveCustomer.isPending} onClick={goSave}>Save</Button></div></div>}
      </Modal>
      <Modal wide open={!!sel} onClose={() => setSel(null)} title={sel ? `History · ${sel.name}` : ''}>
        {sel && (history.isLoading ? <Loading /> : history.isError ? <p role="alert" className="text-sm text-danger">{apiError(history.error)}</p>
          : <CustomerLedger customer={sel} ledger={history.data?.ledger ?? []} />)}
      </Modal>
    </div>
  );
}

/* ------------------------------------------------------------- Pending payments (venue events paid in parts) */

export function OwnerPendingPaymentsPage() {
  const qc = useQueryClient();
  const [search, setSearch] = useState('');
  const [rec, setRec] = useState<any | null>(null);
  const [amount, setAmount] = useState(''); const [discount, setDiscount] = useState(''); const [mode, setMode] = useState(''); const [error, setError] = useState('');
  const q = useQuery({ queryKey: ['owner-pending-payments'], queryFn: () => get<{ customers: any[]; totalPending: number }>('/owner/pending-payments') });
  const save = useMutation({
    mutationFn: () => post(`/owner/bookings/${rec.id}/payments`, { amount: Number(amount || 0), discount: Number(discount || 0), ...(Number(amount) > 0 ? { mode } : {}) }),
    onSuccess: () => { setRec(null); setAmount(''); setDiscount(''); qc.invalidateQueries({ queryKey: ['owner-pending-payments'] }); }, onError: (e) => setError(apiError(e)),
  });
  const csv = () => q.data && downloadXlsx('pending-payments.xlsx', ['Customer', 'Mobile', 'Booking', 'Date', 'Total', 'Paid', 'Pending'],
    q.data.customers.flatMap((c) => c.bills.map((b: any) => [c.name, c.mobile, b.reference, fmtDateTime(b.starts_at), b.total, b.paid, b.pending])));
  const go = () => { setError(''); const n = Number(amount || 0); const d = Number(discount || 0); if (!(n > 0 || d > 0)) return setError('Enter the amount received or a discount'); if (n > 0 && !mode) return setError('Please select the mode of payment.'); if (n + d > rec.pending + 0.001) return setError(`Only ${money(rec.pending)} is pending`); save.mutate(); };
  return (
    <div>
      <PageHeader title="Pending payments" subtitle="Venue events that are not fully paid. Record the money as it comes in, bills oldest first."
        actions={<Button variant="ghost" onClick={csv} disabled={!q.data?.customers.length}>⬇ Download Excel</Button>} />
      <div className="mb-5 max-w-md"><Input label="Search" placeholder="Name or mobile" value={search} onChange={(e) => setSearch(e.target.value)} /></div>
      <QueryBoundary q={q}>{(d) => {
        const list = d.customers.filter((c) => !search || `${c.name} ${c.mobile ?? ''}`.toLowerCase().includes(search.toLowerCase()));
        return (
          <div className="space-y-4">
            <Stat label="Total pending" value={money(d.totalPending)} accent />
            {list.length === 0 ? <Empty icon="✅" title={search ? 'No pending payments match' : 'Nothing pending'} hint={search ? 'Try a different search.' : 'Every recorded payment is complete.'} />
              : list.map((c) => (
                <div key={c.key} className="card p-4"><div className="flex flex-wrap items-center justify-between gap-2"><div><b className="text-lg">{c.name}</b><div className="text-xs text-muted">{c.mobile ?? '—'}</div></div>
                  <div className="text-right text-sm"><div>Total {money(c.total)} · Paid {money(c.paid)}</div><b className="text-warn">Pending {money(c.pending)}</b></div></div>
                  <ul className="mt-3 divide-y divide-line text-sm">{c.bills.map((b: any) => (
                    <li key={b.id} className="flex flex-wrap items-center justify-between gap-2 py-2"><div><b>{b.venue} · {b.area}</b><div className="text-xs text-muted">{fmtDateTime(b.starts_at)} · {b.reference}</div></div>
                      <div className="flex items-center gap-3"><span>{money(b.paid)} of {money(b.total)}</span><Button variant="ghost" onClick={() => { setRec(b); setAmount(String(b.pending)); setError(''); }}>Record payment</Button></div></li>))}</ul></div>))}
          </div>);
      }}</QueryBoundary>
      <Modal open={!!rec} onClose={() => setRec(null)} title={rec ? `Record payment · ${rec.reference}` : 'Record payment'}>
        {rec && <div className="space-y-3"><p className="text-sm text-muted">{rec.venue} · {rec.area}. Pending {money(rec.pending)}.</p>
          <Input label="Amount received (₹) (optional)" type="number" min={0} inputMode="decimal" placeholder="Amount paid now" value={amount} onChange={(e) => setAmount(e.target.value)} />
          {Number(amount) > 0 && <Select mandatory label="Mode of payment" value={mode} onChange={(e) => setMode(e.target.value)}><option value="" disabled>Select mode</option><option value="online">Online</option><option value="offline">Offline</option></Select>}
          <Input label="Discount (₹) (optional)" type="number" min={0} inputMode="decimal" placeholder="Discount given, if any" hint="Lowers the pending amount. It is not counted as money received." value={discount} onChange={(e) => setDiscount(e.target.value)} />
          {error && <p role="alert" className="text-sm text-danger">{error}</p>}
          <div className="flex justify-end gap-2"><Button variant="ghost" onClick={() => setRec(null)} disabled={save.isPending}>Cancel</Button><Button loading={save.isPending} onClick={go}>Save</Button></div></div>}
      </Modal>
    </div>
  );
}
