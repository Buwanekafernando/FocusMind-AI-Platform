import { fireEvent, render, screen } from '@testing-library/react';
import { describe, expect, it } from 'vitest';
import { MemoryRouter } from 'react-router-dom';
import WellbeingCenter from './WellbeingCenter';

describe('Well-being Center', () => {
  it('renders predefined support categories and a clear scope statement', () => {
    render(<MemoryRouter><WellbeingCenter /></MemoryRouter>);
    expect(screen.getByText('Take regular breaks')).toBeInTheDocument();
    expect(screen.getByText('Have some water')).toBeInTheDocument();
    expect(screen.getByText('Progress over perfection')).toBeInTheDocument();
    expect(screen.getByText(/not a mental health treatment service/i)).toBeInTheDocument();
  });

  it('filters messages by their configured category', () => {
    render(<MemoryRouter><WellbeingCenter /></MemoryRouter>);
    fireEvent.click(screen.getByRole('button', { name: 'Rest and sleep' }));
    expect(screen.getByText('Pause when tired')).toBeInTheDocument();
    expect(screen.queryByText('Take regular breaks')).not.toBeInTheDocument();
  });

  it('keeps a voluntary check-in optional and displays only predefined support copy', () => {
    render(<MemoryRouter><WellbeingCenter /></MemoryRouter>);
    fireEvent.change(screen.getByLabelText(/How are you feeling/i), { target: { value: 'tired' } });
    fireEvent.click(screen.getByRole('button', { name: 'View predefined support' }));
    expect(screen.getByRole('status')).toHaveTextContent(/Consider taking a short break or ending your session/);
    expect(screen.getByText(/selection is not sent to a server or saved/i)).toBeInTheDocument();
  });
});
