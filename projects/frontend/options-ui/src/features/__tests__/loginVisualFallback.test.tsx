// ACX-06: si el arte no puede representarse, el acceso conserva marca, textos, campos y acciones sin bloquearse.
import React from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';

vi.mock('../../components/auth/approved/SixsevenLoginAnimation', () => ({
  default: () => { throw new Error('recurso visual no disponible'); },
  SixsevenLoginAnimation: () => { throw new Error('recurso visual no disponible'); },
}));

import { AppProvider } from '../../context/AppContext';
import { AuthScreen } from '../../screens/AuthScreen';

afterEach(() => { cleanup(); vi.restoreAllMocks(); });

describe('ACX-06 · fallo del visual', () => {
  it('el formulario y las acciones siguen disponibles y el área visual queda vacía', () => {
    vi.spyOn(console, 'error').mockImplementation(() => {}); // React informa del error capturado por el límite
    render(<AppProvider initialAuthenticated={false}><AuthScreen /></AppProvider>);
    expect(screen.getByTestId('login-visual-fallback')).toBeDefined();
    expect(screen.getByRole('heading', { level: 1, name: 'Entiende tus estrategias de opciones' })).toBeDefined();
    const email = screen.getByLabelText('Correo') as HTMLInputElement;
    fireEvent.change(email, { target: { value: 'a@x.com' } });
    expect(email.value).toBe('a@x.com');
    expect(screen.getByRole('button', { name: 'Iniciar sesión' })).toBeDefined();
    expect(screen.getByRole('button', { name: 'Analizar sin cuenta' })).toBeDefined();
    expect(screen.getByRole('tab', { name: 'Crear cuenta' })).toBeDefined();
  });
});
