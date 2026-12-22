// Password gate for /board-game-library/* — shared with the kiosk.
// Password hash lives in D1 (set at /board-game-library/setup); the setup
// page itself is exempt here and guards itself with a one-time code.
import { gate } from "../_auth.js";

export async function onRequest(context) {
  return gate(context, ["/board-game-library/setup"]);
}
