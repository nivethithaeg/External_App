import { beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';

vi.mock('../src/lib/api', async (orig) => { const real: any = await orig(); return { ...real, get: vi.fn() }; });
vi.mock('../src/lib/auth', () => ({ useAuth: () => ({ user: { id: 'o1', role: 'owner' } }) }));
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
