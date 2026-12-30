/** 在按 positionAt 升序排列的 length 个元素中，返回首个位置不小于 target 的下标；不存在时返回 length。 */
export function lowerBound(
  length: number,
  positionAt: (index: number) => number,
  target: number,
): number {
  let lo = 0
  let hi = length
  while (lo < hi) {
    const mid = (lo + hi) >> 1
    if (positionAt(mid) < target) lo = mid + 1
    else hi = mid
  }
  return lo
}
