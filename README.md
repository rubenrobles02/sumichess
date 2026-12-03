# SumiChess

Ajedrez 3D para móvil y tablet. Juega contra la máquina o con un amigo online, sin instalar nada
y sin cuentas.

**Jugar:** https://rubenrobles02.github.io/sumichess/

## Qué incluye

- Tablero 3D (Three.js) con piezas y texturas generadas por código: no descarga modelos ni imágenes.
  Las piezas llevan detalles dorados (cruz del rey, perlas de la dama, punta del alfil) para
  distinguirlas de un vistazo, y se puede hacer zoom.
- Tablero 2D clásico con las figuras de los diagramas de ajedrez. Cada jugador elige 2D o 3D al
  preparar la partida y puede cambiarlo durante la partida con el botón 2D / 3D junto al tablero.
- Reglas completas: enroque, captura al paso, coronación, jaque mate, ahogado, triple repetición,
  regla de los 50 movimientos, material insuficiente, tablas por acuerdo, abandono y revancha.
- Contra la máquina con 3 niveles (Fácil, Medio, Difícil). El nivel cambia la fuerza de la
  máquina y las ayudas en pantalla.
- Online entre dos personas con un código de sala de 5 letras o un enlace de invitación. El nivel
  solo cambia las ayudas.
- Quien crea la sala elige si juega con blancas, con negras o al azar (en cada revancha se cambian).
- Regla de sala "Retroceder jugada" (Sí / No): si está activada, tras cada jugada hay 3 segundos
  para retrocederla o pasar el turno; la jugada no le llega al rival hasta entonces y el reloj se
  para mientras.
- Chat con el rival durante la partida: mensajes escritos, emotes y frases rápidas de ajedrez.
- Antes de cada partida se elige el tiempo por turno y el tiempo total por jugador (o sin límite).
- Se puede añadir a la pantalla de inicio del teléfono (PWA) y jugar contra la máquina sin conexión.

## Cómo funciona el online

No hay servidor propio. La sala se conecta a la vez por varios caminos gratuitos y usa el que
funcione: conexión directa entre los dos dispositivos (WebRTC) y, como respaldo, brokers MQTT
públicos que reenvían las jugadas. Por esos servicios solo viajan el código de sala y los
mensajes de la partida y del chat.

## Desarrollo

Sitio estático sin paso de compilación:

```sh
npx http-server -p 8080 -c-1 .
node tests/engine.test.mjs   # reglas (perft)
node tests/ai.test.mjs       # máquina
node tests/net.test.mjs      # online, contra los brokers reales
node --test tests/app.test.mjs   # flujo de partida
```

Cada push a `main` se publica en GitHub Pages con `.github/workflows/pages.yml`.

## Créditos

Las figuras del tablero 2D son el juego "cburnett" de Colin M.L. Burnett (Wikimedia Commons),
usadas bajo licencia BSD. Ver `vendor/pieces/LICENSE.txt`.
