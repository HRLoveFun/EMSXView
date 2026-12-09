/** 232：路由级实时执行速度 API。 */

import type { ApiResponse } from '@shared/types';
import type { RouteSpeedSnapshot } from '../types/route-speed';
import { apiFetch } from './http-client';

export const routeSpeedApi = {
  async getSnapshot(): Promise<ApiResponse<RouteSpeedSnapshot>> {
    return apiFetch<RouteSpeedSnapshot>('/api/execution/route-speed');
  },
};
