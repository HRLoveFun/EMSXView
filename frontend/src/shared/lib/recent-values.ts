/** 最近使用值（筛选选项置顶）——按维度作用域分别存储，最多保留 6 个。 */

import { readStoredJson, writeStoredJson } from './storage';

const STORAGE_KEY = 'emsx_costview_recent_filters_v1';
const MAX_RECENT = 6;

type RecentMap = Record<string, string[]>;

function isPlainRecord(value: unknown): value is Record<string, unknown> {
  return Boolean(value) && typeof value === 'object' && !Array.isArray(value);
}

function readMap(): RecentMap {
  const parsed = readStoredJson<Record<string, unknown>>(STORAGE_KEY, {}, isPlainRecord);
  const entries = Object.entries(parsed)
    .filter((entry): entry is [string, string[]] => Array.isArray(entry[1]))
    .map(([scope, values]) => [scope, values.filter((value): value is string => typeof value === 'string')]);
  return Object.fromEntries(entries);
}

function writeMap(map: RecentMap): void {
  writeStoredJson(STORAGE_KEY, map);
}

/** 读取某维度的最近使用值（新→旧）。 */
export function loadRecentValues(scope: string): string[] {
  return readMap()[scope] ?? [];
}

/** 记录一次选择，返回更新后的列表。 */
export function recordRecentValue(scope: string, value: string): string[] {
  const trimmed = value.trim();
  if (!trimmed) return loadRecentValues(scope);
  const map = readMap();
  const next = [trimmed, ...(map[scope] ?? []).filter((item) => item !== trimmed)].slice(0, MAX_RECENT);
  map[scope] = next;
  writeMap(map);
  return next;
}
