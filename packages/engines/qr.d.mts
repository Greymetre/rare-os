export type QrMatrix = (0 | 1)[][];

export const MAX_CHARACTERS: number;
export const QUIET_ZONE: number;

export function qrProblem(value: unknown): string;
export function qrCodewords(value: unknown): number[];
export function qrMatrix(value: unknown): QrMatrix;
export function qrViewBox(quiet?: number): number;
export function qrPath(matrix: QrMatrix, quiet?: number): string;
