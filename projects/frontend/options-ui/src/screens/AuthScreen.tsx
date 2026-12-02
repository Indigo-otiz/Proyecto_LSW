import React, { useId, useState } from 'react';
import { useApp } from '../context/AppContext';
import { Button } from '../components/Button';
import { Badge } from '../components/Badge';
import { getApiBaseUrl, setApiBaseUrlOverride } from '../services/api';
import type { DatastoreMode, BrokerAccountItem } from '../types';
import { IconArrowLeft, IconClose } from '../components/icons';
import { LoginVisual } from '../components/auth/LoginVisual';
import { isDevBuild } from '../services/buildMode';

// v2-bui-pantalla-acceso: composición, textos descriptivos y accesibilidad. Los manejadores, llamadas y mensajes
// operativos (validateCredentials, selectBrokerAccountAndEnter, enterWithoutAccount, seedDemoAccounts, register) son los
// mismos de antes: el rediseño no cambia autenticación, registro (R3/R4 siguen abiertos), almacenes ni cuentas.

const inputClass = 'w-full rounded-md border border-ss-border bg-ss-bg px-3 py-2 text-sm text-ss-text focus:border-ss-brand focus:outline-none';
const labelClass = 'mb-1 block text-xs font-medium text-ss-text';
const datastoreName = (d: DatastoreMode) => (d === 'POSTGRES_SUPABASE' ? 'PostgreSQL / Supabase' : 'MongoDB');

