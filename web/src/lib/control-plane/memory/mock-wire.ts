/** mock 行只填界面用到的字段；真实形状由 @/generated/contract 保证（批次 4 下线 mock 域）。 */
export function mockWire<T>(value: unknown): T {
  return value as T;
}
