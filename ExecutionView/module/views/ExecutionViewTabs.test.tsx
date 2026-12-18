import { fireEvent, render, screen } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import { ExecutionViewTabs } from './ExecutionViewTabs';

function renderTabs(overrides: Partial<Parameters<typeof ExecutionViewTabs>[0]> = {}) {
  const onTabChange = vi.fn();
  render(
    <ExecutionViewTabs
      activeTab="monitor"
      onTabChange={onTabChange}
      monitorView={<div>Monitor panel</div>}
      speedView={<div>Speed panel</div>}
      executionView={<div>Trade panel</div>}
      routeEngineView={<div>Route Engine panel</div>}
      settingsView={<div>Settings panel</div>}
      {...overrides}
    />,
  );
  return { onTabChange };
}

describe('ExecutionViewTabs', () => {
  it('renders accessible tabs via shared TabBar and switches tabs', () => {
    const { onTabChange } = renderTabs();
    expect(screen.getByRole('tablist', { name: 'Execution View tabs' })).toBeInTheDocument();
    const tabs = screen.getAllByRole('tab');
    expect(tabs.map((tab) => tab.textContent)).toEqual([
      'Monitor', 'Speed', 'Trade', 'Route Engine', 'Settings',
    ]);
    expect(screen.getByRole('tab', { name: /Monitor/ })).toHaveAttribute('aria-selected', 'true');
    expect(screen.getByText('Monitor panel')).toBeInTheDocument();

    fireEvent.click(screen.getByRole('tab', { name: /^Speed$/ }));
    expect(onTabChange).toHaveBeenCalledWith('speed');
  });

  it('renders exception count badges with accessible labels and 99+ cap', () => {
    renderTabs({
      monitorExceptionCount: 3,
      speedExceptionCount: 120,
      tradeExceptionCount: 0,
    });
    const monitorBadge = screen.getByTitle('3 orders flagged on Monitor (critical / lazy / alert conditions)');
    expect(monitorBadge).toHaveTextContent('3');
    const speedBadge = screen.getByTitle('120 routes flagged by execution speed');
    expect(speedBadge).toHaveTextContent('99+');
    expect(screen.queryByTitle('0 orders have trade exceptions')).not.toBeInTheDocument();
  });

  it('renders the active panel for each tab value', () => {
    renderTabs({ activeTab: 'trade' });
    expect(screen.getByText('Trade panel')).toBeInTheDocument();
    expect(screen.queryByText('Monitor panel')).not.toBeInTheDocument();
  });
});
