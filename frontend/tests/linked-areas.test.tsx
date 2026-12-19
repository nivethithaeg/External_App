import { beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { MemoryRouter } from 'react-router-dom';

vi.mock('../src/lib/api', async (orig) => { const real: any = await orig(); return { ...real, get: vi.fn(), post: vi.fn(async () => ({})), put: vi.fn(async () => ({})), del: vi.fn(async () => ({})) }; });
vi.mock('../src/lib/auth', () => ({ useAuth: () => ({ user: { id: 'o1', role: 'owner' } }) }));
import { AreasTab } from '../src/pages/owner/VenueEditor';
import { ToastProvider } from '../src/lib/toast';
import * as api from '../src/lib/api';

const area = (id: string, name: string, over: object = {}) => ({ id, name, is_active: true, sport_ids: [], slot_minutes: 60, min_duration_minutes: 60, max_duration_minutes: 180, availability: [], pricing: [], approval_status: 'approved', part_ids: [], parent_area_id: null, ...over });
const wrap = (areas: any[]) => render(<QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}><MemoryRouter><ToastProvider>
  <AreasTab venue={{ id: 'v1', name: 'Arena', status: 'approved', images: [], areas }} /></ToastProvider></MemoryRouter></QueryClientProvider>);
beforeEach(() => { cleanup(); vi.mocked(api.get).mockImplementation(async (u: string) => (u.includes('jusgo-managed') ? { linked: false, venueIds: [] } : u === '/sports' ? { sports: [] } : { bookings: [] }) as any); });

describe('Add playing area: made of other playing areas', () => {
  it('lists only areas not already linked, and asks for at least two', async () => {
    wrap([area('big', 'Big Turf', { part_ids: ['t1', 't2'] }), area('t1', 'Turf 1', { parent_area_id: 'big' }), area('t2', 'Turf 2', { parent_area_id: 'big' }),
      area('p1', 'Play area 1'), area('p2', 'Play area 2'), area('gone', 'Old court', { deletion_status: 'deleted', is_active: false })]);
    await userEvent.click(await screen.findByRole('button', { name: '+ Add area' }));
    const dialog = await screen.findByRole('dialog', { name: 'Add playing area' });
    await userEvent.click(within(dialog).getByRole('checkbox', { name: /Made of other playing areas/ }));
    const group = within(dialog).getByRole('group', { name: 'Parts of this playing area' });
    expect(within(group).getAllByRole('button').map((b) => b.textContent)).toEqual(['Play area 1', 'Play area 2']); // a part, a big area and a deleted area are not offered
    expect(within(dialog).getByText('Choose at least 2 playing areas (0 chosen).')).toBeInTheDocument();
    await userEvent.click(within(group).getByRole('button', { name: 'Play area 1' }));
    expect(within(dialog).getByText('Choose at least 2 playing areas (1 chosen).')).toBeInTheDocument();
    await userEvent.click(within(group).getByRole('button', { name: 'Play area 2' }));
    expect(within(dialog).getByText('Made of Play area 1 + Play area 2.')).toBeInTheDocument();
  });

  it('the option is not shown when fewer than two areas are free to be parts', async () => {
    wrap([area('big', 'Big Turf', { part_ids: ['t1', 't2'] }), area('t1', 'Turf 1', { parent_area_id: 'big' }), area('t2', 'Turf 2', { parent_area_id: 'big' }), area('p1', 'Play area 1')]);
    await userEvent.click(await screen.findByRole('button', { name: '+ Add area' }));
    const dialog = await screen.findByRole('dialog', { name: 'Add playing area' });
    expect(within(dialog).queryByRole('checkbox', { name: /Made of other playing areas/ })).toBeNull();
  });
});

describe('Deleting linked playing areas', () => {
  const linked = () => [area('big', 'Big area', { part_ids: ['t1', 't2'] }), area('t1', 'Play area 1', { parent_area_id: 'big' }), area('t2', 'Play area 2', { parent_area_id: 'big' })];
  const card = async (name: string) => (await screen.findByRole('heading', { name })).closest('[class*="space-y-3"]') as HTMLElement;

  it('a linked part cannot be deleted: a short message says to remove the link first', async () => {
    wrap(linked());
    await userEvent.click(within(await card('Play area 2')).getByRole('button', { name: 'Delete' }));
    const ask = await screen.findByRole('dialog', { name: "Can't delete Play area 2" });
    expect(ask).toHaveTextContent("Play area 2 is part of Big area, so it can't be deleted yet. Remove the link first, then delete it.");
    await userEvent.click(within(ask).getByRole('button', { name: 'OK' }));
    expect(api.del).not.toHaveBeenCalled(); expect(api.post).not.toHaveBeenCalled();
  });

  it('Remove link is on the big area only; deleting the big area says its links go', async () => {
    wrap(linked());
    expect(within(await card('Play area 2')).queryByRole('button', { name: 'Remove link' })).toBeNull();
    await userEvent.click(within(await card('Big area')).getByRole('button', { name: 'Remove link' }));
    expect(await screen.findByRole('dialog', { name: 'Remove the link on Big area?' })).toBeInTheDocument();
    await userEvent.click(screen.getByRole('button', { name: 'Cancel' }));
    await userEvent.click(within(await card('Big area')).getByRole('button', { name: 'Delete' }));
    const d = await screen.findByRole('dialog', { name: 'Delete Big area?' });
    expect(within(d).getByText(/Play area 1 and Play area 2 stop being part of it/)).toBeInTheDocument();
  });

  it('Edit link on the big area swaps a part: only free areas are offered, and at least 2 are needed', async () => {
    wrap([...linked(), area('t3', 'Play area 3'), area('ob', 'Other big', { part_ids: ['o1', 'o2'] }), area('o1', 'Other 1', { parent_area_id: 'ob' }), area('o2', 'Other 2', { parent_area_id: 'ob' })]);
    expect(within(await card('Play area 1')).queryByRole('button', { name: 'Edit link' })).toBeNull();
    await userEvent.click(within(await card('Big area')).getByRole('button', { name: 'Edit link' }));
    const d = await screen.findByRole('dialog', { name: 'Edit link · Big area' });
    const group = within(d).getByRole('group', { name: 'Parts of this playing area' });
    expect(within(group).getAllByRole('button').map((b) => b.textContent)).toEqual(['✓ Play area 1', '✓ Play area 2', 'Play area 3']);
    expect(within(d).getByRole('button', { name: 'Save' })).toBeDisabled(); // nothing changed yet
    await userEvent.click(within(group).getByRole('button', { name: '✓ Play area 2' }));
    expect(within(d).getByText(/Choose at least 2 playing areas \(1 chosen\)/)).toBeInTheDocument();
    await userEvent.click(within(group).getByRole('button', { name: 'Play area 3' }));
    expect(within(d).getByText('Big area = Play area 1 + Play area 3')).toBeInTheDocument();
    await userEvent.click(within(d).getByRole('button', { name: 'Save' }));
    expect(api.put).toHaveBeenCalledWith('/owner/areas/big/parts', { partIds: ['t1', 't3'] });
  });
});
