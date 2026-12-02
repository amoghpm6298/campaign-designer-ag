// A small drawn card for a card logo: the card's own colours (a stand-in until the bank's card art is added),
// with a chip and the network's initial. Used in the card filters on Benefits / CVP and Offers.

/** Card colours by logo, close to each card's real look; others fall back by tier. */
const ART: Record<string, [string, string]> = {
  yes_marquee: ['#17171b', '#45454d'],
  yes_reserv: ['#0b1f4b', '#25478a'],
  yes_elite_plus: ['#0f3b57', '#2d7aa3'],
  yes_ace: ['#1d5bc0', '#58a0ea'],
  yes_prosperity_edge: ['#4a2878', '#8457c2'],
  yes_klick: ['#dc4f24', '#f6a23f'],
  yes_paisasave: ['#18704a', '#3cb07a'],
};
const BY_TIER: Record<string, [string, string]> = {
  'super-premium': ['#17171b', '#45454d'],
  premium: ['#0b1f4b', '#25478a'],
  mid: ['#1d5bc0', '#58a0ea'],
  entry: ['#18704a', '#3cb07a'],
};

export function CardThumb({ logoId, tier, network }: { logoId: string; tier?: string; network?: string }) {
  const [a, b] = ART[logoId] ?? BY_TIER[String(tier ?? '').toLowerCase()] ?? ['#475467', '#98a2b3'];
  const net = /rupay/i.test(network ?? '') ? 'R' : /master/i.test(network ?? '') ? 'M' : 'V';
  return (
    <span className="ct" style={{ background: `linear-gradient(135deg, ${a}, ${b})` }} aria-hidden="true">
      <span className="ct-chip" />
      <span className="ct-net">{net}</span>
    </span>
  );
}

/** Three cards fanned out: "all cards". */
export function AllCardsThumb() {
  return (
    <span className="ct-all" aria-hidden="true">
      <CardThumb logoId="yes_klick" />
      <CardThumb logoId="yes_ace" />
      <CardThumb logoId="yes_marquee" />
    </span>
  );
}
