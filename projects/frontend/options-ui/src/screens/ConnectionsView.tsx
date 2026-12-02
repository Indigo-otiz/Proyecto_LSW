import React, { useState } from 'react';
import { useApp } from '../context/AppContext';
import { Button } from '../components/Button';
import { Badge } from '../components/Badge';
import type { MarketDataProviderCode } from '../types';
import { IconClose, IconExternal, IconLock, IconStar } from '../components/icons';

export const ConnectionsView: React.FC = () => {
  const {
    datastore,
    broker,
    setBroker,
    chainProvider,
    setChainProvider,
    quoteProvider,
    setQuoteProvider,
    userProfile,
    addBrokerAccount,
    deleteBrokerAccount,
    clearDefaultBrokerAccounts,
    seedDemoAccounts,
    api,
  } = useApp();

  const [testing, setTesting] = useState(false);
  const [testLog, setTestLog] = useState<string | null>(null);
  const [clearingDefaults, setClearingDefaults] = useState(false);
  const [seedingDemo, setSeedingDemo] = useState(false);

  // Los proveedores y las capacidades son generales en la base activa.
  const [capabilities, setCapabilities] = useState<any[]>([]);
  const [marketProviders, setMarketProviders] = useState<any[]>([]);
  const [marketStatus, setMarketStatus] = useState<'loading' | 'success' | 'empty' | 'error'>('loading');
  const [marketError, setMarketError] = useState<string | null>(null);

  React.useEffect(() => {
    let canceled = false;
    setMarketStatus('loading');
    setMarketError(null);
    setCapabilities([]);
    setMarketProviders([]);
    void Promise.all([api.getMarketCapabilitiesResult(), api.getMarketDataProvidersResult()])
      .then(([caps, providers]) => {
        if (canceled) return;
        if (!caps.success || !providers.success) {
          setMarketStatus('error');
          setMarketError(caps.message || providers.message || 'No se pudo consultar el almacén activo.');
          return;
        }
        setCapabilities(caps.data);
        setMarketProviders(providers.data);
        setMarketStatus(caps.data.length === 0 && providers.data.length === 0 ? 'empty' : 'success');
      })
      .catch(() => {
        if (!canceled) {
          setMarketStatus('error');
          setMarketError('No se pudo conectar con la API.');
        }
      });
    return () => { canceled = true; };
  }, [api, datastore]);

  const [updatingCap, setUpdatingCap] = useState<string | null>(null);
  const [capMsg, setCapMsg] = useState<string | null>(null);

  const handleUpdateCapabilityProvider = async (capability: string, providerCode: string) => {
    setUpdatingCap(capability);
    setCapMsg(null);
    const res = await api.setActiveCapabilityProvider(capability, providerCode);
    if (res.success) {
      setCapabilities((prev) =>
        prev.map((c) => (c.capability === capability ? { ...c, activeProviderCode: providerCode } : c))
      );
      if (capability === 'OPTION_CHAIN') setChainProvider(providerCode as any);
      if (capability === 'QUOTE') setQuoteProvider(providerCode as any);
      setCapMsg(`${capability} actualizado a ${providerCode} en ${datastore === 'POSTGRES_SUPABASE' ? 'PostgreSQL' : 'MongoDB'}. Política estricta: Sin fallback silencioso.`);
    } else {
      setCapMsg(`Error: ${res.message}`);
    }
    setUpdatingCap(null);
  };

  // Configuración de credenciales de proveedores generales de mercado (D05)
  const [editingProvider, setEditingProvider] = useState<any | null>(null);
  const [provApiKey, setProvApiKey] = useState('');
  const [provSecretKey, setProvSecretKey] = useState('');
  const [provBaseUrl, setProvBaseUrl] = useState('');
  const [provContact, setProvContact] = useState('');
  const [provSaving, setProvSaving] = useState(false);
  const [provMsg, setProvMsg] = useState<{ type: 'success' | 'error'; text: string } | null>(null);

  const handleOpenEditProvider = (provider: any) => {
    setEditingProvider(provider);
    setProvApiKey('');
    setProvSecretKey('');
    setProvBaseUrl('');
    setProvContact('');
    setProvMsg(null);
  };

  const handleSaveProviderCredentials = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!editingProvider) return;
    setProvSaving(true);
    setProvMsg(null);
    const payload: Record<string, any> = {};
    if (provApiKey.trim()) payload.apiKey = provApiKey.trim();
    if (provSecretKey.trim()) payload.secretKey = provSecretKey.trim();
    if (provBaseUrl.trim()) payload.baseUrl = provBaseUrl.trim();
    if (provContact.trim()) payload.contact = provContact.trim();

    const res = await api.updateProviderCredentials(editingProvider.code, payload);
    if (res.success) {
      const msg = editingProvider.code === 'SEC_EDGAR'
        ? (res.contactStatus === 'OPERATOR_APPROVED'
          ? `Contacto institucional acreditado mediante designación del equipo (${datastore === 'POSTGRES_SUPABASE' ? 'PostgreSQL' : 'MongoDB'}).`
          : `Contacto guardado como declarado (no acreditado). Tráfico con la SEC permanece deshabilitado (${datastore === 'POSTGRES_SUPABASE' ? 'PostgreSQL' : 'MongoDB'}).`)
        : (res.verified
          ? `Credenciales de ${editingProvider.code} validadas en vivo y guardadas en la base de datos activa (${datastore === 'POSTGRES_SUPABASE' ? 'PostgreSQL' : 'MongoDB'}).`
          : `Configuración de ${editingProvider.code} guardada en la base de datos activa (${datastore === 'POSTGRES_SUPABASE' ? 'PostgreSQL' : 'MongoDB'}).`);
      setProvMsg({
        type: 'success',
        text: msg,
      });
      setProvApiKey('');
      setProvSecretKey('');
      setProvBaseUrl('');
      setProvContact('');
      setTimeout(() => {
        setEditingProvider(null);
        setProvMsg(null);
      }, 1500);
    } else {
      const tag = res.reasonCode ? ` [${res.reasonCode}]` : '';
      setProvMsg({ type: 'error', text: `Validación rechazada${tag}: ${res.message}` });
    }
    setProvSaving(false);
  };

  // New account form state
  const [showAddForm, setShowAddForm] = useState(false);
  const [newBroker, setNewBroker] = useState<'ALPACA_PAPER' | 'WEBULL_PAPER' | 'IBKR_TWS' | 'IBKR_GATEWAY'>('ALPACA_PAPER');
  const [newAlias, setNewAlias] = useState('');
  const [newAccNumber, setNewAccNumber] = useState('');
  const [newApiKey, setNewApiKey] = useState('');
  const [newSecretKey, setNewSecretKey] = useState('');
  const [newCashUSD, setNewCashUSD] = useState('');
  const [formMsg, setFormMsg] = useState<{ type: 'success' | 'error'; text: string } | null>(null);
  const [savingAccount, setSavingAccount] = useState(false);
  const [detectingAlpaca, setDetectingAlpaca] = useState(false);
  const [detectingWebull, setDetectingWebull] = useState(false);
  const [detectingIbkr, setDetectingIbkr] = useState(false);

  const handleDetectAlpaca = async () => {
    const key = newApiKey.trim();
    const secret = newSecretKey.trim();

    if (!key || !secret) {
      setFormMsg({ type: 'error', text: 'Ingresa primero tu API Key y Secret Key de Alpaca para detectar tu saldo automáticamente.' });
      return;
    }

    if (key.startsWith('AK')) {
      setFormMsg({
        type: 'error',
        text: 'Tu API Key comienza con "AK", lo que indica que es una llave de Live Trading (dinero real). Para Alpaca Paper, cambia en tu panel de Alpaca a modo "Paper Trading" y genera una nueva llave allí (debe comenzar con "PK").',
      });
      return;
    }

    setDetectingAlpaca(true);
    setFormMsg(null);
    try {
      const res = await fetch('https://paper-api.alpaca.markets/v2/account', {
        headers: {
          'APCA-API-KEY-ID': key,
          'APCA-API-SECRET-KEY': secret,
        },
      });
      if (res.ok) {
        const data = (await res.json()) as any;
        const cash = parseFloat(data.cash);
        if (Number.isFinite(cash)) setNewCashUSD(cash.toFixed(2));
        if (data.account_number) setNewAccNumber(data.account_number);
        setFormMsg({
          type: 'success',
          text: `Datos de Alpaca detectados: Saldo ${Number.isFinite(cash) ? `$${cash.toLocaleString()} USD` : 'no informado por el broker'} · Cuenta: ${data.account_number ?? 'no informada'}`,
        });
      } else {
        const err = await res.text().catch(() => '');
        setFormMsg({ type: 'error', text: `Alpaca rechazó las llaves (HTTP ${res.status}): ${err || 'Credenciales inválidas'}` });
      }
    } catch (e: any) {
      setFormMsg({ type: 'error', text: `Error consultando Alpaca: ${e.message}` });
    } finally {
      setDetectingAlpaca(false);
    }
  };

  const handleDetectWebull = async () => {
    const key = newApiKey.trim();
    const secret = newSecretKey.trim();
    if (!key || !secret) {
      setFormMsg({ type: 'error', text: 'Ingresa tu App Key y App Secret para validar contra Webull OpenAPI Sandbox.' });
      return;
    }
    setDetectingWebull(true);
    setFormMsg(null);
    try {
      const res = await api.detectWebullAccount(key, secret);
      if (res.success && res.data) {
        // Solo lo que informó el servidor: sin saldo ni número de cuenta de respaldo inventados.
        const cash = Number(res.data.totalCashUSD);
        const hasCash = res.data.totalCashUSD !== undefined && res.data.totalCashUSD !== null && Number.isFinite(cash);
        if (hasCash) setNewCashUSD(String(cash));
        if (res.data.accountNumber) setNewAccNumber(res.data.accountNumber);
        setFormMsg({
          type: 'success',
          text: `Webull OpenAPI Sandbox validado. Saldo: ${hasCash ? `$${cash.toLocaleString()} USD` : 'no informado por el broker'} · Cuenta: ${res.data.accountNumber ?? 'no informada'}`,
        });
      } else {
        setFormMsg({ type: 'error', text: res.message || 'Credenciales rechazadas por Webull Sandbox' });
      }
    } catch (e: any) {
      setFormMsg({ type: 'error', text: `Error consultando Webull Sandbox: ${e.message}` });
    } finally {
      setDetectingWebull(false);
    }
  };

  const handleDetectIbkr = async () => {
    setDetectingIbkr(true);
    setFormMsg(null);
    try {
      const channel = newBroker === 'IBKR_GATEWAY' ? 'GATEWAY' : 'TWS';
      const hostPort = newApiKey.trim();
      let host = '127.0.0.1';
      let port = 7497;
      let gatewayUrl: string | undefined = undefined;

      if (channel === 'GATEWAY') {
        gatewayUrl = hostPort.startsWith('http') ? hostPort : 'http://localhost:5000';
      } else if (hostPort) {
        if (hostPort.includes(':')) {
          const parts = hostPort.split(':');
          host = parts[0] || '127.0.0.1';
          port = parseInt(parts[1], 10) || 7497;
        } else {
          host = hostPort;
        }
      }

      const res = await api.detectIbkrAccount({
        channel,
        accountNumber: newAccNumber.trim() || undefined,
        host,
        port,
        gatewayUrl,
        apiKey: newApiKey.trim() || undefined,
        secretKey: newSecretKey.trim() || undefined,
      });

      if (res.success && res.data) {
        const cash = Number(res.data.totalCashUSD);
        const hasCash = res.data.totalCashUSD !== undefined && res.data.totalCashUSD !== null && Number.isFinite(cash);
        if (hasCash) setNewCashUSD(String(cash));
        if (res.data.accountNumber) setNewAccNumber(res.data.accountNumber);
        setFormMsg({
          type: 'success',
          text: `IBKR ${channel} sincronizado exitosamente. Saldo: ${hasCash ? `$${cash.toLocaleString()} USD` : 'no informado por el broker'} · Cuenta: ${res.data.accountNumber ?? 'no informada'}`,
        });
      } else {
        const guidance = channel === 'TWS'
          ? 'Verifica que Trader Workstation (TWS) esté abierto y con API Socket activado en puerto 7497 (File → Global Configuration → API → Settings).'
          : 'Verifica que el Gateway esté ejecutándose en localhost:5000 y hayas iniciado sesión en https://localhost:5000.';
        setFormMsg({
          type: 'error',
          text: `${res.message}. ${guidance}`,
        });
      }
    } catch (e: any) {
      setFormMsg({ type: 'error', text: `Error consultando IBKR: ${e.message}` });
    } finally {
      setDetectingIbkr(false);
    }
  };

  const handleSeedDemo = async () => {
    setSeedingDemo(true);
    try {
      const res = await seedDemoAccounts();
      if (res.success) {
        setCapMsg(res.message);
      } else {
        setCapMsg(`Error: ${res.message}`);
      }
    } catch (e: any) {
      setCapMsg(`Error: ${e.message}`);
    } finally {
      setSeedingDemo(false);
    }
  };

  React.useEffect(() => {
    if (newBroker === 'ALPACA_PAPER' && newApiKey.trim().length >= 15 && newSecretKey.trim().length >= 20) {
      const timer = setTimeout(() => {
        handleDetectAlpaca();
      }, 600);
      return () => clearTimeout(timer);
    }
  }, [newApiKey, newSecretKey, newBroker]);

  const handleAddAccount = async (e: React.FormEvent) => {
    e.preventDefault();
    setSavingAccount(true);
    setFormMsg(null);

    const res = await addBrokerAccount({
      broker: newBroker,
      accountNumber: newAccNumber.trim(),
      alias: newAlias.trim() || `${newBroker} Paper`,
      apiKey: newApiKey.trim() || undefined,
      secretKey: newSecretKey.trim() || undefined,
      totalCashUSD: parseFloat(newCashUSD) || 0,
    });

    if (res.success) {
      setFormMsg({ type: 'success', text: '¡Cuenta asociada y persistida exitosamente en tu base de datos!' });
      setNewAlias('');
      setNewAccNumber('');
      setNewApiKey('');
      setNewSecretKey('');
      setTimeout(() => setShowAddForm(false), 1500);
    } else {
      setFormMsg({ type: 'error', text: res.message });
    }
    setSavingAccount(false);
  };

  const handleTestAll = async () => {
    setTesting(true);
    setTestLog('Consultando configuración real en la base activa...');
    const [caps, providers] = await Promise.all([
      api.getMarketCapabilitiesResult(),
      api.getMarketDataProvidersResult(),
    ]);
    if (!caps.success || !providers.success) {
      setTestLog('La configuración de mercado no pudo consultarse: ' +
        (caps.message || providers.message || 'Error de la API'));
    } else {
      setTestLog([
        `Base solicitada: ${datastore}`,
        `Capacidades registradas: ${caps.data.length}`,
        `Proveedores generales registrados: ${providers.data.length}`,
        'Consulta de configuración completada.',
        'No se verificaron conectividad ni credenciales de brokers externos.',
      ].join('\n'));
    }
    setTesting(false);
  };

  return (
    <div className="max-w-5xl mx-auto space-y-6">
      {/* Header */}
      <div className="flex flex-wrap items-center justify-between gap-4">
        <div>
          <span className="text-xs tabular-nums text-ss-brand uppercase tracking-wider">Infraestructura y Adaptadores</span>
          <h1 className="text-2xl font-bold text-ss-text">Conectividad de Brokers y Almacenes</h1>
          <p className="text-sm text-ss-muted mt-0.5">
            Configuración general de mercado por almacén y cuentas PAPER asociadas a cada usuario.
          </p>
        </div>

        <Button variant="outline" onClick={handleTestAll} isLoading={testing}>
          Verificar configuración de mercado
        </Button>
      </div>

      {testLog ? (
        <pre className="p-4 rounded bg-ss-raised/60 border border-ss-border text-xs tabular-nums text-ss-text whitespace-pre-wrap">
          {testLog}
        </pre>
      ) : null}

      {/* Datastores Grid */}
      <div>
        <h2 className="text-sm font-semibold text-ss-text mb-3">Almacenes de Persistencia Independientes (Sin Tercer Servicio)</h2>
        <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
          {/* PostgreSQL Card */}
          <div className="bg-ss-panel border border-ss-border rounded-lg p-5 space-y-3">
            <div className="flex items-center justify-between">
              <div>
                <h3 className="font-bold text-ss-text text-sm">PostgreSQL / Supabase</h3>
                <p className="text-[11px] text-ss-subtle tabular-nums">Motor Relacional Transaccional</p>
              </div>
              <Badge variant={datastore === 'POSTGRES_SUPABASE' ? 'brand' : 'neutral'} size="sm">
                {datastore === 'POSTGRES_SUPABASE' ? 'SESIÓN ACTIVA' : 'DISPONIBLE'}
              </Badge>
            </div>
            <div className="text-xs tabular-nums text-ss-muted space-y-1 bg-ss-bg p-3 rounded border border-ss-border/60">
              <p>Host: Supabase Cloud / Pooler Port 5432</p>
              <p>Tablas: users, broker_accounts, order_intents, cash_ledger</p>
              <p>Consistencia: Doble entrada estricta y llaves foráneas</p>
            </div>
            <div className="text-[11px] tabular-nums text-ss-subtle flex items-center gap-1.5 pt-1">
              <IconLock className="h-3 w-3" />
              <span>{datastore === 'POSTGRES_SUPABASE' ? 'Almacén fijado para esta sesión contable' : 'Cerrar sesión para alternar almacén'}</span>
            </div>
          </div>

          {/* MongoDB Card */}
          <div className="bg-ss-panel border border-ss-border rounded-lg p-5 space-y-3">
            <div className="flex items-center justify-between">
              <div>
                <h3 className="font-bold text-ss-text text-sm">MongoDB Atlas</h3>
                <p className="text-[11px] text-ss-subtle tabular-nums">Motor Documental Independiente</p>
              </div>
              <Badge variant={datastore === 'MONGODB' ? 'brand' : 'neutral'} size="sm">
                {datastore === 'MONGODB' ? 'SESIÓN ACTIVA' : 'DISPONIBLE'}
              </Badge>
            </div>
            <div className="text-xs tabular-nums text-ss-muted space-y-1 bg-ss-bg p-3 rounded border border-ss-border/60">
              <p>Host: MongoDB Atlas Cluster</p>
              <p>Colecciones: users, brokerAccounts, orderIntents, simulationRuns</p>
              <p>Consistencia: Inmutabilidad por agregados y hashes de versión</p>
            </div>
            <div className="text-[11px] tabular-nums text-ss-subtle flex items-center gap-1.5 pt-1">
              <IconLock className="h-3 w-3" />
              <span>{datastore === 'MONGODB' ? 'Almacén fijado para esta sesión contable' : 'Cerrar sesión para alternar almacén'}</span>
            </div>
          </div>
        </div>
      </div>

      {/* NEW SECTION: Catálogo de Proveedores de Datos de Mercado (D05) */}
      <div className="bg-ss-panel border border-ss-border rounded-lg p-5 space-y-5">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div>
            <div className="flex items-center gap-2">
              <h2 className="text-sm font-semibold text-ss-text">Catálogo de Proveedores de Datos de Mercado</h2>
              <Badge variant="brand" size="sm">Sin Fallback Silencioso</Badge>
            </div>
            <p className="text-xs text-ss-muted mt-0.5">
              Configura de forma independiente la fuente activa para cadenas de opciones y cotizaciones spot. Si una fuente falla, se notifica explícitamente sin conmutar de forma inadvertida.
            </p>
          </div>
        </div>

        {capMsg && (
          <div className="p-3 rounded bg-ss-brand/10 border border-ss-brand/30 text-xs tabular-nums text-ss-brand flex items-center justify-between">
            <span>{capMsg}</span>
            <button onClick={() => setCapMsg(null)} className="text-ss-muted hover:text-ss-text" aria-label="Cerrar"><IconClose /></button>
          </div>
        )}

        {marketStatus === 'loading' && (
          <p role="status" className="text-xs text-ss-muted">Cargando configuración desde la base activa...</p>
        )}
        {marketStatus === 'error' && (
          <p role="alert" className="text-xs text-ss-error">No se pudo cargar la configuración: {marketError}</p>
        )}
        {marketStatus === 'empty' && (
          <p className="text-xs text-ss-muted">No hay proveedores ni capacidades configurados en esta base.</p>
        )}

        {/* 6 Capabilities Configuration Grid (D05: Proveedor activo por categoría) */}
        <div className="border border-ss-border/60 rounded-md overflow-hidden text-xs">
          <table className="w-full text-left tabular-nums">
            <thead className="bg-ss-bg text-ss-subtle border-b border-ss-border/60 text-[11px]">
              <tr>
                <th className="p-2.5">Categoría de Datos</th>
                <th className="p-2.5">Capacidad Técnica</th>
                <th className="p-2.5">Proveedor Activo en BD</th>
                <th className="p-2.5">Cambiar Proveedor Activo</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-ss-border/40">
              {capabilities.map((cap: any) => (
                <tr key={cap.capability} className="hover:bg-ss-raised/30">
                  <td className="p-2.5 font-bold text-ss-text">{cap.categoryName}</td>
                  <td className="p-2.5 text-ss-subtle">{cap.capability}</td>
                  <td className="p-2.5">
                    <Badge variant={cap.activeProviderCode === 'ALPACA' ? 'brand' : cap.activeProviderCode === 'WEBULL' ? 'call' : 'neutral'} size="sm">
                      {cap.activeProviderCode || 'No configurado'}
                    </Badge>
                  </td>
                  <td className="p-2.5">
                    <select
                      value={cap.activeProviderCode}
                      disabled={updatingCap === cap.capability}
                      onChange={(e: React.ChangeEvent<HTMLSelectElement>) => handleUpdateCapabilityProvider(cap.capability, e.target.value)}
                      className="bg-ss-bg border border-ss-border text-xs rounded px-2 py-1 tabular-nums text-ss-text focus:outline-none focus:border-ss-brand"
                    >
                      {!cap.activeProviderCode && <option value="" disabled>No configurado</option>}
                      {cap.supportedProviders.map((sp: any) => (
                        <option key={sp.code} value={sp.code}>
                          {sp.displayName} ({sp.code})
                        </option>
                      ))}
                    </select>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>

        {/* Proveedores generales registrados en la base activa: no son cuentas de usuario. */}
        <div className="border border-ss-border/60 rounded-md overflow-hidden text-xs">
          <table className="w-full text-left tabular-nums">
            <thead className="bg-ss-bg text-ss-subtle border-b border-ss-border/60 text-[11px]">
              <tr>
                <th className="p-2.5">Proveedor general</th>
                <th className="p-2.5">Capacidades registradas</th>
                <th className="p-2.5">Adaptador</th>
                <th className="p-2.5">Configuración</th>
                <th className="p-2.5">Credenciales BD</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-ss-border/40">
              {marketProviders.map((provider: any) => (
                <tr key={provider.code}>
                  <td className="p-2.5 font-bold text-ss-text">{provider.displayName}</td>
                  <td className="p-2.5 text-ss-muted">
                    {Array.isArray(provider.capabilities) ? provider.capabilities.join(', ') : '—'}
                  </td>
                  <td className="p-2.5 text-ss-muted">{provider.adapterKey || 'Sin adaptador declarado'}</td>
                  <td className="p-2.5">
                    <Badge variant={provider.enabled ? 'brand' : 'neutral'} size="sm">
                      {provider.enabled ? 'HABILITADO' : 'DESHABILITADO'}
                    </Badge>
                  </td>
                  <td className="p-2.5">
                    <Button
                      variant="outline"
                      size="sm"
                      onClick={() => handleOpenEditProvider(provider)}
                      className="text-[11px] py-1 px-2.5 tabular-nums"
                    >
                      Configurar
                    </Button>
                  </td>
                </tr>
              ))}
              {marketStatus !== 'loading' && marketProviders.length === 0 && (
                <tr><td colSpan={5} className="p-3 text-ss-muted">
                  Sin registros de proveedores generales en la base seleccionada.
                </td></tr>
              )}
            </tbody>
          </table>
          <p className="p-2 text-[11px] text-ss-muted">
            Estado de configuración en BD; no acredita conexión con las APIs externas.
          </p>
        </div>

        {/* Modal/Formulario de configuración de credenciales del proveedor seleccionado */}
        {editingProvider && (
          <form onSubmit={handleSaveProviderCredentials} className="bg-ss-panel border border-ss-brand/40 rounded-lg p-5 space-y-4 shadow-xl">
            <div className="flex items-center justify-between border-b border-ss-border pb-3">
              <div>
                <h3 className="text-xs font-bold tabular-nums text-ss-brand uppercase">
                  Configurar Credenciales en BD: {editingProvider.displayName} ({editingProvider.code})
                </h3>
                <p className="text-[11px] text-ss-muted mt-0.5">
                  Las claves se almacenan directamente en la base de datos seleccionada ({datastore === 'POSTGRES_SUPABASE' ? 'PostgreSQL' : 'MongoDB'}). Ninguna clave se almacena en variables de entorno.
                </p>
              </div>
              <button
                type="button"
                onClick={() => setEditingProvider(null)}
                className="text-ss-muted hover:text-ss-text text-sm"
                aria-label="Cerrar"
              >
                <IconClose />
              </button>
            </div>

            {provMsg && (
              <div className={`p-2.5 rounded text-xs tabular-nums ${provMsg.type === 'success' ? 'bg-ss-brand/10 text-ss-brand border border-ss-brand/30' : 'bg-ss-error/10 text-ss-error border border-ss-error/30'}`}>
                {provMsg.text}
              </div>
            )}

            {editingProvider.code === 'SEC_EDGAR' ? (
              <div className="space-y-3">
                <div className="p-3 rounded bg-ss-raised border border-ss-border text-xs text-ss-muted leading-relaxed">
                  <p className="font-semibold text-ss-brand">Acceso Público sin API Key</p>
                  <p className="mt-1">
                    La SEC exige identificar al solicitante en el User-Agent con un contacto real autorizado (ej. <code className="text-ss-brand">AdminContact@tuempresa.com</code>). Queda prohibido emitir tráfico de red con identificadores ficticios.
                  </p>
                </div>
                <div>
                  <label className="block text-[11px] tabular-nums text-ss-muted mb-1">Contacto Autorizado (Email / Nombre)</label>
                  <input
                    type="text"
                    value={provContact}
                    onChange={(e) => setProvContact(e.target.value)}
                    placeholder="AdminContact@tuempresa.com"
                    className="w-full bg-ss-bg border border-ss-border rounded px-3 py-1.5 text-xs tabular-nums text-ss-text focus:outline-none focus:border-ss-brand"
                  />
                </div>
                <div className="rounded border border-ss-border/60 bg-ss-panel/40 p-2.5 text-[11px] tabular-nums text-ss-muted leading-relaxed">
                  <span className="font-semibold text-ss-text">Aviso de designación de operador:</span> Conforme a las directrices de acceso institucional de la SEC, el registro de contacto vía UI/API se almacena en estado «declarado, no acreditado». El tráfico de red real permanece bloqueado hasta que el equipo designe formalmente el contacto en el servidor.
                </div>
              </div>
            ) : (
              <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
                <div>
                  <label className="block text-[11px] tabular-nums text-ss-muted mb-1">
                    {editingProvider.code === 'WEBULL' ? 'App Key' : 'API Key'}
                  </label>
                  <input
                    type="password"
                    value={provApiKey}
                    onChange={(e) => setProvApiKey(e.target.value)}
                    placeholder="••••••••••••••••"
                    className="w-full bg-ss-bg border border-ss-border rounded px-3 py-1.5 text-xs tabular-nums text-ss-text focus:outline-none focus:border-ss-brand"
                  />
                </div>

                {(editingProvider.code === 'ALPACA' || editingProvider.code === 'WEBULL') && (
                  <div>
                    <label className="block text-[11px] tabular-nums text-ss-muted mb-1">
                      {editingProvider.code === 'WEBULL' ? 'App Secret' : 'Secret Key'}
                    </label>
                    <input
                      type="password"
                      value={provSecretKey}
                      onChange={(e) => setProvSecretKey(e.target.value)}
                      placeholder="••••••••••••••••"
                      className="w-full bg-ss-bg border border-ss-border rounded px-3 py-1.5 text-xs tabular-nums text-ss-text focus:outline-none focus:border-ss-brand"
                    />
                  </div>
                )}

                <div className="md:col-span-2">
                  <label className="block text-[11px] tabular-nums text-ss-muted mb-1">Base URL (Opcional)</label>
                  <input
                    type="text"
                    value={provBaseUrl}
                    onChange={(e) => setProvBaseUrl(e.target.value)}
                    placeholder={editingProvider.code === 'ALPACA' ? 'https://data.alpaca.markets' : editingProvider.code === 'FINNHUB' ? 'https://finnhub.io/api/v1' : 'https://...'}
                    className="w-full bg-ss-bg border border-ss-border rounded px-3 py-1.5 text-xs tabular-nums text-ss-text focus:outline-none focus:border-ss-brand"
                  />
                </div>
              </div>
            )}

            <div className="flex items-center justify-end gap-3 pt-2">
              <Button
                type="button"
                variant="outline"
                size="sm"
                onClick={() => setEditingProvider(null)}
              >
                Cancelar
              </Button>
              <Button
                type="submit"
                size="sm"
                isLoading={provSaving}
              >
                Guardar en Base Activa
              </Button>
            </div>
          </form>
        )}
      </div>

      {/* Brokers Grid & Account Management */}
      <div className="space-y-4">
        <div className="flex items-center justify-between">
          <div>
            <h2 className="text-sm font-semibold text-ss-text">Tus Cuentas de Corretaje PAPER Asociadas</h2>
            <p className="text-xs text-ss-muted mt-0.5">
              Cuentas vinculadas a tu perfil de usuario en la BD activa. Puedes tener múltiples cuentas del mismo broker o brokers distintos.
            </p>
          </div>
          <div className="flex items-center gap-2">
            <Button
              variant="outline"
              size="sm"
              disabled={clearingDefaults}
              onClick={async () => {
                if (confirm('¿Eliminar las cuentas demo que cargaste con «Cargar Cuentas Demo» (solo las de este usuario y sin credenciales guardadas)? Cualquier otra cuenta se conserva.')) {
                  setClearingDefaults(true);
                  const res = await clearDefaultBrokerAccounts();
                  setFormMsg({ type: res.success ? 'success' : 'error', text: res.message });
                  setClearingDefaults(false);
                }
              }}
              className="text-xs border-ss-error/30 text-ss-error hover:bg-ss-error/10"
              title="Elimina las cuentas sintéticas iniciales para dejar únicamente tus cuentas reales vinculadas"
            >
              {clearingDefaults ? 'Limpiando...' : 'Limpiar Cuentas Demo'}
            </Button>
            <Button
              variant="outline"
              size="sm"
              onClick={handleSeedDemo}
              disabled={seedingDemo}
              className="text-xs border-ss-brand/40 text-ss-brand hover:bg-ss-brand/10 tabular-nums"
              title="Carga las 3 cuentas demo de prueba (Alpaca, Webull, IBKR) para explorar sin ingresar credenciales"
            >
              {seedingDemo ? 'Cargando...' : 'Cargar Cuentas Demo'}
            </Button>
            <Button
              variant="outline"
              size="sm"
              onClick={() => setShowAddForm(!showAddForm)}
            >
              {showAddForm ? 'Cancelar' : '+ Vincular Otra Cuenta'}
            </Button>
          </div>
        </div>

        {/* Add Account Modal/Form */}
        {showAddForm && (
          <form onSubmit={handleAddAccount} className="bg-ss-panel border border-ss-brand/40 rounded-lg p-5 space-y-4 shadow-xl">
            <div className="flex items-center justify-between border-b border-ss-border pb-3">
              <h3 className="text-xs font-bold tabular-nums text-ss-brand uppercase">Vincular Nueva Cuenta de Broker (PAPER)</h3>
              <span className="text-[10px] text-ss-subtle">Las credenciales se cifran en tu base de datos</span>
            </div>

            {formMsg && (
              <div className={`p-2.5 rounded text-xs tabular-nums ${formMsg.type === 'success' ? 'bg-ss-brand/10 text-ss-brand border border-ss-brand/30' : 'bg-ss-error/10 text-ss-error border border-ss-error/30'}`}>
                {formMsg.text}
              </div>
            )}

            {newBroker === 'IBKR_TWS' && (
              <div className="p-3.5 rounded bg-ss-raised border border-ss-brand/40 text-xs tabular-nums space-y-2 animate-in fade-in duration-150">
                <span className="font-semibold text-ss-brand flex items-center gap-1.5">
                  Interactive Brokers: Trader Workstation (TWS) Local
                </span>
                <p className="text-[11px] text-ss-muted leading-relaxed">
                  <strong>Conexión nativa de escritorio vía socket:</strong> SIXSEVEN se comunica directamente con tu instancia de TWS / IB Gateway mediante el worker Python en el puerto <code className="text-ss-brand">7497</code> (o 4002).
                </p>
                <div className="p-2 rounded bg-ss-bg border border-ss-border text-[11px] text-ss-text space-y-1">
                  <div className="font-semibold text-ss-brand">Configuración en tu TWS de escritorio:</div>
                  <p className="text-ss-subtle">
                    En TWS ve a <em>File → Global Configuration → API → Settings</em> y activa:
                    <br />· <strong>Enable ActiveX and Socket Clients</strong>
                    <br />· <strong>Socket port: 7497</strong> (Paper)
                    <br />Solo ingresa tu número de cuenta Paper real (ej. <code className="text-ss-brand">DU...</code>) abajo; no necesitas API Keys ni contraseñas.
                  </p>
                </div>
              </div>
            )}

            {newBroker === 'IBKR_GATEWAY' && (
              <div className="p-3.5 rounded bg-ss-raised border border-ss-brand/40 text-xs tabular-nums space-y-2 animate-in fade-in duration-150">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <span className="font-semibold text-ss-brand flex items-center gap-1.5">
                    Gateway Oficial Client Portal de Interactive Brokers
                  </span>
                  <div className="flex items-center gap-2">
                    <a
                      href="http://localhost:5000"
                      target="_blank"
                      rel="noreferrer"
                      className="inline-flex items-center gap-1 px-2.5 py-1 rounded bg-ss-brand/20 border border-ss-brand text-ss-brand hover:bg-ss-brand/30 transition-colors font-semibold text-[11px]"
                    >
                      Abrir Gateway Local (http://localhost:5000)<IconExternal className="h-3 w-3" /><span className="sr-only"> (se abre en otra pestaña)</span>
                    </a>
                    <a
                      href="https://sixseven-ibkr-gateway.onrender.com"
                      target="_blank"
                      rel="noreferrer"
                      className="inline-flex items-center gap-1 px-2.5 py-1 rounded bg-ss-surface border border-ss-border text-ss-muted hover:text-ss-text hover:bg-ss-raised transition-colors text-[11px]"
                    >
                      Gateway Nube<IconExternal className="h-3 w-3" /><span className="sr-only"> (se abre en otra pestaña)</span>
                    </a>
                  </div>
                </div>
                <p className="text-[11px] text-ss-muted leading-relaxed">
                  <strong>Conexión Directa a Cuenta Paper de IBKR:</strong> Debido a que Interactive Brokers bloquea CORS e inicios de sesión desde dominios web externos en la nube, la forma recomendada para autenticar tu cuenta es ejecutar el Gateway localmente en tu PC.
                </p>
                <div className="p-2 rounded bg-ss-bg border border-ss-border text-[11px] text-ss-text space-y-1">
                  <div className="font-semibold text-ss-brand">Lanzador 1-Clic en tu PC:</div>
                  <p className="text-ss-subtle">
                    Ejecuta el archivo <code className="text-ss-brand">scripts/iniciar-ibkr-gateway.bat</code> en la carpeta del proyecto. Abre el enlace en una <strong>Ventana de Incógnito / Privada</strong> para evitar que extensiones del navegador (como Weava Highlighter) provoquen errores de <code className="text-ss-brand">attachShadow</code> en la interfaz de login de IBKR.
                  </p>
                </div>
              </div>
            )}

            <div className="grid grid-cols-1 md:grid-cols-3 gap-3">
              <div>
                <label className="block text-xs font-medium text-ss-muted mb-1">Proveedor de Broker</label>
                <select
                  value={newBroker}
                  onChange={(e: React.ChangeEvent<HTMLSelectElement>) => setNewBroker(e.target.value as any)}
                  className="w-full px-2.5 py-1.5 bg-ss-bg border border-ss-border rounded text-xs text-ss-text tabular-nums focus:border-ss-brand"
                >
                  <option value="ALPACA_PAPER">Alpaca Securities (Paper REST)</option>
                  <option value="WEBULL_PAPER">Webull Financial (Paper OpenAPI)</option>
                  <option value="IBKR_TWS">Interactive Brokers (TWS Desktop Socket - Puerto 7497)</option>
                  <option value="IBKR_GATEWAY">Interactive Brokers (Client Portal Gateway - Puerto 5000)</option>
                </select>
              </div>

              <div>
                <label className="block text-xs font-medium text-ss-muted mb-1">Alias de la Cuenta</label>
                <input
                  type="text"
                  placeholder="ej. Alpaca Wheel Strategy"
                  value={newAlias}
                  onChange={(e: React.ChangeEvent<HTMLInputElement>) => setNewAlias(e.target.value)}
                  className="w-full px-2.5 py-1.5 bg-ss-bg border border-ss-border rounded text-xs text-ss-text tabular-nums focus:border-ss-brand"
                  required
                />
              </div>

              <div>
                <label className="block text-xs font-medium text-ss-muted mb-1">
                  {newBroker === 'ALPACA_PAPER'
                    ? 'Número / ID de Cuenta (Autodetectado de Alpaca)'
                    : newBroker === 'WEBULL_PAPER'
                    ? 'Número de Cuenta (Autodetectado de Webull)'
                    : 'Número de Cuenta Paper IBKR (ej. DU1234567)'}
                </label>
                <input
                  type="text"
                  placeholder={
                    newBroker === 'ALPACA_PAPER'
                      ? 'Se autocompleta con tus llaves (ej. PA3...)'
                      : newBroker === 'WEBULL_PAPER'
                      ? 'Se autocompleta con App Key (ej. WB-SANDBOX-...)'
                      : 'ej. DU1234567'
                  }
                  value={newAccNumber}
                  onChange={(e: React.ChangeEvent<HTMLInputElement>) => setNewAccNumber(e.target.value)}
                  className="w-full px-2.5 py-1.5 bg-ss-bg border border-ss-border rounded text-xs text-ss-text tabular-nums focus:border-ss-brand"
                  required={newBroker === 'IBKR_GATEWAY'}
                />
              </div>

              <div>
                <label className="block text-xs font-medium text-ss-muted mb-1">
                  {newBroker === 'ALPACA_PAPER'
                    ? 'API Key ID (Paper: empieza con PK...)'
                    : newBroker === 'WEBULL_PAPER'
                    ? 'Webull App Key'
                    : 'Host / URL Gateway (o "SANDBOX")'}
                </label>
                <input
                  type="text"
                  placeholder={
                    newBroker === 'ALPACA_PAPER'
                      ? 'PK...'
                      : newBroker === 'WEBULL_PAPER'
                      ? 'ej. 1009819148593139712'
                      : 'SANDBOX o https://127.0.0.1:5000/v1/api'
                  }
                  value={newApiKey}
                  onChange={(e: React.ChangeEvent<HTMLInputElement>) => setNewApiKey(e.target.value)}
                  className="w-full px-2.5 py-1.5 bg-ss-bg border border-ss-border rounded text-xs text-ss-text tabular-nums focus:border-ss-brand"
                />
              </div>

              <div>
                <label className="block text-xs font-medium text-ss-muted mb-1">
                  {newBroker === 'ALPACA_PAPER'
                    ? 'Secret Key (40 caracteres)'
                    : newBroker === 'WEBULL_PAPER'
                    ? 'Webull App Secret'
                    : 'Token / Clave (Opcional en Sandbox)'}
                </label>
                <input
                  type="password"
                  placeholder="••••••••••••"
                  value={newSecretKey}
                  onChange={(e: React.ChangeEvent<HTMLInputElement>) => setNewSecretKey(e.target.value)}
                  className="w-full px-2.5 py-1.5 bg-ss-bg border border-ss-border rounded text-xs text-ss-text tabular-nums focus:border-ss-brand"
                />
              </div>

              <div>
                <div className="flex items-center justify-between mb-1">
                  <label className="block text-xs font-medium text-ss-muted">
                    {newBroker === 'ALPACA_PAPER' || newBroker === 'WEBULL_PAPER' || newBroker === 'IBKR_TWS' || newBroker === 'IBKR_GATEWAY'
                      ? 'Saldo Real Detectado Automáticamente'
                      : 'Saldo Paper Inicial (USD)'}
                  </label>
                  {newBroker === 'ALPACA_PAPER' && (
                    <button
                      type="button"
                      onClick={handleDetectAlpaca}
                      disabled={detectingAlpaca || !newApiKey || !newSecretKey}
                      className="text-[11px] text-ss-brand hover:underline flex items-center gap-1 disabled:opacity-50 disabled:no-underline font-semibold"
                    >
                      {detectingAlpaca ? 'Consultando...' : 'Sincronizar Saldo Alpaca'}
                    </button>
                  )}
                  {newBroker === 'WEBULL_PAPER' && (
                    <button
                      type="button"
                      onClick={handleDetectWebull}
                      disabled={detectingWebull || !newApiKey || !newSecretKey}
                      className="text-[11px] text-ss-brand hover:underline flex items-center gap-1 disabled:opacity-50 disabled:no-underline font-semibold"
                    >
                      {detectingWebull ? 'Validando...' : 'Validar Webull Sandbox'}
                    </button>
                  )}
                  {(newBroker === 'IBKR_TWS' || newBroker === 'IBKR_GATEWAY') && (
                    <button
                      type="button"
                      onClick={handleDetectIbkr}
                      disabled={detectingIbkr}
                      className="text-[11px] text-ss-brand hover:underline flex items-center gap-1 font-semibold disabled:opacity-50"
                    >
                      {detectingIbkr ? 'Consultando...' : 'Sincronizar Saldo IBKR'}
                    </button>
                  )}
                </div>
                {newBroker === 'ALPACA_PAPER' || newBroker === 'WEBULL_PAPER' || newBroker === 'IBKR_TWS' || newBroker === 'IBKR_GATEWAY' ? (
                  <div>
                    <input
                      type="text"
                      readOnly
                      value={newCashUSD ? `$${Number(newCashUSD).toLocaleString('en-US', { minimumFractionDigits: 2 })} USD (${newBroker.replace('_', ' ')})` : 'Esperando sincronización de cuenta...'}
                      className="w-full px-2.5 py-1.5 bg-ss-bg/80 border border-ss-border/80 rounded text-xs text-ss-brand tabular-nums cursor-not-allowed"
                    />
                    <p className="text-[10px] text-ss-subtle mt-1">
                      {newBroker === 'ALPACA_PAPER'
                        ? 'El saldo y el número de cuenta se leen de paper-api.alpaca.markets al sincronizar.'
                        : newBroker === 'WEBULL_PAPER'
                        ? 'El saldo y la cuenta se consultan a api.sandbox.webull.com al validar las llaves.'
                        : newBroker === 'IBKR_TWS'
                        ? 'El saldo y la cuenta se consultan en vivo a tu Trader Workstation (puerto 7497) vía el worker Python.'
                        : 'El saldo y la cuenta se consultan en vivo a tu Client Portal Gateway (puerto 5000).'}
                    </p>
                  </div>
                ) : (
                  <div>
                    <input
                      type="number"
                      value={newCashUSD}
                      onChange={(e: React.ChangeEvent<HTMLInputElement>) => setNewCashUSD(e.target.value)}
                      className="w-full px-2.5 py-1.5 bg-ss-bg border border-ss-border rounded text-xs text-ss-text tabular-nums focus:border-ss-brand"
                    />
                    <p className="text-[10px] text-ss-subtle mt-1">
                      El saldo de IBKR no se asigna manualmente: solo cuenta el que lea el servidor al verificar o sincronizar la cuenta.
                    </p>
                  </div>
                )}
              </div>
            </div>

            <div className="flex justify-end pt-2">
              <Button type="submit" variant="primary" size="sm" isLoading={savingAccount}>
                Guardar Cuenta en BD de Sesión
              </Button>
            </div>
          </form>
        )}

        {/* Empty state / Welcome Banner */}
        {(!userProfile?.brokerAccounts || userProfile.brokerAccounts.length === 0) && (
          <div className="p-4 rounded-lg bg-ss-brand/10 border border-ss-brand/30 flex flex-col md:flex-row items-start md:items-center justify-between gap-3 tabular-nums text-xs">
            <div>
              <span className="font-semibold text-ss-brand">Tu perfil contable aún no tiene cuentas vinculadas</span>
              <p className="text-ss-muted text-[11px] mt-0.5">
                Para comenzar, puedes vincular tu cuenta oficial Paper de Alpaca, Webull o IBKR arriba, o cargar cuentas demo de prueba para explorar sin credenciales.
              </p>
            </div>
            <Button
              type="button"
              variant="primary"
              size="sm"
              onClick={handleSeedDemo}
              disabled={seedingDemo}
              className="text-xs font-semibold whitespace-nowrap"
            >
              {seedingDemo ? 'Cargando...' : 'Cargar Cuentas Demo de Prueba'}
            </Button>
          </div>
        )}

        {/* Dynamic Accounts Grid */}
        <div className="grid grid-cols-1 md:grid-cols-3 gap-4">
          {userProfile?.brokerAccounts && userProfile.brokerAccounts.length > 0 ? (
            userProfile.brokerAccounts.map((acc) => {
              const isActive = broker === acc.broker;
              const optionsLevel = (acc as any).optionsLevel ?? 2;
              return (
                <div
                  key={acc.id || acc.accountNumber}
                  className={`bg-ss-panel border rounded-lg p-5 space-y-3 shadow-xs transition-all ${
                    isActive ? 'border-ss-brand ring-1 ring-ss-brand/40 shadow-sm' : 'border-ss-border'
                  }`}
                >
                  <div className="flex items-center justify-between">
                    <div>
                      <h3 className="font-bold text-ss-text text-sm flex items-center gap-1.5">
                        {acc.alias}
                        {isActive && <span className="text-ss-brand" title="Broker Principal Activo"><IconStar className="h-3.5 w-3.5" /><span className="sr-only">Broker Principal Activo</span></span>}
                      </h3>
                      <p className="text-[10px] text-ss-subtle tabular-nums uppercase">{acc.broker.replace('_', ' ')}</p>
                    </div>
                    <Badge variant={isActive ? 'brand' : 'neutral'} size="sm">
                      {isActive ? 'PRINCIPAL ACTIVA' : 'DISPONIBLE'}
                    </Badge>
                  </div>
                  <div className="text-[11px] tabular-nums text-ss-muted space-y-1 bg-ss-bg p-2.5 rounded border border-ss-border/60">
                    <p>Cuenta: {acc.accountNumber}</p>
                    <p>Entorno: {acc.environment}</p>
                    <p>Nivel Opciones: Nivel {optionsLevel}</p>
                    {acc.provenance ? <p>Procedencia: DEMO educativa (simulación, no conectada ni verificada)</p> : null}
                    <p>Caja: {typeof acc.totalCashUSD === 'number' ? `$${acc.totalCashUSD.toLocaleString('en-US', { minimumFractionDigits: 2 })} USD` : 'no informada'}</p>
                  </div>
                  <div className="flex gap-2">
                    <Button
                      variant={isActive ? 'secondary' : 'primary'}
                      size="sm"
                      onClick={() => setBroker(acc.broker as any)}
                      disabled={isActive}
                      className="flex-1 text-xs font-semibold"
                    >
                      {isActive ? 'Broker Principal Activo' : 'Activar como Broker Principal'}
                    </Button>
                    <Button
                      variant="outline"
                      size="sm"
                      onClick={async () => {
                        if (confirm(`¿Eliminar la cuenta ${acc.alias}?`)) {
                          await deleteBrokerAccount(acc.id);
                        }
                      }}
                      className="text-xs text-ss-error hover:bg-ss-error/10"
                      title="Eliminar cuenta"
                      aria-label="Eliminar cuenta"
                    >
                      <IconClose />
                    </Button>
                  </div>
                </div>
              );
            })
          ) : (
            <div className="col-span-3 text-center py-6 bg-ss-panel border border-ss-border rounded-lg text-ss-muted text-xs">
              No tienes cuentas de broker asociadas aún. Haz clic en "+ Vincular Otra Cuenta" para registrar una.
            </div>
          )}
        </div>
      </div>
    </div>
  );
};