export const AuthScreen: React.FC = () => {
  const currentApiUrl = getApiBaseUrl();
  const { validateCredentials, selectBrokerAccountAndEnter, enterWithoutAccount, seedDemoAccounts, register } = useApp();
  const [tab, setTab] = useState<'login' | 'register'>('login');
  const [step, setStep] = useState<'credentials' | 'select_broker'>('credentials');
  const [availableAccounts, setAvailableAccounts] = useState<BrokerAccountItem[]>([]);

  // Form states
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [displayName, setDisplayName] = useState('');
  const [selectedDatastore, setSelectedDatastore] = useState<DatastoreMode>('POSTGRES_SUPABASE');

  const [loading, setLoading] = useState(false);
  const [notification, setNotification] = useState<{ type: 'success' | 'error'; message: string } | null>(null);
  const id = useId();
  const ids = {
    loginTab: `${id}-tab-login`, registerTab: `${id}-tab-register`, panel: `${id}-panel`,
    email: `${id}-email`, password: `${id}-password`, name: `${id}-name`, regEmail: `${id}-reg-email`,
    regPassword: `${id}-reg-password`, regPasswordHint: `${id}-reg-password-hint`, storeHint: `${id}-store-hint`, notice: `${id}-notice`,
  };

  const handleValidateLogin = async (e: React.FormEvent) => {
    e.preventDefault();
    setLoading(true);
    setNotification(null);
    try {
      const res = await validateCredentials(email, password, selectedDatastore);
      if (res.success) {
        setAvailableAccounts(res.accounts || []);
        setStep('select_broker');
      } else {
        setNotification({
          type: 'error',
          message: res.message || 'Error al iniciar sesión. Verifique credenciales y conexión al almacén.',
        });
      }
    } catch (err: any) {
      setNotification({
        type: 'error',
        message: err?.message || 'Error inesperado durante la autenticación.',
      });
    } finally {
      setLoading(false);
    }
  };

  const handleRegister = async (e: React.FormEvent) => {
    e.preventDefault();
    setLoading(true);
    setNotification(null);
    try {
      const res = await register(email, password, displayName);
      if (res.success) {
        setNotification({
          type: 'success',
          message: `${res.message} Ahora selecciona tu base de datos e inicia sesión.`,
        });
        setTab('login');
        setStep('credentials');
      } else {
        setNotification({ type: 'error', message: res.message });
      }
    } catch (err: any) {
      setNotification({
        type: 'error',
        message: err?.message || 'Error en el registro simultáneo.',
      });
    } finally {
      setLoading(false);
    }
  };

  const loadDemos = async () => {
    setLoading(true);
    await seedDemoAccounts();
    const res = await validateCredentials(email, password, selectedDatastore);
    setAvailableAccounts(res.accounts);
    setLoading(false);
  };

  const selectTab = (next: 'login' | 'register') => { setTab(next); setNotification(null); };
  const tabClass = (active: boolean) => `rounded-md py-2 text-sm font-semibold transition-colors ${
    active ? 'bg-ss-action text-ss-onAction shadow-xs' : 'text-ss-muted hover:text-ss-text'}`;
  const onTabKey = (e: React.KeyboardEvent) => {
    if (e.key !== 'ArrowRight' && e.key !== 'ArrowLeft') return;
    e.preventDefault();
    const next = tab === 'login' ? 'register' : 'login';
    selectTab(next);
    document.getElementById(next === 'login' ? ids.loginTab : ids.registerTab)?.focus();
  };

  const notice = notification && (
    <div id={ids.notice} role={notification.type === 'error' ? 'alert' : 'status'}
      className={`flex items-start justify-between gap-2 rounded-lg border p-3 text-sm ${
        notification.type === 'success' ? 'border-ss-gain/40 bg-ss-gain/10 text-ss-text' : 'border-ss-error/40 bg-ss-error/10 text-ss-text'}`}>
      <span className="min-w-0 [overflow-wrap:anywhere]">{notification.message}</span>
      <button type="button" onClick={() => setNotification(null)} className="shrink-0 text-ss-muted hover:text-ss-text" aria-label="Cerrar">
        <IconClose />
      </button>
    </div>
  );

  return (
    <div className="grid min-h-screen bg-ss-bg text-ss-text lg:grid-cols-2">
      {/* Formulario: primero en el orden de lectura y teclado; a la derecha en escritorio (ACX-01, ACX-10). */}
      <main className="flex min-w-0 flex-col justify-center px-4 py-10 sm:px-8 lg:order-2 lg:px-12">
        <div className="mx-auto w-full max-w-[440px] space-y-6">
          <header className="space-y-2">
            <p className="text-sm font-bold tracking-wide text-ss-text">SIXSEVEN</p>
            <h1 className="text-2xl font-bold leading-tight text-ss-text sm:text-3xl">Entiende tus estrategias de opciones</h1>
            <p className="text-sm text-ss-muted">Explora oportunidades y analiza opciones CC/CSP</p>
          </header>

          <div className="space-y-5 rounded-xl border border-ss-border bg-ss-panel p-5 shadow-sm sm:p-6">
            <div role="tablist" aria-label="Acceso" className="grid grid-cols-2 rounded-lg border border-ss-border bg-ss-bg p-1">
              <button type="button" role="tab" id={ids.loginTab} aria-selected={tab === 'login'} aria-controls={ids.panel}
                tabIndex={tab === 'login' ? 0 : -1} onKeyDown={onTabKey} onClick={() => selectTab('login')} className={tabClass(tab === 'login')}>
                Iniciar sesión
              </button>
              <button type="button" role="tab" id={ids.registerTab} aria-selected={tab === 'register'} aria-controls={ids.panel}
                tabIndex={tab === 'register' ? 0 : -1} onKeyDown={onTabKey} onClick={() => selectTab('register')} className={tabClass(tab === 'register')}>
                Crear cuenta
              </button>
            </div>

            <div id={ids.panel} role="tabpanel" aria-labelledby={tab === 'login' ? ids.loginTab : ids.registerTab} className="space-y-5">
              {notice}

              {/* Paso 1: credenciales y almacén */}
              {tab === 'login' && step === 'credentials' && (
                <form onSubmit={handleValidateLogin} className="space-y-4" aria-describedby={notification ? ids.notice : undefined}>
                  <div>
                    <label htmlFor={ids.email} className={labelClass}>Correo</label>
                    <input id={ids.email} type="email" autoComplete="email" value={email} onChange={(e) => setEmail(e.target.value)} required
                      className={inputClass} placeholder="usuario@ittepic.edu.mx" />
                  </div>
                  <div>
                    <label htmlFor={ids.password} className={labelClass}>Contraseña</label>
                    <input id={ids.password} type="password" autoComplete="current-password" value={password} onChange={(e) => setPassword(e.target.value)} required
                      className={inputClass} />
                  </div>
                  <fieldset aria-describedby={ids.storeHint}>
                    <legend className={labelClass}>Dónde quieres trabajar</legend>
                    <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
                      {(['POSTGRES_SUPABASE', 'MONGODB'] as DatastoreMode[]).map((d) => (
                        <label key={d} className={`flex cursor-pointer items-center gap-2 rounded-lg border p-3 text-sm transition-colors ${
                          selectedDatastore === d ? 'border-ss-brand bg-ss-raised' : 'border-ss-border bg-ss-bg hover:bg-ss-raised/40'}`}>
                          <input type="radio" name="datastore" checked={selectedDatastore === d} onChange={() => setSelectedDatastore(d)} className="accent-ss-brand" />
                          <span className="font-semibold text-ss-text">{datastoreName(d)}</span>
                        </label>
                      ))}
                    </div>
                    <p id={ids.storeHint} className="mt-2 text-xs text-ss-muted">Elige el almacén para esta sesión. Para cambiarlo después, cierra sesión.</p>
                  </fieldset>
                  <Button type="submit" variant="primary" className="w-full py-2.5 text-sm font-semibold" isLoading={loading}>
                    Iniciar sesión
                  </Button>
                </form>
              )}

              {/* Paso 2: elección explícita de la cuenta del almacén validado */}
              {tab === 'login' && step === 'select_broker' && (
                <div className="space-y-4">
                  <div className="flex flex-wrap items-start justify-between gap-2 border-b border-ss-border pb-3">
                    <div>
                      <h2 className="text-base font-bold text-ss-text">Elige tu cuenta PAPER</h2>
                      <p className="mt-0.5 text-xs text-ss-muted">Almacén: <strong className="text-ss-text">{datastoreName(selectedDatastore)}</strong></p>
                    </div>
                    <button type="button" onClick={() => setStep('credentials')}
                      className="inline-flex items-center rounded border border-ss-border bg-ss-bg px-2.5 py-1 text-xs text-ss-muted hover:text-ss-text">
                      <IconArrowLeft className="mr-1 h-3 w-3" />Cambiar almacén
                    </button>
                  </div>

                  <div className="space-y-3">
                    {availableAccounts.length === 0 ? (
                      <div className="space-y-3 rounded-lg border border-dashed border-ss-border p-4 text-center text-sm text-ss-muted">
                        <p>No hay cuentas vinculadas en este almacén</p>
                        <div className="flex flex-col gap-2">
                          <Button type="button" variant="primary" className="text-sm" onClick={() => { void enterWithoutAccount({ goTo: 'connections' }); }}>
                            Vincular cuenta PAPER
                          </Button>
                          <Button type="button" variant="secondary" className="text-sm" onClick={loadDemos} isLoading={loading}>
                            Cargar cuentas demo (simulación educativa)
                          </Button>
                          <Button type="button" variant="ghost" className="text-sm" onClick={() => { void enterWithoutAccount(); }}>
                            Entrar sin cuenta (solo análisis)
                          </Button>
                        </div>
                      </div>
                    ) : (
                      availableAccounts.map((acc) => {
                        const optionsLevel = (acc as any).optionsLevel ?? 2;
                        return (
                          <div key={acc.id || acc.accountNumber}
                            className="flex flex-col justify-between gap-3 rounded-lg border border-ss-border bg-ss-bg p-3.5 shadow-xs transition-colors hover:border-ss-brand sm:flex-row sm:items-center">
                            <div className="min-w-0 space-y-1">
                              <div className="flex flex-wrap items-center gap-2">
                                {(acc as any).provenance ? <Badge variant="neutral" size="sm">DEMO · SIMULACIÓN EDUCATIVA</Badge> : null}
                                <span className="text-sm font-bold text-ss-text">{acc.alias}</span>
                                <Badge variant="brand" size="sm">{acc.broker.replace('_', ' ')}</Badge>
                                <Badge variant="neutral" size="sm">Nivel {optionsLevel}</Badge>
                              </div>
                              <div className="flex flex-wrap items-center gap-x-2 text-xs tabular-nums text-ss-muted">
                                <span>Cuenta: <strong className="text-ss-text">{acc.accountNumber}</strong></span>
                                <span aria-hidden="true">·</span>
                                <span>Efectivo: <strong className="text-ss-text">{typeof acc.totalCashUSD === 'number' ? `$${acc.totalCashUSD.toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 })} USD` : 'no informado'}</strong></span>
                              </div>
                            </div>
                            <Button type="button" variant="primary" className="shrink-0 px-3.5 py-2 text-sm font-semibold"
                              aria-label={`Entrar con la cuenta ${acc.alias}`} onClick={() => selectBrokerAccountAndEnter(acc)}>
                              Entrar con esta cuenta
                            </Button>
                          </div>
                        );
                      })
                    )}
                  </div>

                  <div className="flex flex-wrap items-center justify-between gap-2 border-t border-ss-border pt-2 text-xs text-ss-muted">
                    <span>Podrás cambiar de cuenta en Conexiones.</span>
                    <button type="button" className="text-ss-text underline-offset-2 hover:underline" onClick={loadDemos}>
                      + Cargar cuentas demo
                    </button>
                  </div>
                </div>
              )}

              {/* Registro */}
              {tab === 'register' && (
                <form onSubmit={handleRegister} className="space-y-4">
                  <p className="text-sm text-ss-muted">Crea tu usuario de SIXSEVEN. Las cuentas PAPER se vinculan después.</p>
                  <div>
                    <label htmlFor={ids.name} className={labelClass}>Nombre</label>
                    <input id={ids.name} type="text" autoComplete="name" value={displayName} onChange={(e) => setDisplayName(e.target.value)} required
                      className={inputClass} placeholder="Equipo 7 · Integrante" />
                  </div>
                  <div>
                    <label htmlFor={ids.regEmail} className={labelClass}>Correo</label>
                    <input id={ids.regEmail} type="email" autoComplete="email" value={email} onChange={(e) => setEmail(e.target.value)} required
                      className={inputClass} placeholder="usuario@ittepic.edu.mx" />
                  </div>
                  <div>
                    <label htmlFor={ids.regPassword} className={labelClass}>Contraseña</label>
                    <input id={ids.regPassword} type="password" autoComplete="new-password" value={password} onChange={(e) => setPassword(e.target.value)} required
                      minLength={8} aria-describedby={ids.regPasswordHint} className={inputClass} />
                    <p id={ids.regPasswordHint} className="mt-1 text-xs text-ss-muted">Mínimo 8 caracteres.</p>
                  </div>
                  <Button type="submit" variant="primary" className="mt-2 w-full py-2.5 text-sm font-semibold" isLoading={loading}>
                    Crear cuenta
                  </Button>
                </form>
              )}
            </div>
          </div>

          <div className="space-y-1">
            <Button type="button" variant="secondary" className="w-full" onClick={() => void enterWithoutAccount({ educational: true })}>
              Analizar sin cuenta
            </Button>
            <p className="text-xs text-ss-muted">Sesión educativa, sin tenencias verificadas</p>
          </div>

          {/* ACX-07: diagnóstico de conexión solo en desarrollo y bajo petición explícita; mismo mecanismo de override. */}
          {isDevBuild() && (
            <details data-testid="dev-connection-diagnostics" className="rounded-md border border-ss-border/60 p-2 text-xs text-ss-muted">
              <summary className="cursor-pointer text-ss-text">Conexión con el servidor (desarrollo)</summary>
              <div className="mt-2 flex flex-wrap items-center justify-between gap-2">
                <span className="min-w-0 [overflow-wrap:anywhere]">API: <span className="text-ss-text">{currentApiUrl}</span></span>
                <button
                  type="button"
                  onClick={() => {
                    const current = localStorage.getItem('SIXSEVEN_API_URL') || currentApiUrl.replace(/\/api\/v2$/, '');
                    const updated = window.prompt(
                      'Introduce la URL base del backend API de Render (ej. https://sixseven-options-api.onrender.com):',
                      current
                    );
                    if (updated !== null) {
                      setApiBaseUrlOverride(updated);
                      window.location.reload();
                    }
                  }}
                  className="rounded border border-ss-border px-2 py-0.5 text-ss-text hover:border-ss-brand"
                >
                  Cambiar endpoint
                </button>
              </div>
            </details>
          )}
        </div>
      </main>

      {/* Arte aprobado: decorativo, después del formulario en el orden; a la izquierda en escritorio, estático al final en móvil. */}
      <LoginVisual className="h-[420px] bg-ss-raised sm:h-[520px] lg:order-1 lg:h-auto lg:min-h-screen" />
    </div>
  );
};
