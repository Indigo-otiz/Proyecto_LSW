// Modo de compilación de Vite (true con `vite` en desarrollo, false en `vite build`). Aislado para poder sustituirlo en pruebas.
export const isDevBuild = (): boolean => Boolean((import.meta as { env?: { DEV?: boolean } }).env?.DEV);
