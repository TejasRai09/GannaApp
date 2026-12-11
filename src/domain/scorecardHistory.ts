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

export type CompleteDeliveryDay = DeliveryHistoryDay & {
  [K in 'requirement' | 'ordered' | 'appOrdered' | 'arrived' | 'appArrived' | 'plantMiss' | 'appMiss']: number;
} & { winner: NonNullable<DeliveryFigures['winner']> };

export function hasCompleteComparison(row: DeliveryHistoryDay): row is CompleteDeliveryDay {
  return row.closed && row.winner !== null && (row.requirement ?? 0) > 0
    && [row.requirement, row.ordered, row.appOrdered, row.arrived, row.appArrived, row.plantMiss, row.appMiss]
      .every(value => typeof value === 'number' && Number.isFinite(value));
}
