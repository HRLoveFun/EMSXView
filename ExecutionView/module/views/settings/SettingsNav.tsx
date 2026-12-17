import { Settings, SlidersHorizontal, Database, Building2, RefreshCw, GitBranch, FileJson, Info } from 'lucide-react';
import { TabBar } from '@/components/tab-bar';
export type SettingsSectionId =
  | 'global'
  | 'monitor-conditions'
  | 'broker-algo'
  | 'market-broker-mapping'
  | 'parameter-frequency'
  | 'route-plans'
  | 'data-manager'
  | 'about';

const NAV_ITEMS: { id: SettingsSectionId; label: string; icon: React.FC<{ className?: string }> }[] = [
  { id: 'global',              label: 'Global',              icon: Settings },
  { id: 'monitor-conditions',  label: 'Monitor Conditions',  icon: SlidersHorizontal },
  { id: 'broker-algo',         label: 'Broker & Algorithm',  icon: Database },
  { id: 'market-broker-mapping', label: 'Market Broker Mapping', icon: Building2 },
  { id: 'parameter-frequency', label: 'Parameter Frequency', icon: RefreshCw },
  { id: 'route-plans',         label: 'Route Plans',         icon: GitBranch },
  { id: 'data-manager',        label: 'Strategy Data',       icon: FileJson },
  { id: 'about',               label: 'About',               icon: Info },
];

interface SettingsNavProps {
  activeSection: SettingsSectionId;
  onNavigate: (id: SettingsSectionId) => void;
}

export function SettingsNav({ activeSection, onNavigate }: SettingsNavProps) {
  return (
    <nav className="w-56 shrink-0 border-r border-border pr-2">
      <div className="px-2 py-1.5 text-[10px] font-semibold uppercase tracking-wider text-muted-foreground">
        Settings
      </div>
      <TabBar
        items={NAV_ITEMS.map((item) => ({
          value: item.id,
          label: item.label,
          icon: item.icon,
        }))}
        value={activeSection}
        onChange={onNavigate}
        variant="sidebar"
        interaction="navigation"
        ariaLabel="Settings sections"
      />
    </nav>
  );
}
