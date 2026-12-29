'use strict';

/**
 * Replaces the activation links issued while POST /user returned them in its response, and emails the new ones.
 *
 * Run it once, right after deploying the API version that stopped returning `url`:
 *
 *    node scripts/rotateActivationTokens.js --before 2027-01-15T12:00:00Z            # only counts, changes nothing
 *    node scripts/rotateActivationTokens.js --before 2027-01-15T12:00:00Z --execute
 *
 * `--before` is the moment the old version stopped serving requests. Later registrations were never exposed.
 *
 * Each link keeps its original expiration. If an email fails, run the script again: only the users that did not
 * receive the new link are processed.
 */

function parseArguments(args) {
  const beforeIndex = args.indexOf('--before');
  const before = new Date(beforeIndex >= 0 ? args[beforeIndex + 1] : NaN);
  if (isNaN(before)) throw new Error('Use --before with an ISO date');
  return { before, execute: args.includes('--execute') };
}

async function rotateActivationTokens({ before, execute }) {
  const { nev, sendVerificationMail, logMailError } = require('../api/mail');
  const { tempUserModel, expirationTime } = nev.options;
  const notExpiredSince = new Date(Date.now() - expirationTime * 1000);

  const tempUsers = await tempUserModel
    .find({
      createdAt: { $gt: notExpiredSince, $lt: before },
      replacementMailSentAt: { $exists: false }
    })
    .exec();

  const summary = { found: tempUsers.length, sent: 0, failed: 0 };
  if (!execute) return summary;

  for (const tempUser of tempUsers) {
    try {
      await nev.rotateToken(tempUser);
      await sendVerificationMail(tempUser);
      tempUser.replacementMailSentAt = new Date();
      await tempUser.save();
      summary.sent++;
    } catch (err) {
      summary.failed++;
      logMailError(`Replacement failed for pending user ${tempUser._id}:`, err);
    }
  }
  return summary;
}

async function main() {
  const options = parseArguments(process.argv.slice(2));
  require('dotenv-defaults').config();
  const connection = require('../db');
  await connection.asPromise();
  const summary = await rotateActivationTokens(options);
  console.log(options.execute ? 'Done:' : 'Dry run:', summary);
  await connection.close();
  return summary.failed ? 1 : 0;
}

if (require.main === module) {
  main()
    .then(code => process.exit(code))
    .catch(err => {
      console.error(err.message);
      process.exit(1);
    });
}

module.exports = { rotateActivationTokens };
