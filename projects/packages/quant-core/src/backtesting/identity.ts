/**
 * Identificadores deterministas (D5, BKT-04): UUID versión 8 derivado de un hash FNV-1a de 128 bits.
 * Puro y sin dependencias; la misma entrada produce siempre el mismo identificador.
 *
 * Por qué determinista: repetir la misma simulación debe dar exactamente el mismo resultado, incluidos los
 * identificadores. Un UUID aleatorio haría que dos ejecuciones idénticas parecieran distintas.
 */
// Constantes oficiales de FNV-1a para 128 bits (valor inicial y número primo multiplicador).
const FNV_OFFSET = 0x6c62272e07bb014262b821756295c58dn;
const FNV_PRIME = 0x0000000001000000000000000000013bn;
const MASK_128 = (1n << 128n) - 1n; // recorta el producto a 128 bits

/** Hash FNV-1a de 128 bits del texto (en bytes UTF-8). Usa `bigint` porque supera los 53 bits de un `number`. */
export function fnv1a128(text: string): bigint {
  let hash = FNV_OFFSET;
  for (const byte of new TextEncoder().encode(text)) {
    hash ^= BigInt(byte); // FNV-1a: primero XOR con el byte…
    hash = (hash * FNV_PRIME) & MASK_128; // …y después multiplicar por el primo
  }
  return hash;
}

/** UUID versión 8 (RFC 9562) con variante 10, a partir del hash de `text`. */
export function deterministicUuid(text: string): string {
  let value = fnv1a128(text);
  // El RFC reserva 4 bits para la versión y 2 para la variante; se sobrescriben sobre el hash.
  value = (value & ~(0xfn << 76n)) | (0x8n << 76n); // versión 8
  value = (value & ~(0x3n << 62n)) | (0x2n << 62n); // variante 10xx
  const hex = value.toString(16).padStart(32, '0');
  // Formato canónico 8-4-4-4-12.
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`;
}
