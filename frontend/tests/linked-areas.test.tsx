import { beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { MemoryRouter } from 'react-router-dom';

vi.mock('../src/lib/api', async (orig) => { const real: any = await orig(); return { ...real, get: vi.fn() }; });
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
