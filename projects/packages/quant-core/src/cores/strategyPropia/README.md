# ESTRATEGIA_PROPIA — contrato de entrada

Evaluador puro y determinista (reglas EP-01…EP-17). No consulta brokers ni otros cores.

`context.strategyInput` contiene identificadores (`inputId`, `contractId`), unidades explícitas (`currency`,
`contractQuantity`, `contractMultiplier`, `totalFees`), la política (`policy`) y observaciones envueltas en
`Availability` (cada una con `symbol`, `source` y `observedAt`):

| Observación | Estrategia | Campos | Procedencia esperada |
|---|---|---|---|
| `market` | CC y CSP | `optionType`, `spot`, `strike`, `expirationDate`, `deltaUnitLong`, `marketPremiumPerUnit` | cadena + cotización |
| `account` | CC | `availableShares` (acciones **libres**, nunca totales); `averageCostPerShare` opcional | broker |
| `costBasis` | CC (opcional) | `averageCostPerShare` | broker |
| `account` | CSP | `availableCash` (neto de reservas); `willingToOwn` opcional (sobre heredado) | broker |
| `declaration` | CSP (opcional) | `willingToOwn` | `USER_INPUT` con su fecha original |
| `technical` | CC: `trend`; CSP: `majorSupport` + `supportTestCount` o `NO_VALID_SUPPORT` | TECNICO / `USER_INPUT` |
| `fundamental` | CSP | `eligibleToOwn` | FUNDAMENTAL |

Reglas de independencia (EP-16, EP-17):

- La aceptación CSP y el costo CC pueden llegar como observación propia (`declaration`, `costBasis`) o dentro de
  `account`. La ausencia de uno no anula los demás: con la caja ausente, `EP-10.willingToOwn` se sigue evaluando;
  con el costo ausente, `EP-07.availableShares` se sigue evaluando.
- Si la observación propia y el sobre `account` informan valores distintos, el campo es `INVALID_DATA`.
- Un campo que no llega por ninguna vía, con `account` válido, se registra como `NOT_PROVIDED`.

La agregación no cambia (EP-11): cualquier dato requerido ausente, inválido o antiguo da `UNAVAILABLE/0/0/NONE`,
aunque otra regla sea `FAIL`; con datos completos, `PASS/1/1/SELL` o `FAIL/0/1/NONE`.
