import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { render, waitFor } from '@testing-library/react';
import {
  MarketNotionalRankingChart,
  PnlHistogram,
  PwpCurveChart,
  RankingBarChart,
} from '../components/report-view/charts';

/**
 * Recharts 子元素回归测试。
 *
 * 背景：React 19 + Recharts 2.15.4 下，Recharts 内部的 react-is@17 无法识别
 * React Fragment，Fragment 内的 Bar / Line / Legend 会被静默丢弃（SVG 只剩坐标轴）。
 * 这里用买卖方向拆分开启的分支渲染真实图表，断言柱/线确实进入 DOM。
 */

beforeEach(() => {
  // jsdom 无布局：ResponsiveContainer 通过 getBoundingClientRect 取容器尺寸
  vi.spyOn(Element.prototype, 'getBoundingClientRect').mockImplementation(() => ({
    width: 800,
    height: 400,
    top: 0,
    left: 0,
    bottom: 400,
    right: 800,
    x: 0,
    y: 0,
    toJSON: () => ({}),
  }) as DOMRect);
});

afterEach(() => {
  vi.restoreAllMocks();
});

describe('Report 图表买卖方向拆分渲染', () => {
  it('成交金额排名渲染买 / 卖 / 其他堆叠柱与图例', async () => {
    const { container } = render(
      <MarketNotionalRankingChart
        rows={[
          {
            exchange: 'US', name: '美国', route_count: 10, order_count: 7,
            notional: 1750000, notional_usd: 1750000,
            buy_notional_usd: 900000, sell_notional_usd: 600000, other_notional_usd: 250000,
          },
        ]}
      />,
    );
    await waitFor(() => {
      // 一行 × 3 根堆叠柱（买 / 卖 / 其他）
      expect(container.querySelectorAll('.recharts-bar-rectangle').length).toBe(3);
      expect(container.querySelectorAll('.recharts-legend-item').length).toBe(3);
    });
  });

  it('pnl_vwap 分布渲染买卖堆叠柱（其他全为 0 时不渲染其他柱）', async () => {
    const { container } = render(
      <PnlHistogram
        data={{
          buckets: [
            { lower: -2, upper: 0, count: 5, buy_count: 3, sell_count: 2, other_count: 0 },
            { lower: 0, upper: 2, count: 2, buy_count: 1, sell_count: 1, other_count: 0 },
          ],
          n_used: 7,
          n_total: 7,
        }}
      />,
    );
    await waitFor(() => {
      // 两个桶 × 2 根柱（买 / 卖）
      expect(container.querySelectorAll('.recharts-bar-rectangle').length).toBe(4);
      expect(container.querySelectorAll('.recharts-legend-item').length).toBe(2);
    });
  });

  it('Broker / Algo 排行渲染全部 / 买入 / 卖出分组柱与图例', async () => {
    const { container } = render(
      <RankingBarChart
        title="Broker 排行（加权 pnl_vwap）"
        rows={[
          {
            name: 'BROKERA', route_count: 10, n_used: 8,
            weighted_pnl_vwap: -1.2, avg_par_rate: 0.1,
            weighted_pnl_vwap_buy: -2.0, weighted_pnl_vwap_sell: -0.5,
          },
        ]}
      />,
    );
    await waitFor(() => {
      // 一行 × 3 根分组柱（全部 / 买入 / 卖出）
      expect(container.querySelectorAll('.recharts-bar-rectangle').length).toBe(3);
      expect(container.querySelectorAll('.recharts-legend-item').length).toBe(3);
    });
  });

  it('PWP 分档均值渲染全部 / 买入 / 卖出三线与图例', async () => {
    const { container } = render(
      <PwpCurveChart
        data={[
          { rate: 5, avg_pwp: -12, avg_pwp_buy: -18, avg_pwp_sell: -8 },
          { rate: 10, avg_pwp: -10, avg_pwp_buy: -15, avg_pwp_sell: -6 },
        ]}
      />,
    );
    await waitFor(() => {
      expect(container.querySelectorAll('.recharts-line-curve').length).toBe(3);
      expect(container.querySelectorAll('.recharts-legend-item').length).toBe(3);
    });
  });
});
