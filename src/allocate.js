// Seat ledger: a pure function from guest answers to seats. Same input, same seats, every time.
// VIPs first, then everyone else in the order they said yes. A party gets all its seats or none.

export function partySize(g) { return 1 + (g.state.plusOnes || 0); }

export function allocateSeats(guests, capacity) {
  const wanting = guests
    .filter((g) => g.state.intent === 'yes' && !g.state.lockedDeclined)
    .sort((a, b) => (b.vip - a.vip) || (a.state.yesAt - b.state.yesAt) || (a.row - b.row));
  const seats = {};
  let used = 0;
  const order = [];
  for (const g of wanting) {
    const need = partySize(g);
    if (used + need <= capacity) { seats[g.id] = 'seated'; used += need; }
    else seats[g.id] = 'waitlisted';
    order.push(g.id);
  }
  return { seats, used, free: capacity - used, order };
}
