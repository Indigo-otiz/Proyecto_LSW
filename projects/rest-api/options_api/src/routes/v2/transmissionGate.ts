import type { RequestHandler } from 'express';

/**
 * Compuerta P-1: mientras no existan control de acceso y custodia segura de credenciales,
 * ninguna ruta que pueda transmitir (o conciliar contra un broker) atiende peticiones.
 * La raíz de composición decide si está abierta; `bootstrapV2` la deja cerrada.
 */
const TRANSMITTING: readonly RegExp[] = [
  /^\/orders\/intents\/[^/]+\/(submit|reconcile|cancel)\/?$/,
  /^\/orders\/(cc|csp)(\/|$)/,
  // Solo las rutas de órdenes; verificación/consulta (p. ej. /brokers/webull/detect-account) no transmite.
  /^\/brokers\/[^/]+\/orders(\/|$)/,
  /^\/trading\/reconcile(\/|$)/,
];

export function createTransmissionGate(isOpen: () => boolean): RequestHandler {
  return (req, res, next) => {
    const readOnly = req.method === 'GET' || req.method === 'HEAD' || req.method === 'OPTIONS';
    // Express enruta SIN distinguir mayúsculas: la compuerta debe comparar igual (VERIFY de #101, CRITICAL-1).
    const path = req.path.toLowerCase();
    if (!isOpen() && !readOnly && TRANSMITTING.some((re) => re.test(path))) {
      res.status(403).json({
        success: false,
        error: {
          code: 'TRANSMISSION_DISABLED',
          message: 'Transmisión de órdenes deshabilitada: faltan control de acceso y custodia segura de credenciales (compuerta P-1).',
        },
      });
      return;
    }
    next();
  };
}
