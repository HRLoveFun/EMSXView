import { useEffect, useState } from 'react';
import { apiService } from '@execution/services/execution-api';
import { FALLBACK_ORDER_TYPES, FALLBACK_TIF, type OrderTypeOption, type TifOption } from './utils';

/** Reference enums from backend (single source of truth), with static fallback. */
export function useRouteEnums() {
  const [orderTypes, setOrderTypes] = useState<OrderTypeOption[]>(FALLBACK_ORDER_TYPES);
  const [tifOptions, setTifOptions] = useState<TifOption[]>(FALLBACK_TIF);

  useEffect(() => {
    let cancelled = false;
    apiService.getRouteEnums().then(res => {
      if (cancelled || !res.success || !res.data) return;
      if (Array.isArray(res.data.orderTypes) && res.data.orderTypes.length > 0) setOrderTypes(res.data.orderTypes);
      if (Array.isArray(res.data.tifOptions) && res.data.tifOptions.length > 0) setTifOptions(res.data.tifOptions);
    }).catch(() => { /* fall back to FALLBACK_* */ });
    return () => { cancelled = true; };
  }, []);

  return { orderTypes, tifOptions };
}
