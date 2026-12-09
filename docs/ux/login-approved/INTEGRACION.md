# Animación de la pantalla de acceso

Recurso gráfico de la pantalla de inicio de sesión. Es decorativo e ilustrativo: no muestra datos reales.

| Archivo | Contenido |
|---|---|
| [preview.html](preview.html) | Vista previa autónoma (ábrala con doble clic) |
| [Componente](../../../projects/frontend/options-ui/src/components/auth/approved/SixsevenLoginAnimation.tsx) | Componente React que usa la aplicación |
| [SVG animado](../../../projects/frontend/options-ui/src/components/auth/approved/sixseven-login-animated.svg) y [SVG estático](../../../projects/frontend/options-ui/src/components/auth/approved/sixseven-login-static.svg) | Versiones independientes |

El componente muestra la escena sin movimiento cuando el sistema tiene activada la opción de reducir movimiento o cuando se usa `animated={false}`. El ciclo de animación dura 10 segundos.
