// Pricing helpers for the storage service.
export const VAT_RATE = 0.24;

/** Price of storing pallets for a number of months. */
export function storageFee(pallets: number, months: number): number {
  return pallets * months * 4.8;
}

export class Invoice {
  constructor(private readonly lines: number[]) {}

  total(): number {
    return this.lines.reduce((sum, line) => sum + line, 0);
  }

  withVat(): number {
    return this.total() * (1 + VAT_RATE);
  }
}
