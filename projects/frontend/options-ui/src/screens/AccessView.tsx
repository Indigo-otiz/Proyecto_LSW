import React, { useState } from 'react';
import { useApp } from '../context/AppContext';
import { Button } from '../components/Button';
import { Field } from '../components/Field';
import { Badge } from '../components/Badge';
import { IconClose, IconLock } from '../components/icons';

export const AccessView: React.FC = () => {
  const { datastore, broker, setBroker, traderName, setTraderName, logout } = useApp();
  const [localName, setLocalName] = useState(traderName);
  const [testResult, setTestResult] = useState<string | null>(null);

  const handleSave = (e: React.FormEvent) => {
    e.preventDefault();
    setTraderName(localName);
    setTestResult('Configuración de operador actualizada con éxito.');
  };

  return (
    <div className="max-w-4xl mx-auto space-y-6">
      {/* View Header */}
      <div>
        <span className="text-xs tabular-nums text-ss-brand uppercase tracking-wider">Identidad Bilateral y Almacén</span>
        <h1 className="text-2xl font-bold text-ss-text">Acceso al Workspace</h1>
        <p className="text-sm text-ss-muted mt-1">
          Configuración de almacén de persistencia independiente (PostgreSQL/Supabase vs MongoDB) y cuenta de broker PAPER activa.
        </p>
      </div>

      {testResult ? (
        <div className="p-3.5 rounded bg-ss-brand/10 border border-ss-brand/30 text-xs tabular-nums text-ss-brand flex items-center justify-between">
          <span>{testResult}</span>
          <button onClick={() => setTestResult(null)} className="text-ss-muted hover:text-ss-text" aria-label="Cerrar"><IconClose /></button>
        </div>
      ) : null}

      <div className="grid grid-cols-1 md:grid-cols-2 gap-6">
        {/* Datastore card */}
        <div className="bg-ss-panel border border-ss-border rounded-lg p-5 space-y-4">
          <div className="flex items-center justify-between">
            <h2 className="font-semibold text-ss-text text-sm">Almacén de Persistencia de la Sesión</h2>
            <Badge variant="brand">{datastore === 'POSTGRES_SUPABASE' ? 'SQL / Supabase' : 'NoSQL / MongoDB'}</Badge>
          </div>
          <p className="text-xs text-ss-muted leading-relaxed">
            La persistencia fue seleccionada al inicio de la sesión y queda fijada para garantizar la consistencia contable del libro mayor.
          </p>

          <div className="p-3.5 rounded-lg border border-ss-brand/30 bg-ss-brand/5 space-y-2">
            <div className="flex items-center gap-2 text-xs font-bold text-ss-text tabular-nums">
              <IconLock className="h-3.5 w-3.5" />
              <span>{datastore === 'POSTGRES_SUPABASE' ? 'PostgreSQL / Supabase (seleccionado)' : 'MongoDB (seleccionado)'}</span>
            </div>
            <p className="text-[11px] text-ss-subtle leading-relaxed">
              {datastore === 'POSTGRES_SUPABASE'
                ? 'Destino PostgreSQL/PostgREST configurado por el backend. La selección no acredita disponibilidad ni persistencia de todas las operaciones.'
                : 'Destino MongoDB configurado por el backend. La selección no acredita disponibilidad ni persistencia de todas las operaciones.'}
            </p>
          </div>

          <div className="pt-2">
            <Button variant="outline" size="sm" onClick={logout} className="w-full text-xs">
              Cerrar Sesión para Alternar Almacén
            </Button>
          </div>
        </div>

        {/* Trader session card */}
        <div className="bg-ss-panel border border-ss-border rounded-lg p-5 space-y-4">
          <div className="flex items-center justify-between">
            <h2 className="font-semibold text-ss-text text-sm">Identidad del Trader y Broker</h2>
            <Badge variant="neutral">Académico</Badge>
          </div>
          <p className="text-xs text-ss-muted">
            Identificador del operador para atribución de órdenes paper y cuenta de corretaje activa.
          </p>

          <form onSubmit={handleSave} className="space-y-4 pt-1">
            <Field
              label="Nombre del Trader / Alumno"
              value={localName}
              onChange={(e) => setLocalName(e.target.value)}
              hint="Equipo 7 · Alumno"
            />

            <div className="flex flex-col gap-1.5 w-full">
              <label className="text-xs font-medium text-ss-muted">Cuenta de Broker Activa (Intercambiable)</label>
              <select
                value={broker}
                onChange={(e) => setBroker(e.target.value as any)}
                className="w-full bg-ss-bg border border-ss-border rounded px-3 py-2 text-xs tabular-nums text-ss-text focus:outline-none focus:border-ss-brand"
              >
                <option value="ALPACA_PAPER">Alpaca Paper (Trading REST)</option>
                <option value="WEBULL_PAPER">Webull Paper (OpenAPI AK/SK)</option>
                <option value="IBKR_GATEWAY">Interactive Brokers (TWS Port 4002)</option>
              </select>
            </div>

            <Button type="submit" variant="primary" className="w-full">
              Actualizar Configuración
            </Button>
          </form>
        </div>
      </div>
    </div>
  );
};
