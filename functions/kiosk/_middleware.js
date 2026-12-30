// Kiosk is open — no password gate (David removed the lock Dec 29, 2026).
// The Board Game Library keeps its own gate in functions/board-game-library/.
export async function onRequest(context) {
  return context.next();
}
