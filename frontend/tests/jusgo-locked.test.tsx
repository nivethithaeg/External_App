import { describe, expect, it } from 'vitest';
import { act, render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { JUSGO_LOCKED_EVENT, JusgoLockedPopup } from '../src/components/JusgoNotices';

describe('JusGo-linked venues', () => {
  it('a refused change opens a pop-up saying to make it in JusGo, and OK closes it', async () => {
    render(<JusgoLockedPopup />);
    expect(screen.queryByRole('dialog')).toBeNull();
    act(() => { window.dispatchEvent(new Event(JUSGO_LOCKED_EVENT)); });
    const pop = await screen.findByRole('dialog', { name: 'Managed in JusGo' });
    expect(pop).toHaveTextContent(/It comes from JusGo, so every app connected to this venue shows the same details\./);
    expect(pop).toHaveTextContent(/the venue owner updates it in JusGo/);
    expect(screen.getByRole('link', { name: 'Open JusGo' })).toHaveAttribute('href', 'https://jusgo.in/login');
    await userEvent.click(screen.getByRole('button', { name: 'OK' }));
    expect(screen.queryByRole('dialog')).toBeNull();
  });
});
