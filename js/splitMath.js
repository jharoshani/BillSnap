export const MAX_PARTICIPANTS = 20;

export function equalSplit(total, participantCount) {
  if (participantCount < 1) return [];
  const amount = normalizeAmount(total);
  const base = Math.floor(amount / participantCount);
  let remainder = amount - base * participantCount;
  return Array.from({ length: participantCount }, (_, index) => base + (index === participantCount - 1 ? remainder : 0));
}

export function exactSplit(values) {
  return values.map(normalizeAmount);
}

export function percentageSplit(total, percentages) {
  const amount = normalizeAmount(total);
  if (percentages.length === 0) return [];
  const raw = percentages.map((percentage) => amount * normalizePercentage(percentage) / 100);
  const shares = raw.map((value) => Math.floor(value));
  let remaining = amount - shares.reduce((sum, share) => sum + share, 0);

  const fractionalIndexes = raw
    .map((value, index) => ({ index, fraction: value - Math.floor(value) }))
    .sort((a, b) => b.fraction - a.fraction || b.index - a.index);

  for (const item of fractionalIndexes) {
    if (remaining <= 0) break;
    shares[item.index] += 1;
    remaining -= 1;
  }
  return shares;
}

export function normalizeAmount(value) {
  const number = Number(value);
  if (!Number.isFinite(number) || number < 0) return 0;
  return Math.round(number);
}

export function normalizePercentage(value) {
  const number = Number(value);
  return Number.isFinite(number) ? number : 0;
}
