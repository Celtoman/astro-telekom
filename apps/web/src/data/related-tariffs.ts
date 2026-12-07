import type { TariffView } from './tariff-view';

function distance(value: number | null, target: number | null): number {
  if (target === null) return 0;
  return value === null ? Number.MAX_SAFE_INTEGER : Math.abs(value - target);
}

export function selectRelatedTariffs(tariff: TariffView, cityTariffs: readonly TariffView[]): TariffView[] {
  const gamePriority = (candidate: TariffView) => Number(candidate.game?.code !== tariff.game?.code);
  return cityTariffs
    .filter((candidate) => candidate.slug !== tariff.slug && candidate.availability && candidate.serviceType === tariff.serviceType)
    .sort((left, right) =>
      gamePriority(left) - gamePriority(right)
      || distance(left.speedMbps, tariff.speedMbps) - distance(right.speedMbps, tariff.speedMbps)
      || distance(left.priceAmount, tariff.priceAmount) - distance(right.priceAmount, tariff.priceAmount))
    .slice(0, 3);
}
