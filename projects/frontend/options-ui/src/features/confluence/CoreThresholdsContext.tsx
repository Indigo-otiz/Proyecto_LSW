import React, { createContext, useCallback, useContext, useMemo, useState } from 'react';
import { effectiveThresholdConfig, type ConfigurableCoreId, type CoreThresholdConfig } from './coreThresholds';

/**
 * Configuración de umbrales compartida por los tres modos durante la sesión de la página (design D7): el proveedor
 * vive en `App`, así que sobrevive a los cambios de vista y solo se pierde al recargar (la persistencia queda fuera de alcance).
 */
export interface CoreThresholdsState {
  /** Solo los campos que difieren de los predeterminados; `undefined` = predeterminados del proyecto. */
  config: CoreThresholdConfig | undefined;
  /** Sustituye la configuración de un core; `undefined` o valores iguales a los predeterminados la restablecen. */
  setCoreValues: (coreId: ConfigurableCoreId, values: Record<string, number> | undefined) => void;
}

const CoreThresholdsContext = createContext<CoreThresholdsState | null>(null);

function useThresholdState(): CoreThresholdsState {
  const [config, setConfig] = useState<CoreThresholdConfig | undefined>(undefined);
  const setCoreValues = useCallback((coreId: ConfigurableCoreId, values: Record<string, number> | undefined) => {
    setConfig((prev) => effectiveThresholdConfig({ ...(prev ?? {}), [coreId]: values }));
  }, []);
  return useMemo(() => ({ config, setCoreValues }), [config, setCoreValues]);
}

/** Si ya existe un proveedor superior (p. ej. el de `App`), se reutiliza su estado en lugar de crear otro. */
export const CoreThresholdsProvider: React.FC<{ children: React.ReactNode }> = ({ children }) => {
  const outer = useContext(CoreThresholdsContext);
  const own = useThresholdState();
  return <CoreThresholdsContext.Provider value={outer ?? own}>{children}</CoreThresholdsContext.Provider>;
};

/** Estado compartido si hay proveedor (AnalysisView); si no, un estado local del componente. */
export function useCoreThresholds(): CoreThresholdsState {
  const shared = useContext(CoreThresholdsContext);
  const local = useThresholdState();
  return shared ?? local;
}
