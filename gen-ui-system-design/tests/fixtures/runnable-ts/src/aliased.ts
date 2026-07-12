// Imports through a tsconfig "paths" alias rather than a relative path.
import { taxFor } from "@money/money";

export function quote(amount: number) {
  return { amount, tax: taxFor(amount) };
}
