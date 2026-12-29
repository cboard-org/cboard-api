const crypto = require('crypto');
const config = require('../../config');
const RateLimit = require('../models/RateLimit');

// Identifiers are hashed so the counters do not store emails or IPs in plain text.
const hash = value =>
  crypto
    .createHash('sha256')
    .update(value)
    .digest('hex');

async function increment(bucket) {
  const update = () =>
    RateLimit.findOneAndUpdate(
      { _id: bucket.id },
      { $inc: { count: 1 }, $setOnInsert: { expiresAt: bucket.expiresAt } },
      { upsert: true, new: true }
    ).exec();

  try {
    return (await update()).count;
  } catch (err) {
    // Two requests opened the window at the same time: the document exists now.
    if (err.code === 11000) return (await update()).count;
    throw err;
  }
}

/**
 * Counts an attempt against the limits configured for `scope`.
 *
 * Identifiers without a value are skipped. It is best effort: if the counters are unavailable the attempt is allowed.
 *
 * @param {string} scope - key of config.cbuilder.rateLimits
 * @param {{ ip?: string, email?: string }} identifiers
 * @returns {Promise<{ allowed: boolean, retryAfter: number, refund: Function }>} `retryAfter` is in seconds and
 *   `refund` gives the attempt back, for flows where only failures count.
 */
async function consumeRateLimit(scope, identifiers) {
  const now = Date.now();
  const limits = config.cbuilder.rateLimits[scope];

  const buckets = Object.keys(limits)
    .filter(kind => identifiers[kind])
    .map(kind => {
      const { max, windowMs } = limits[kind];
      const window = Math.floor(now / windowMs);
      const value = identifiers[kind].trim().toLowerCase();
      return {
        id: `${scope}:${kind}:${hash(value)}:${window}`,
        expiresAt: new Date((window + 1) * windowMs),
        max
      };
    });

  const refund = async () => {
    try {
      await RateLimit.updateMany(
        { _id: { $in: buckets.map(({ id }) => id) } },
        { $inc: { count: -1 } }
      );
    } catch (err) {
      console.error('Unable to refund rate limit', err.message);
    }
  };

  try {
    const counts = await Promise.all(buckets.map(increment));
    const exceeded = buckets.filter(({ max }, i) => counts[i] > max);
    const retryAt = Math.max(now, ...exceeded.map(b => b.expiresAt.getTime()));
    return {
      allowed: !exceeded.length,
      retryAfter: Math.ceil((retryAt - now) / 1000),
      refund
    };
  } catch (err) {
    console.error('Unable to check rate limit', err.message);
    return { allowed: true, retryAfter: 0, refund: async () => {} };
  }
}

function sendRateLimited(res, { retryAfter }) {
  return res
    .status(429)
    .set('Retry-After', String(retryAfter))
    .json({
      code: 'RATE_LIMITED',
      message: 'Too many attempts. Please try again later.'
    });
}

module.exports = {
  consumeRateLimit,
  sendRateLimited
};
