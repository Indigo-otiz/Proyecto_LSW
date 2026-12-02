/** Texto en minúsculas NFKC con solo letras/dígitos separados por un espacio. */
export function normalizeText(text: string): string {
  return text.normalize('NFKC').toLowerCase().replace(/[^\p{L}\p{N}]+/gu, ' ').trim();
}
