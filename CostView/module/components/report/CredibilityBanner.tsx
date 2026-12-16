import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card';
import type { TcaCredibilityBlock } from '../../types';

const TONE_CLASSES: Record<TcaCredibilityBlock['cards'][number]['tone'], string> = {
  hit: 'text-destructive',
  ok: 'text-emerald-500',
  unchecked: 'text-muted-foreground',
};

/** 数据可信度横幅（四类检查始终显示，0 触发也可见；未检查不伪装通过） */
export function CredibilityBanner({ block }: { block?: TcaCredibilityBlock | null }) {
  if (!block?.cards?.length) return null;
  return (
    <Card>
      <CardHeader className="pb-2">
        <CardTitle className="flex flex-wrap items-center gap-2 text-sm">
          <span>数据可信度</span>
          <span className="text-xs font-normal text-muted-foreground">
            {block.headline} · 口径 v{block.spec_version}
          </span>
        </CardTitle>
      </CardHeader>
      <CardContent>
        <div className="grid grid-cols-2 gap-2 md:grid-cols-4">
          {block.cards.map((card) => (
            <div key={card.id || card.label} className="rounded border p-2">
              <div className="text-xs text-muted-foreground">{card.label}</div>
              <div className={`mt-1 text-lg font-semibold ${TONE_CLASSES[card.tone]}`}>
                {card.value}
              </div>
              <div className="mt-0.5 text-[10px] text-muted-foreground">{card.detail}</div>
            </div>
          ))}
        </div>
        <div className="mt-2 text-[10px] text-muted-foreground">{block.caption}</div>
      </CardContent>
    </Card>
  );
}
