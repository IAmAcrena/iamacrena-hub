// Password gate for /kiosk/* — shared with the Board Game Library.
// Password hash lives in D1 (set at /board-game-library/setup).
import { gate } from "../_auth.js";

export async function onRequest(context) {
  return gate(context, []);
}
