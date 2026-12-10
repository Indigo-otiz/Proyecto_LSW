# SIXSEVEN · Animación del login — guía de integración

> Estado: **diseño en revisión, no aprobado**. Esta guía es para el futuro APPLY autorizado.
> Nada de esto se ha conectado al repositorio, a AuthScreen, ni al frontend/backend.

## Archivos

| Archivo | Para qué sirve |
|---|---|
| `preview.html` | Vista previa autónoma (ábrela con doble clic). Tiene botones Animada / Estática / Pausa / Reiniciar y un panel redimensionable. |
| `svg/sixseven-login-animated.svg` | SVG animado independiente (CSS embebido). Útil como referencia o en un `<img>`. |
| `svg/sixseven-login-static.svg` | Versión estática (sin CSS, sin movimiento). |
| `react/SixsevenLoginAnimation.tsx` | Componente React listo para copiar a `src/`. |
| `react/sixseven-login-animation.css` | Estilos y keyframes del componente (se importa desde el `.tsx`). |

## Uso en React + Vite (para el APPLY)

1. Copiar `SixsevenLoginAnimation.tsx` y `sixseven-login-animation.css` a una misma carpeta, por ejemplo `src/components/auth/`.
2. Usarlo dentro del contenedor del lado izquierdo del login. El componente ocupa `100%` de ancho y alto de su contenedor y conserva proporción (`preserveAspectRatio="xMidYMid meet"`); el fondo del SVG se extiende más allá del `viewBox`, así que rellena el contenedor sin franjas.

```tsx
// Ejemplo ilustrativo; NO aplicar hasta que haya un APPLY autorizado.
import SixsevenLoginAnimation from './SixsevenLoginAnimation';

<aside style={{ background: '#FFF2E2', minHeight: '100%' }} aria-hidden="true">
  <SixsevenLoginAnimation />
</aside>
```

3. Versión estática explícita: `<SixsevenLoginAnimation animated={false} />`.
4. Para ocultarlo en móvil, hacerlo desde el CSS/layout del contenedor (por ejemplo `display: none` bajo cierto ancho); el componente no depende de media queries de tamaño.

Si el proyecto usa JavaScript en vez de TypeScript, basta renombrar a `.jsx` y quitar los tipos de `Props`.

## Comportamiento y decisiones

- **Estado base = estática completa.** Todo el movimiento vive dentro de `@media (prefers-reduced-motion: no-preference)` y solo se aplica si el SVG no tiene la clase `ss-static`. Con «reducir movimiento» activo, o con `animated={false}`, se ve la escena completa sin animar.
- **Ciclo de 10 s.** Todas las animaciones periódicas usan 10 s (o divisores: 2,5 s del pulso), así que el bucle no tiene saltos. Los elementos más lentos (anillo punteado, cuadrados) giran en 60–90 s.
- **Entrada única** de ~1,1 s al cargar (las tarjetas suben y aparecen escalonadas). Se puede quitar borrando las reglas `.ss-intro*` y su `@keyframes ss-intro`.
- **Propiedades animadas:** `transform`, `opacity`, `stroke-dashoffset` y `stroke-dasharray` (solo en el anillo de la tarjeta de análisis).
- **Sin dependencias:** sin imágenes, fuentes externas, JS de animación ni llamadas de red. La tipografía usa la pila del sistema (`Inter, system-ui, …`); si el proyecto ya carga Inter, se usará esa.
- **Paleta:** solo `#FFFFFF`, `#FFF2E2`, `#FFD9B5`, `#FF7F11`, `#1C1C1C` (con opacidades para tintes).
- **Valores ilustrativos:** no hay cifras ni porcentajes numéricos. Las tarjetas «Precio» y «Análisis» llevan la etiqueta «Ilustrativo»; el anillo muestra solo el símbolo «%».

## Ajustes rápidos (en el CSS / generador)

- Duración del ciclo: cambiar `10s` en las reglas y mantener los porcentajes de los `@keyframes`.
- Intensidad de la flotación: variable `--ss-amp` en `.ss-f1 … .ss-f4`.
- Idioma de las etiquetas («Precio», «Acciones», «Efectivo», «Respaldo», «Strike», «Ilustrativo»): son nodos `<text>` dentro del SVG.

## Notas para el APPLY

- Los `id` internos (`ss-bg-lin`, `ss-glow-1`, `ss-glow-2`) son fijos. Si el componente se renderiza más de una vez en la misma página, los `id` se repiten; las definiciones son idénticas, pero conviene renderizarlo una sola vez.
- El SVG es decorativo (`aria-hidden`). No contiene texto que deba leerse con lector de pantalla.
- Pendiente de verificar durante la integración real: comportamiento dentro del proyecto Vite, y render en Safari y Firefox (en esta fase solo se revisó en Chrome headless).
