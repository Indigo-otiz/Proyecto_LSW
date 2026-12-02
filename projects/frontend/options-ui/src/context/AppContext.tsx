import React, { createContext, useContext, useState, useEffect } from 'react';
import { THEME_STORAGE_KEY, resolveInitialTheme } from '../theme/tokens';
import type {
  DatastoreMode,
  BrokerType,
  StrategyType,
  AccountBalances,
  OrderIntentRecord,
  OptionQuote,
  MarketDataProviderCode,
  UserProfile,
  BrokerAccountItem,
} from '../types';
import { UNAVAILABLE_BALANCES } from '../types';
import { ApiClient, defaultApiClient } from '../services/api';

interface AppContextValue {
  isAuthenticated: boolean;
  userProfile: UserProfile | null;
  datastore: DatastoreMode;
  broker: BrokerType;
  setBroker: (b: BrokerType) => void;
  /**
   * [RSC-ACC-01] Cuenta con la que la persona inició la sesión (o a la que cambió con el broker). `null` si la sesión no
   * identifica una cuenta: entonces Estrategia propia no elige otra por su cuenta.
   */
  sessionAccountId: string | null;
  strategy: StrategyType;
  setStrategy: (s: StrategyType) => void;
  selectedSymbol: string;
  setSelectedSymbol: (sym: string) => void;
  selectedOption: OptionQuote | null;
  setSelectedOption: (opt: OptionQuote | null) => void;
  balances: AccountBalances;
  orders: OrderIntentRecord[];
  isLockedByUnknown: boolean;
  traderName: string;
  setTraderName: (name: string) => void;
  theme: 'dark' | 'light';
  toggleTheme: () => void;
  chainProvider: MarketDataProviderCode;
  setChainProvider: (p: MarketDataProviderCode) => void;
  quoteProvider: MarketDataProviderCode;
  setQuoteProvider: (p: MarketDataProviderCode) => void;
  validateCredentials: (
    email: string,
    passwordPlain: string,
    chosenDatastore: DatastoreMode
  ) => Promise<{ success: boolean; message?: string; accounts: BrokerAccountItem[]; user?: UserProfile }>;
  selectBrokerAccountAndEnter: (account: BrokerAccountItem) => Promise<void>;
  /** Entrar a la aplicación sin ninguna cuenta (p. ej. para vincular una cuenta PAPER); no fabrica ni selecciona cuenta. */
  enterWithoutAccount: (opts?: { goTo?: 'connections'; educational?: boolean }) => Promise<void>;
  /** Vista solicitada al entrar (p. ej. el formulario de Conexiones); la consume la navegación y la limpia. */
  pendingView: string | null;
  clearPendingView: () => void;
  login: (email: string, password: string, datastore: DatastoreMode, brokerAccount?: BrokerType) => Promise<{ success: boolean; message?: string }>;
  register: (email: string, password: string, displayName: string) => Promise<{ success: boolean; message: string }>;
  logout: () => void;
  addBrokerAccount: (params: {
    broker: BrokerType;
    accountNumber: string;
    alias: string;
    environment?: string;
    apiKey?: string;
    secretKey?: string;
    totalCashUSD?: number;
  }) => Promise<{ success: boolean; message: string }>;
  deleteBrokerAccount: (accountId: string) => Promise<{ success: boolean; message: string }>;
  clearDefaultBrokerAccounts: () => Promise<{ success: boolean; message: string }>;
  seedDemoAccounts: () => Promise<{ success: boolean; message: string }>;
  api: ApiClient;
  refreshState: () => Promise<void>;
}

const AppContext = createContext<AppContextValue | null>(null);

