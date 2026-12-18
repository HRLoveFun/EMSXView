import { fireEvent, render, screen } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import { TabBar } from './tab-bar';

const items = [
  { value: 'a', label: 'Alpha' },
  { value: 'b', label: 'Beta' },
] as const;

describe('TabBar', () => {
  it('renders accessible tablist and switches value', () => {
    const onChange = vi.fn();
    const onHover = vi.fn();
    render(
      <TabBar
        items={items}
        value="a"
        onChange={onChange}
        ariaLabel="demo tabs"
        onHover={onHover}
      />,
    );
    expect(screen.getByRole('tablist', { name: 'demo tabs' })).toBeInTheDocument();
    const tabs = screen.getAllByRole('tab');
    expect(tabs[0]).toHaveAttribute('aria-selected', 'true');
    fireEvent.click(tabs[1]);
    expect(onChange).toHaveBeenCalledWith('b');
    fireEvent.mouseEnter(tabs[1]);
    expect(onHover).toHaveBeenCalledWith('b');
  });

  it('renders navigation variant as plain buttons with aria-current', () => {
    const onChange = vi.fn();
    render(
      <TabBar
        items={items}
        value="a"
        onChange={onChange}
        variant="sidebar"
        interaction="navigation"
        ariaLabel="nav"
      />,
    );
    expect(screen.queryByRole('tab')).not.toBeInTheDocument();
    const buttons = screen.getAllByRole('button');
    expect(buttons[0]).toHaveAttribute('aria-current', 'page');
    fireEvent.click(buttons[1]);
    expect(onChange).toHaveBeenCalledWith('b');
  });

  it('sidebar items with icons keep block flex layout (not inline-flex)', () => {
    const Icon = ({ className }: { className?: string }) => <svg className={className} />;
    render(
      <TabBar
        items={[{ value: 'a', label: 'Alpha', icon: Icon }]}
        value="a"
        onChange={vi.fn()}
        variant="sidebar"
        interaction="navigation"
      />,
    );
    const classes = screen.getByRole('button').className.split(/\s+/);
    expect(classes).toContain('flex');
    expect(classes).not.toContain('inline-flex');
  });
});
