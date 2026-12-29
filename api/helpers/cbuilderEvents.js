const { randomUUID } = require('crypto');
const config = require('../../config');
const User = require('../models/User');

const HAS_PENDING_EVENT = { 'pendingAnalyticsEvent.eventId': { $exists: true } };

// Shape shared with CBuilder. The rest of the pending event is internal.
const toResponse = ({ event, method, eventId }) => ({ event, method, eventId });

const leaseExpiration = now =>
  new Date(now.getTime() + config.cbuilder.eventLeaseMs);

/**
 * Hands the pending event of a user over to the caller, if there is one nobody else is delivering.
 *
 * The lease is taken atomically, so concurrent sessions cannot receive the same event. If it is not acknowledged
 * before the lease expires, the next caller gets it again with the original ID and method.
 */
async function claimPendingEvent(userId, now = new Date()) {
  const oldestValid = new Date(now.getTime() - config.cbuilder.eventRetentionMs);

  const user = await User.findOneAndUpdate(
    {
      _id: userId,
      ...HAS_PENDING_EVENT,
      'pendingAnalyticsEvent.createdAt': { $gt: oldestValid },
      'pendingAnalyticsEvent.leaseExpiresAt': { $lte: now }
    },
    {
      $set: { 'pendingAnalyticsEvent.leaseExpiresAt': leaseExpiration(now) },
      $inc: { 'pendingAnalyticsEvent.deliveries': 1 }
    },
    { new: true, timestamps: false }
  )
    .lean()
    .exec();

  if (user) {
    const { eventId, deliveries } = user.pendingAnalyticsEvent;
    console.log(`CBuilder event ${eventId} redelivered, delivery ${deliveries}`);
    return toResponse(user.pendingAnalyticsEvent);
  }

  await User.updateOne(
    {
      _id: userId,
      ...HAS_PENDING_EVENT,
      'pendingAnalyticsEvent.createdAt': { $lte: oldestValid }
    },
    { $unset: { pendingAnalyticsEvent: 1 } },
    { timestamps: false }
  );
  return null;
}

/**
 * Records a successful CBuilder login and returns the event the browser has to deliver, or null.
 *
 * Only the first login creates an event. Later ones can only recover it while it is unacknowledged.
 * Analytics must never block a valid login, so this never throws.
 */
async function recordCbuilderLogin(userId, method, now = new Date()) {
  try {
    const { signupSource, cbuilderActivatedAt } = await User.findById(userId)
      .select('signupSource cbuilderActivatedAt')
      .lean()
      .exec();

    if (!cbuilderActivatedAt) {
      const pendingAnalyticsEvent = {
        event: signupSource === 'cbuilder' ? 'sign_up' : 'cbuilder_activation',
        method,
        eventId: randomUUID(),
        createdAt: now,
        leaseExpiresAt: leaseExpiration(now),
        deliveries: 1
      };
      const activatedUser = await User.findOneAndUpdate(
        { _id: userId, cbuilderActivatedAt: { $exists: false } },
        { $set: { cbuilderActivatedAt: now, pendingAnalyticsEvent } }
      )
        .lean()
        .exec();
      if (activatedUser) return toResponse(pendingAnalyticsEvent);
    }

    return await claimPendingEvent(userId, now);
  } catch (err) {
    console.error('Unable to record CBuilder login event', err.message);
    return null;
  }
}

/**
 * Clears the pending event once the browser queued it. The activation date is kept.
 *
 * @returns {Promise<boolean>} false when there was nothing to clear: it was already acknowledged or the ID is not
 *   the one pending for this user.
 */
async function acknowledgeEvent(userId, eventId) {
  const { modifiedCount } = await User.updateOne(
    { _id: userId, 'pendingAnalyticsEvent.eventId': eventId },
    { $unset: { pendingAnalyticsEvent: 1 } },
    { timestamps: false }
  );
  return modifiedCount > 0;
}

module.exports = {
  claimPendingEvent,
  recordCbuilderLogin,
  acknowledgeEvent
};