export const AppProvider: React.FC<{
  children: React.ReactNode;
  initialAuthenticated?: boolean;
}> = ({ children, initialAuthenticated = false }) => {
  const [isAuthenticated, setIsAuthenticated] = useState<boolean>(initialAuthenticated);
  const [userProfile, setUserProfile] = useState<UserProfile | null>(null);

  // Datastore is set on login and LOCKED for the session
  const [datastore, setDatastoreState] = useState<DatastoreMode>('POSTGRES_SUPABASE');
  // Broker can be switched anytime from associated accounts
  const [broker, setBrokerState] = useState<BrokerType>('ALPACA_PAPER');
  const [sessionAccountId, setSessionAccountId] = useState<string | null>(null);
  const [strategy, setStrategy] = useState<StrategyType>('CASH_SECURED_PUT');
  const [selectedSymbol, setSelectedSymbol] = useState<string>('AAPL');
  const [selectedOption, setSelectedOption] = useState<OptionQuote | null>(null);
  const [traderName, setTraderName] = useState<string>('Equipo 7 · Alumno 1');
  // VID-02: elección guardada → preferencia del sistema → claro. index.html aplica el mismo orden antes del primer pintado.
  const [theme, setTheme] = useState<'dark' | 'light'>(() => {
    if (typeof window === 'undefined') return 'light';
    let saved: string | null = null;
    try { saved = localStorage.getItem(THEME_STORAGE_KEY); } catch { /* sin almacenamiento */ }
    return resolveInitialTheme(saved, window.matchMedia?.('(prefers-color-scheme: dark)').matches ?? false);
  });

  useEffect(() => {
    const root = document.documentElement;
    if (theme === 'light') {
      root.classList.remove('dark');
      root.classList.add('light');
    } else {
      root.classList.remove('light');
      root.classList.add('dark');
    }
  }, [theme]);

  // Market Data Providers by capability (D05: Sin fallback silencioso) - default to ALPACA
  const [chainProvider, setChainProvider] = useState<MarketDataProviderCode>('ALPACA');
  const [quoteProvider, setQuoteProvider] = useState<MarketDataProviderCode>('ALPACA');

  // P0: sin cuenta vinculada el saldo está NO DISPONIBLE; ninguna cifra por defecto.
  const [balances, setBalances] = useState<AccountBalances>({ ...UNAVAILABLE_BALANCES });
  const [pendingView, setPendingView] = useState<string | null>(null);

  const [orders, setOrders] = useState<OrderIntentRecord[]>([]);

  const api = defaultApiClient;

  // La elección del broker de una cuenta NO modifica el proveedor general de mercado.
  // El almacén activo mantiene sus propias preferencias D05 para todos los usuarios.
  useEffect(() => {
    if (!isAuthenticated) return;
    let cancelled = false;
    void api.getMarketCapabilitiesResult().then(result => {
      if (cancelled || !result.success) return;
      const chain = result.data.find((cap: any) => cap.capability === 'OPTION_CHAIN');
      const quote = result.data.find((cap: any) => cap.capability === 'QUOTE');
      if (chain?.activeProviderCode) setChainProvider(chain.activeProviderCode as MarketDataProviderCode);
      if (quote?.activeProviderCode) setQuoteProvider(quote.activeProviderCode as MarketDataProviderCode);
    });
    return () => { cancelled = true; };
  }, [isAuthenticated, datastore, api]);

  const setBroker = (b: BrokerType) => {
    setBrokerState(b);
    api.setBroker(b);
    const targetAccount = userProfile?.brokerAccounts?.find(
      (a) => a.broker === b || a.accountNumber === (b as string)
    );
    setSessionAccountId(targetAccount?.id ?? null);
    if (targetAccount?.credentials?.apiKey) {
      api.setActiveCredentials(targetAccount.credentials.apiKey, targetAccount.credentials.secretKey || '');
    }
    if (targetAccount && typeof targetAccount.totalCashUSD === 'number' && targetAccount.totalCashUSD > 0) {
      setBalances((prev) => ({
        ...prev,
        totalCashUSD: targetAccount.totalCashUSD!,
        freeBuyingPowerUSD: targetAccount.totalCashUSD! - prev.reservedCollateralUSD,
        currency: targetAccount.currency || 'USD',
      }));
    }
  };

  const validateCredentials = async (
    email: string,
    passwordPlain: string,
    chosenDatastore: DatastoreMode
  ): Promise<{ success: boolean; message?: string; accounts: BrokerAccountItem[]; user?: UserProfile }> => {
    setDatastoreState(chosenDatastore);
    api.setDatastore(chosenDatastore);

    const res = await api.loginUser(email, passwordPlain, chosenDatastore, 'ALPACA_PAPER');
    if (!res.success) {
      console.warn('Validación de credenciales falló:', res.message);
      return { success: false, message: res.message, accounts: [] };
    }

    const u = res.user;
    const userAccounts = (u?.accounts || []).map((acc: any) => ({
      ...acc,
      optionsLevel: acc.optionsLevel ?? acc.options_level ?? 0,
    }));

    const profile: UserProfile = {
      globalUserId: u?.globalUserId || '88888888-4444-4444-4444-121212121212',
      email,
      displayName: u?.displayName || email.split('@')[0] || 'Trader',
      activeDatastore: chosenDatastore,
      brokerAccounts: userAccounts,
    };

    setUserProfile(profile);
    setTraderName(profile.displayName);
    return { success: true, message: res.message, accounts: userAccounts, user: profile };
  };

  const selectBrokerAccountAndEnter = async (account: BrokerAccountItem): Promise<void> => {
    setBrokerState(account.broker);
    setSessionAccountId(account.id ?? null);
    api.setBroker(account.broker);
    if (account.credentials?.apiKey) {
      api.setActiveCredentials(account.credentials.apiKey, account.credentials.secretKey || '');
    }
    if (typeof account.totalCashUSD === 'number' && account.totalCashUSD > 0) {
      setBalances((prev) => ({
        ...prev,
        totalCashUSD: account.totalCashUSD!,
        freeBuyingPowerUSD: account.totalCashUSD! - prev.reservedCollateralUSD,
        currency: account.currency || 'USD',
      }));
    }
    setIsAuthenticated(true);
    await refreshState();
  };

  const enterWithoutAccount = async (opts?: { goTo?: 'connections'; educational?: boolean }): Promise<void> => {
    setBalances({ ...UNAVAILABLE_BALANCES });
    setSessionAccountId(null);
    if (opts?.educational) {
      api.setAccessToken('');
      api.setActiveCredentials('', '');
      setUserProfile(null);
      setOrders([]);
      setTraderName('Sesión educativa');
    }
    if (opts?.goTo) setPendingView(opts.goTo);
    setIsAuthenticated(true);
    if (!opts?.educational) await refreshState();
  };

  const login = async (
    email: string,
    passwordPlain: string,
    chosenDatastore: DatastoreMode,
    chosenBroker?: BrokerType
  ): Promise<{ success: boolean; message?: string }> => {
    const val = await validateCredentials(email, passwordPlain, chosenDatastore);
    if (!val.success) {
      return { success: false, message: val.message };
    }
    const accounts = val.accounts;
    // Sin cuentas fabricadas ni sustituidas (C-LOGIN-CUENTA-FICTICIA): la cuenta es la del broker elegido, o la única
    // existente; sin cuentas se entra sin cuenta (vincular o cargar demo son acciones explícitas del usuario).
    if (accounts.length === 0) {
      await enterWithoutAccount();
      return { success: true, message: val.message };
    }
    const targetAccount = chosenBroker
      ? accounts.find((a) => a.broker === chosenBroker)
      : accounts.length === 1 ? accounts[0] : undefined;
    if (!targetAccount) {
      return { success: false, message: chosenBroker ? `No hay una cuenta vinculada de ${chosenBroker}.` : 'Elija la cuenta con la que desea operar.' };
    }
    await selectBrokerAccountAndEnter(targetAccount);
    return { success: true, message: val.message };
  };

  const register = async (
    email: string,
    passwordPlain: string,
    displayName: string
  ): Promise<{ success: boolean; message: string }> => {
    const res = await api.registerUser(email, passwordPlain, displayName);
    return {
      success: res.success,
      message: res.message,
    };
  };

  const addBrokerAccount = async (params: {
    broker: BrokerType;
    accountNumber: string;
    alias: string;
    environment?: string;
    apiKey?: string;
    secretKey?: string;
    totalCashUSD?: number;
  }): Promise<{ success: boolean; message: string }> => {
    if (!userProfile?.email) return { success: false, message: 'Usuario no autenticado' };
    const brokerNormalized = params.broker.replace('_PAPER', '').replace('_GATEWAY', '').replace('_TWS', '');
    const res = await api.addBrokerAccount({
      email: userProfile.email,
      broker: brokerNormalized,
      accountNumber: params.accountNumber,
      alias: params.alias,
      environment: params.environment || 'PAPER',
      apiKey: params.apiKey || (params.broker === 'IBKR_TWS' ? '127.0.0.1:7497' : undefined),
      secretKey: params.secretKey,
      totalCashUSD: params.totalCashUSD,
    });
    if (res.success && res.account) {
      setUserProfile((prev) => {
        if (!prev) return null;
        return {
          ...prev,
          brokerAccounts: [...prev.brokerAccounts, res.account],
        };
      });
      return { success: true, message: res.message };
    }
    return { success: false, message: res.message };
  };

  const deleteBrokerAccount = async (accountId: string): Promise<{ success: boolean; message: string }> => {
    if (!userProfile?.email) return { success: false, message: 'Usuario no autenticado' };
    const res = await api.deleteBrokerAccount(accountId, userProfile.email);
    if (res.success) {
      setUserProfile((prev) => {
        if (!prev) return null;
        return {
          ...prev,
          brokerAccounts: prev.brokerAccounts.filter((a) => a.id !== accountId),
        };
      });
      return { success: true, message: res.message };
    }
    return { success: false, message: res.message };
  };

  const clearDefaultBrokerAccounts = async (): Promise<{ success: boolean; message: string }> => {
    if (!userProfile?.email) return { success: false, message: 'Usuario no autenticado' };
    const res = await api.clearDefaultBrokerAccounts(userProfile.email);
    if (res.success) {
      setUserProfile((prev) => {
        if (!prev) return null;
        return {
          ...prev,
          brokerAccounts: prev.brokerAccounts.filter((a) => !(res.removed ?? []).includes(a.accountNumber)),
        };
      });
      return { success: true, message: res.message };
    }
    return { success: false, message: res.message };
  };

  const seedDemoAccounts = async (): Promise<{ success: boolean; message: string }> => {
    if (!userProfile?.email) return { success: false, message: 'Usuario no autenticado' };
    const res = await api.seedDemoAccounts(userProfile.email, datastore);
    if (res.success && res.accounts) {
      // El servidor devuelve el inventario completo del almacén (vinculadas + demos); no se pierde ninguna.
      const hadAccounts = (userProfile.brokerAccounts?.length ?? 0) > 0;
      setUserProfile((prev) => (prev ? { ...prev, brokerAccounts: res.accounts! } : null));
      if (!hadAccounts && res.accounts.length > 0) {
        setBrokerState(res.accounts[0].broker);
        setSessionAccountId(res.accounts[0].id ?? null);
        api.setBroker(res.accounts[0].broker);
      }
      return { success: true, message: 'Cuentas demo educativas cargadas (simulación, no conectadas ni verificadas).' };
    }
    return { success: false, message: res.message || 'Error al sembrar cuentas demo' };
  };

  const logout = () => {
    setPendingView(null);
    api.setAccessToken('');
    api.setActiveCredentials('', '');
    setIsAuthenticated(false);
    setUserProfile(null);
    setSessionAccountId(null);
    setOrders([]);
    setBalances({ ...UNAVAILABLE_BALANCES });
  };

  const toggleTheme = () => {
    setTheme((prev) => {
      const next = prev === 'dark' ? 'light' : 'dark';
      // Solo una elección explícita del usuario se guarda (VID-02).
      try { localStorage.setItem(THEME_STORAGE_KEY, next); } catch { /* sin almacenamiento */ }
      return next;
    });
  };

  const refreshState = async () => {
    try {
      // Sin sustitución: la cuenta activa es la del broker elegido; nunca la primera de otro broker (C-UI-CUENTA).
      const activeAccount = userProfile?.brokerAccounts?.find(
        (a) => a.broker === broker || a.accountNumber === (broker as string)
      );

      if (activeAccount?.credentials?.apiKey) {
        api.setActiveCredentials(activeAccount.credentials.apiKey, activeAccount.credentials.secretKey || '');
      }

      // P0: sin cuenta activa no se consulta nada (ni cuenta de respaldo) y el saldo queda NO DISPONIBLE.
      if (!activeAccount) {
        setBalances({ ...UNAVAILABLE_BALANCES });
        setOrders([]);
        return;
      }

      const [newBalances, newOrders] = await Promise.all([
        api.getAccountBalances(activeAccount.accountNumber),
        api.getOrders(activeAccount.id || activeAccount.accountNumber),
      ]);

      if (activeAccount && typeof activeAccount.totalCashUSD === 'number' && activeAccount.totalCashUSD > 0) {
        const cashVal = activeAccount.totalCashUSD;
        const reservedVal = newBalances.reservedCollateralUSD || 0;
        setBalances({
          totalCashUSD: cashVal,
          reservedCollateralUSD: reservedVal,
          freeBuyingPowerUSD: cashVal - reservedVal,
          currency: activeAccount.currency || 'USD',
          updatedAt: new Date().toISOString(),
        });
      } else {
        setBalances(newBalances);
      }
      setOrders(newOrders);
    } catch (err) {
      console.warn('Error syncing app state:', err);
    }
  };

  useEffect(() => {
    if (isAuthenticated) {
      refreshState();
      const interval = setInterval(refreshState, 15000);
      return () => clearInterval(interval);
    }
  }, [datastore, broker, isAuthenticated]);

  // Circuit breaker: locked if ANY order in current session is UNKNOWN
  const isLockedByUnknown = orders.some((o) => o.status === 'UNKNOWN');

  return (
    <AppContext.Provider
      value={{
        isAuthenticated,
        userProfile,
        datastore,
        broker,
        sessionAccountId,
        setBroker,
        strategy,
        setStrategy,
        selectedSymbol,
        setSelectedSymbol,
        selectedOption,
        setSelectedOption,
        balances,
        orders,
        isLockedByUnknown,
        traderName,
        setTraderName,
        theme,
        toggleTheme,
        chainProvider,
        setChainProvider,
        quoteProvider,
        setQuoteProvider,
        validateCredentials,
        selectBrokerAccountAndEnter,
        enterWithoutAccount,
        pendingView,
        clearPendingView: () => setPendingView(null),
        login,
        register,
        logout,
        addBrokerAccount,
        deleteBrokerAccount,
        clearDefaultBrokerAccounts,
        seedDemoAccounts,
        api,
        refreshState,
      }}
    >
      {children}
    </AppContext.Provider>
  );
};

export const useApp = () => {
  const context = useContext(AppContext);
  if (!context) {
    throw new Error('useApp must be used within an AppProvider');
  }
  return context;
};
