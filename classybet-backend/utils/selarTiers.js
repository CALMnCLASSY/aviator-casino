// Selar top-up tier configuration.
// One Selar product per USD-anchored tier. Set fixed per-currency prices on each
// Selar product AND mirror them in `prices` below so the credited amount matches
// what the user pays. Currencies not listed fall back to `usdAmount * exchange rate`
// (user pays USD at checkout, credited the local equivalent at our rate).
const ExchangeRateService = require('../services/ExchangeRateService');

const SELAR_TIERS = [
  {
    id: 't5',
    label: '$5',
    usdAmount: 5,
    link: 'https://selar.com/6981666op4',
    prices: {}
  },
  {
    id: 't10',
    label: '$10',
    usdAmount: 10,
    link: 'https://selar.com/96q9086361',
    prices: {}
  },
  {
    id: 't25',
    label: '$25',
    usdAmount: 25,
    link: 'https://selar.com/9f9md7981f',
    prices: {}
  },
  {
    id: 't50',
    label: '$50',
    usdAmount: 50,
    link: 'https://selar.com/6y641h5742',
    prices: {}
  },
  {
    id: 't100',
    label: '$100',
    usdAmount: 100,
    link: 'https://selar.com/76743h0m37',
    prices: {}
  },
  {
    id: 't250',
    label: '$250',
    usdAmount: 250,
    link: 'https://selar.com/046g0oz2u7',
    prices: {}
  }
];

const getTier = (id) => SELAR_TIERS.find(t => t.id === id) || null;

// Resolve the price of a top-up tier for a given currency.
// Returns { amount, currency, payCurrency, payAmount, isUsdFallback } or null when the
// currency is not priced on the tier AND has no USD exchange rate available.
const resolveTierPrice = (tier, currency) => {
  const code = (currency || 'USD').toUpperCase();

  // Prefer an explicit local price configured on the tier
  const priced = tier.prices instanceof Map ? tier.prices.get(code) : (tier.prices || {})[code];
  if (priced != null && priced > 0) {
    return {
      amount: priced,
      currency: code,
      payCurrency: code,
      payAmount: priced,
      isUsdFallback: false
    };
  }

  // USD fallback via exchange rate
  const rate = ExchangeRateService.getRate(code);
  if (!rate) return null;
  return {
    amount: Math.round(tier.usdAmount * rate),
    currency: code,
    payCurrency: 'USD',
    payAmount: tier.usdAmount,
    isUsdFallback: true
  };
};

module.exports = { SELAR_TIERS, getTier, resolveTierPrice };
