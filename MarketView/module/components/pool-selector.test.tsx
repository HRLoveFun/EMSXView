import { describe, expect, it, vi } from 'vitest';
import { fireEvent, render, screen } from '@testing-library/react';

import { PoolSelector } from './pool-selector';
import type { MonitorPoolSummary } from '../types';

const pools: MonitorPoolSummary[] = [
  { pool_id: 'SPX', label: 'S&P 500', description: '', source: 'table', as_of: '20261202', member_count: 503 },
  { pool_id: 'HSI', label: 'Hang Seng', description: '', source: 'table', as_of: '20261202', member_count: 95 },
];

describe('PoolSelector', () => {
  it('marks the active pool and switches on click', () => {
    const onChange = vi.fn();
    render(<PoolSelector pools={pools} value="SPX" onChange={onChange} />);

    expect(screen.getByRole('button', { name: /SPX/ })).toHaveAttribute('aria-pressed', 'true');
    expect(screen.getByRole('button', { name: /HSI/ })).toHaveAttribute('aria-pressed', 'false');

    fireEvent.click(screen.getByRole('button', { name: /HSI/ }));
    expect(onChange).toHaveBeenCalledWith('HSI');
  });

  it('shows loading and error states when no pools are available', () => {
    const { rerender } = render(
      <PoolSelector pools={[]} value={null} onChange={() => undefined} loading />,
    );
    expect(screen.getByText('Loading index pools…')).toBeInTheDocument();

    rerender(
      <PoolSelector pools={[]} value={null} onChange={() => undefined} error="boom" />,
    );
    expect(screen.getByText(/Index pools unavailable: boom/)).toBeInTheDocument();
  });
});
