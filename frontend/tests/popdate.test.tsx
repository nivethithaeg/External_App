import { describe, expect, it, vi } from 'vitest';
import { render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { useState } from 'react';
import { Input, Modal, Select } from '../src/components/ui';

function Host({ start, spy, ...p }: { start: string; spy: (v: string) => void; min?: string; max?: string }) {
  const [v, setV] = useState(start);
  return <Input label="Day" type="date" value={v} onChange={(e) => { setV(e.target.value); spy(e.target.value); }} {...p} />;
}
const tap = () => userEvent.click(screen.getByLabelText('Day').parentElement!.querySelector('[data-pop-date]')!);
const cal = () => within(screen.getByRole('dialog', { name: 'Choose a date' }));

describe('date box calendar', () => {
  it('opens on the chosen month, moves between months and years, and sets the picked day', async () => {
    const spy = vi.fn();
    render(<Host start="2026-12-26" spy={spy} />);
    await tap();
    expect(cal().getByRole('button', { name: '26 December 2026' })).toHaveAttribute('aria-pressed', 'true');
    await userEvent.click(cal().getByRole('button', { name: 'Next month' }));
    await userEvent.click(cal().getByRole('button', { name: '31 January 2027' }));
    expect(spy).toHaveBeenLastCalledWith('2027-01-31');
    expect(screen.getByLabelText('Day')).toHaveValue('2027-01-31');
    expect(screen.queryByRole('dialog')).toBeNull();
    await tap(); await userEvent.click(cal().getByRole('button', { name: 'Choose the year' })); await userEvent.click(cal().getByRole('button', { name: '2001' }));
    await userEvent.click(cal().getByRole('button', { name: '5 January 2001' }));
    expect(spy).toHaveBeenLastCalledWith('2001-01-05');
    await tap(); await userEvent.click(cal().getByRole('button', { name: 'Clear' }));
    expect(screen.getByLabelText('Day')).toHaveValue('');
  });
  it('days outside min and max cannot be picked', async () => {
    render(<Host start="" spy={() => {}} min="2030-05-10" max="2030-05-20" />);
    await tap();
    expect(cal().getByRole('button', { name: '9 May 2030' })).toBeDisabled(); expect(cal().getByRole('button', { name: '10 May 2030' })).toBeEnabled(); expect(cal().getByRole('button', { name: '21 May 2030' })).toBeDisabled();
    expect(cal().getByRole('button', { name: 'Previous month' })).toBeDisabled(); expect(cal().getByRole('button', { name: 'Next month' })).toBeDisabled();
  });
  it('a tap outside an open list or calendar closes only that, not the form it is in', async () => {
    const shut = vi.fn();
    render(<Modal open onClose={shut} title="Form"><Host start="" spy={() => {}} /><Select label="Sport"><option>A</option></Select></Modal>);
    await tap(); await userEvent.click(document.querySelector('[data-pop-away]')!);
    expect(screen.queryByRole('dialog', { name: 'Choose a date' })).toBeNull();
    await userEvent.click(screen.getByLabelText('Sport').parentElement!.querySelector('[data-pop-select]')!);
    expect(screen.getByRole('listbox')).toBeInTheDocument();
    await userEvent.click(document.querySelector('[data-pop-away]')!);
    expect(screen.queryByRole('listbox')).toBeNull();
    expect(shut).not.toHaveBeenCalled();
  });
});
