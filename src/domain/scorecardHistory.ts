export interface DeliveryFigures {
  deliveryDate: string;
  requirement: number | null;
  ordered: number | null;
  appOrdered: number | null;
  arrived: number | null;
  appArrived: number | null;
  plantMiss: number | null;
  appMiss: number | null;
  winner: 'app' | 'plant' | 'tie' | null;
}

export interface DeliveryHistoryDay extends DeliveryFigures {
  closed: boolean;
  coveragePct: number | null;
}

export type SavedDay = Pick<DeliveryFigures, 'requirement' | 'appOrdered'>;
export type UploadedDay = Pick<DeliveryFigures, 'ordered' | 'arrived'>;

export function deliveryHistory(
  comparisons: DeliveryFigures[],
  forecasts: Map<string, SavedDay>,
  uploads: Map<string, UploadedDay>,
  expectedReceipts: Map<string, number>,
  cutoff: string,
): DeliveryHistoryDay[] {
  const compared = new Map(comparisons.map(day => [day.deliveryDate, day]));
  const days = new Set([...compared.keys(), ...forecasts.keys(), ...uploads.keys()]);
  return [...days].sort().reverse().map(deliveryDate => {
    const closed = deliveryDate <= cutoff;
    const comparison = compared.get(deliveryDate);
    const forecast = forecasts.get(deliveryDate);
    if (comparison) {
      const total = forecast?.requirement;
      const covered = comparison.requirement;
      const coveragePct = total && covered !== null
        ? Math.abs(total - covered) < 0.01 ? 100 : Math.min(100, 100 * covered / total)
        : null;
      return { ...comparison, closed, coveragePct };
    }
    const actual = uploads.get(deliveryDate);
    return {
      deliveryDate, closed, coveragePct: null,
      requirement: forecast?.requirement ?? null,
      ordered: actual?.ordered ?? null,
      appOrdered: forecast?.appOrdered ?? null,
      arrived: actual?.arrived ?? null,
      appArrived: expectedReceipts.get(deliveryDate) ?? null,
      plantMiss: null, appMiss: null, winner: null,
    };
  });
}
