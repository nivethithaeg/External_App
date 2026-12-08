import type { Ctx } from '../types.js';
import type { JusgoChange } from './jusgo.js';
import { applyJusgoChange, jusgoInboundStatus, type ApplyResult } from './jusgoBookings.js';

/*
 * One change from JusGo, saved and answered for: the venue owner sees in JusGo whether PlaynX saved it (POST /v1/changes/applied, R28). A
 * change that could not be saved is kept (jusgo_failed_changes) and tried again, and answered "applied" once it works.
 */
const MESSAGE: Partial<Record<ApplyResult, string>> = {
  unmapped: 'This venue or playing area is not connected to one on PlaynX yet.',
  conflict: 'This slot is already booked on PlaynX, so it was left for the venue to sort out.',
};
async function answer(ctx: Ctx, eventId: string, status: 'applied' | 'failed', message: string | null = null) {
  await ctx.db.query(`INSERT INTO jusgo_applied_queue (event_id, status, message) VALUES ($1,$2,$3)
     ON CONFLICT (event_id) DO UPDATE SET status=EXCLUDED.status, message=EXCLUDED.message, attempts=0, next_try_at=now()`, [eventId, status, message]);
}

export async function takeJusgoChange(ctx: Ctx, c: JusgoChange): Promise<ApplyResult | 'failed'> {
  try {
    const out = await applyJusgoChange(ctx, c);
    if (out !== 'duplicate') jusgoInboundStatus.lastChange = { at: new Date().toISOString(), type: String(c?.type ?? ''), result: out };
    if (out !== 'duplicate' && c?.eventId) await answer(ctx, c.eventId, MESSAGE[out] ? 'failed' : 'applied', MESSAGE[out] ?? null);
    return out;
  } catch (e: any) {
    console.error('[jusgo] change failed, will be tried again', c?.eventId, e);
    jusgoInboundStatus.lastChange = { at: new Date().toISOString(), type: String(c?.type ?? ''), result: 'failed' };
    if (!c?.eventId) return 'failed';
    await ctx.db.query(`INSERT INTO jusgo_failed_changes (event_id, change, last_error, next_try_at) VALUES ($1,$2,$3, now() + interval '30 seconds')
       ON CONFLICT (event_id) DO UPDATE SET last_error=EXCLUDED.last_error`, [c.eventId, JSON.stringify(c), String(e?.message ?? e).slice(0, 300)]);
    await answer(ctx, c.eventId, 'failed', 'PlaynX could not save this change yet. It will try again by itself.');
    return 'failed';
  }
}

/** Changes that failed before, tried again: after 30 s, then 1, 2, 4 ... minutes, at most an hour apart, for 2 days. */
let retrying = false;
export async function retryJusgoChanges(ctx: Ctx): Promise<number> {
  if (retrying) return 0;
  retrying = true;
  try {
    const rows = (await ctx.db.query(`SELECT event_id, change, attempts FROM jusgo_failed_changes WHERE next_try_at <= now() ORDER BY created_at LIMIT 20`)).rows;
    for (const r of rows) {
      const out = await takeJusgoChange(ctx, r.change);
      if (out !== 'failed') await ctx.db.query('DELETE FROM jusgo_failed_changes WHERE event_id=$1', [r.event_id]);
      else await ctx.db.query(`UPDATE jusgo_failed_changes SET attempts=attempts+1, next_try_at=now() + make_interval(mins => $2::int) WHERE event_id=$1`, [r.event_id, Math.min(60, 2 ** Math.min(r.attempts - 1, 6))]);
    }
    if (rows.length) await ctx.db.query(`DELETE FROM jusgo_failed_changes WHERE created_at < now() - interval '2 days'`);
    return rows.length;
  } finally { retrying = false; }
}

/** Send the waiting answers, up to 100 a call; what could not be sent stays and goes again later. */
let answering = false;
export async function sendJusgoAnswers(ctx: Ctx): Promise<number> {
  if (answering || !ctx.jusgo?.configured) return 0;
  answering = true;
  try {
    const rows = (await ctx.db.query('SELECT event_id, status, message FROM jusgo_applied_queue WHERE next_try_at <= now() ORDER BY created_at LIMIT 100')).rows;
    if (!rows.length) return 0;
    try {
      await ctx.jusgo.applied(rows.map((r: any) => ({ eventId: r.event_id, status: r.status, ...(r.message ? { message: r.message } : {}) })));
    } catch (e) {
      await ctx.db.query(`UPDATE jusgo_applied_queue SET attempts=attempts+1, next_try_at=now() + make_interval(secs => LEAST(300, 5 * power(2, LEAST(attempts, 8)))) WHERE event_id = ANY($1)`, [rows.map((r: any) => r.event_id)]);
      await ctx.db.query(`DELETE FROM jusgo_applied_queue WHERE created_at < now() - interval '2 days'`);
      throw e;
    }
    // only where it is still the same answer: a newer one for the same change goes next time
    for (const r of rows) await ctx.db.query('DELETE FROM jusgo_applied_queue WHERE event_id=$1 AND status=$2', [r.event_id, r.status]);
    return rows.length;
  } finally { answering = false; }
}
