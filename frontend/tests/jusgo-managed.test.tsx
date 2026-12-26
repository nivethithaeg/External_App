import { beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';

vi.mock('../src/lib/api', async (orig) => { const real: any = await orig(); return { ...real, get: vi.fn() }; });
vi.mock('../src/lib/auth', () => ({ useAuth: () => ({ user: { id: 'o1', role: 'owner' } }) }));
import { MemoryRouter } from 'react-router-dom';
import { AreasTab } from '../src/pages/owner/VenueEditor';
import { Select } from '../src/components/ui';
import { ToastProvider } from '../src/lib/toast';
import * as api from '../src/lib/api';
import { ConnectedToJusGo, JusgoGuard } from '../src/components/JusgoNotices';

const wrap = (ui: React.ReactNode) => render(<QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>{ui}</QueryClientProvider>);
beforeEach(() => { cleanup(); localStorage.clear(); vi.mocked(api.get).mockResolvedValue({ linked: true, venueIds: ['v1'] } as any); });

describe('JusGo-managed venues (Partner API, "Show the JusGo notice in your app")', () => {
  it('on a venue managed in JusGo, Edit opens "Managed in JusGo" instead of the form; a free picker still works', async () => {
    const edit = vi.fn(); const pick = vi.fn();
    wrap(<JusgoGuard venueId="v1" what="the price"><div data-jusgo-free><select aria-label="Area" onChange={pick}><option>A</option><option>B</option></select></div><button onClick={edit}>Edit price</button><input aria-label="Price" defaultValue="800" /></JusgoGuard>);
    expect(await screen.findByText(/These details come from JusGo and are read only here/)).toBeInTheDocument();
    await userEvent.click(screen.getByRole('button', { name: 'Edit price' }));
    expect(edit).not.toHaveBeenCalled();
    const pop = await screen.findByRole('dialog', { name: 'Managed in JusGo' });
    expect(pop).toHaveTextContent("You can't change the price here.");
    expect(screen.getAllByRole('link', { name: 'Open JusGo' }).at(-1)).toHaveAttribute('href', 'https://jusgo.in/login');
    await userEvent.click(screen.getByRole('button', { name: 'OK' }));
    expect(screen.queryByRole('dialog')).toBeNull();
    await userEvent.type(screen.getByLabelText('Price'), '9');
    expect(screen.getByLabelText('Price')).toHaveValue('800'); // typing changes nothing
    await userEvent.selectOptions(screen.getByLabelText('Area'), 'B');
    expect(pick).toHaveBeenCalled();
  });

  it('playing areas: "+ Add area" and an area added here that JusGo has not connected can be used; the connected ones stay read only', async () => {
    vi.mocked(api.get).mockImplementation(async (u: string) => (u.includes('jusgo-managed') ? { linked: true, venueIds: ['v1'], openAreaIds: ['new'] } : u === '/sports' ? { sports: [] } : { bookings: [] }) as any);
    const area = (id: string, name: string) => ({ id, name, is_active: true, sport_ids: [], slot_minutes: 60, min_duration_minutes: 60, max_duration_minutes: 180, availability: [], pricing: [], approval_status: 'approved' });
    wrap(<MemoryRouter><ToastProvider><AreasTab venue={{ id: 'v1', name: 'Arena', status: 'approved', images: [], areas: [area('old', 'Area 2'), area('new', 'Area 3')] }} /></ToastProvider></MemoryRouter>);
    await screen.findByText(/read only here/);
    const del = screen.getAllByRole('button', { name: 'Delete' });
    await userEvent.click(del[0]); expect(await screen.findByRole('dialog', { name: 'Managed in JusGo' })).toBeInTheDocument();
    await userEvent.click(screen.getByRole('button', { name: 'OK' }));
    await userEvent.click(del[1]); expect(await screen.findByRole('dialog', { name: 'Delete Area 3?' })).toBeInTheDocument();
    await userEvent.click(screen.getByRole('button', { name: 'Cancel' }));
    await userEvent.click(screen.getByRole('button', { name: '+ Add area' })); expect(await screen.findByRole('dialog', { name: 'Add playing area' })).toBeInTheDocument();
  });

  it('an area connected in JusGo: only its photos can be changed here, and saving sends nothing but the photo', async () => {
    vi.mocked(api.get).mockImplementation(async (u: string) => (u.includes('jusgo-managed') ? { linked: true, venueIds: ['v1'], openAreaIds: [] } : u === '/sports' ? { sports: [] } : { bookings: [] }) as any);
    const sent = vi.spyOn(api.api, 'post').mockResolvedValue({ data: {} } as any); const put = vi.spyOn(api.api, 'put');
    wrap(<MemoryRouter><ToastProvider><AreasTab venue={{ id: 'v1', name: 'Arena', status: 'approved', images: [], areas: [{ id: 'old', name: 'Area 2', is_active: true, sport_ids: [], slot_minutes: 60, min_duration_minutes: 60, max_duration_minutes: 180, availability: [], pricing: [], approval_status: 'approved' }] }} /></ToastProvider></MemoryRouter>);
    await screen.findByText(/read only here/);
    await userEvent.click(screen.getByRole('button', { name: '+ Add photos' }));
    expect(await screen.findByRole('dialog', { name: 'Photos of Area 2' })).toBeInTheDocument(); expect(screen.queryByLabelText(/^Playing area name/)).toBeNull();
    URL.createObjectURL = () => 'blob:x'; URL.revokeObjectURL = () => {};
    await userEvent.upload(screen.getByLabelText('Upload area photos'), new File([new Uint8Array(50)], 'pitch.png', { type: 'image/png' }));
    await userEvent.click(screen.getByRole('button', { name: 'Save' }));
    await vi.waitFor(() => expect(sent).toHaveBeenCalledTimes(1));
    expect(sent.mock.calls[0][0]).toBe('/owner/venues/v1/media?areaId=old'); expect(put).not.toHaveBeenCalled();
    sent.mockRestore(); put.mockRestore();
  });

  it('a dropdown on a managed venue opens "Managed in JusGo", not its list; a free one opens its list', async () => {
    const locked = vi.fn(), free = vi.fn();
    wrap(<JusgoGuard venueId="v1" what="the price"><Select label="Sport" value="A" onChange={locked}><option>A</option><option>B</option></Select><div data-jusgo-free><Select label="Area" value="A" onChange={free}><option>A</option><option>B</option></Select></div></JusgoGuard>);
    await screen.findByRole('note');
    const tap = (l: string) => userEvent.click(screen.getByLabelText(l).parentElement!.querySelector('[data-pop-select]')!);
    await tap('Area'); await userEvent.click(within(screen.getByRole('listbox')).getByRole('option', { name: 'B' }));
    expect(free).toHaveBeenCalledTimes(1);
    await tap('Sport');
    expect(await screen.findByRole('dialog')).toBeInTheDocument();
    expect(screen.queryByRole('listbox')).toBeNull();
    expect(locked).not.toHaveBeenCalled();
  });
  it('a venue not managed in JusGo is edited as usual', async () => {
    const edit = vi.fn();
    wrap(<JusgoGuard venueId="v2" what="the price"><button onClick={edit}>Edit price</button></JusgoGuard>);
    await userEvent.click(await screen.findByRole('button', { name: 'Edit price' }));
    expect(edit).toHaveBeenCalled();
    expect(screen.queryByText(/Managed in JusGo/)).toBeNull();
  });

  it('"You\'re connected to JusGo" is shown once per venue, with the Terms link, and not again after I understand', async () => {
    const view = wrap(<ConnectedToJusGo />);
    const pop = await screen.findByRole('dialog', { name: "You're connected to JusGo" });
    expect(pop).toHaveTextContent('must not change any details');
    expect(screen.getByRole('link', { name: 'Read the Terms' })).toHaveAttribute('href', 'https://jusgo.in/terms');
    await userEvent.click(screen.getByRole('button', { name: 'I understand' }));
    expect(screen.queryByRole('dialog')).toBeNull();
    view.unmount();
    wrap(<ConnectedToJusGo />);
    await new Promise((r) => setTimeout(r, 50));
    expect(screen.queryByRole('dialog')).toBeNull();
  });
});
