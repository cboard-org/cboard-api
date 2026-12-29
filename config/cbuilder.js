'use strict';

const MINUTE = 60 * 1000;
const HOUR = 60 * MINUTE;
const DAY = 24 * HOUR;

/**
 * Settings of the CBuilder sign-up, login and analytics endpoints.
 *
 * Rate limits are fixed windows. `ip` limits count per visitor (never per CBuilder server) and `email` limits
 * count per address. Successful logins and activations are not counted.
 */
module.exports = {
  // How long a delivered analytics event stays reserved for the session that received it.
  eventLeaseMs: 2 * MINUTE,
  // Events nobody acknowledged within this window are dropped. `cbuilderActivatedAt` is kept.
  eventRetentionMs: 7 * DAY,

  rateLimits: {
    registration: {
      ip: { max: 30, windowMs: HOUR },
      email: { max: 5, windowMs: HOUR }
    },
    resend: {
      ip: { max: 30, windowMs: HOUR },
      email: { max: 3, windowMs: 15 * MINUTE }
    },
    login: {
      ip: { max: 50, windowMs: 15 * MINUTE },
      email: { max: 10, windowMs: 15 * MINUTE }
    },
    activation: {
      ip: { max: 30, windowMs: 15 * MINUTE }
    }
  }
};
