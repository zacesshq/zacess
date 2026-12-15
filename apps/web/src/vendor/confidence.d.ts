export interface Word {
  text: string;
  confidence: number;
  left: number;
  top: number;
  width: number;
  height: number;
}
export class ZacessConfidence extends HTMLElement {
  set words(value: Word[]);
  get words(): Word[];
  next(): void;
  bindDocument(
    root: HTMLElement,
    labels: { locale: string; prefix: string; summary: string; hint: string },
  ): void;
}
declare global {
  interface HTMLElementTagNameMap {
    "zacess-confidence": ZacessConfidence;
  }
}
