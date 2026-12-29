'use strict';

var User = require('../models/User');
var config = require('../../config');
var mongoose = require('mongoose');
var nev = require('./email-verification')(mongoose);
var bcrypt = require('bcryptjs');
const cbuilderMail = require('./cbuilder');

// Waits between attempts to send the confirmation email.
const CONFIRMATION_RETRY_DELAYS_MS = [5 * 1000, 60 * 1000, 10 * 60 * 1000];

const nevInstance = configNev('en');

function configNev(locale) {
  var myHasher = function(password, tempUserData, insertTempUser, callback) {
    if (typeof password !== 'string' || !password.length) {
      return callback(new Error('Password cannot be blank'), null, null);
    }
    bcrypt.genSalt(8, function(err, salt) {
      if (err) return callback(err, null, null);
      bcrypt.hash(password, salt, function(err, hash) {
        if (err || !hash) {
          return callback(err || new Error('Unable to hash password'), null, null);
        }
        return insertTempUser(hash, tempUserData, callback);
      });
    });
  };

  var subject, html, text;

  switch (locale) {
    case 'en':
      subject = 'Cboard - Please confirm account';
      (html =
        'Thanks for signup to Cboard!<br>Click the following link to confirm your account:</p><p>${URL}</p><br>Thanks,<br>The Cboard team'),
        (text =
          'Thanks for signup to Cboard!. Please confirm your account by clicking the following link: ${URL}');
      break;
    case 'es':
      (subject = 'Por favor, confirma tu cuenta'),
        (html =
          'Pulsa el enlace siguiente para confirmar tu cuenta:</p><p>${URL}</p>'),
        (text =
          'Por favor, confirma tu cuenta pulsando el enlace siguiente: ${URL}');
      break;
    default:
      subject = 'Cboard - Please confirm account';
      (html =
        'Thanks for signup to Cboard!<br>Click the following link to confirm your account:</p><p>${URL}</p><br>Thanks,<br>The Cboard team'),
        (text =
          'Thanks for signup to Cboard!. Please confirm your account by clicking the following link: ${URL}');
  }
  nev.configure(
    {
      verificationURL: '${DOMAIN}/activate/${URL}',
      resetPasswordURL: '${DOMAIN}/reset/${USERID}/${URL}',
      URLLength: 16,

      // mongo-stuff
      persistentUserModel: User,
      emailFieldName: 'email',
      passwordFieldName: 'password',
      URLFieldName: 'GENERATED_VERIFYING_URL',
      expirationTime: 86400, //1 day

      // emailing options
      transportOptions: config.emailTransport,
      verifyMailOptions: {
        from: 'Do Not Reply <cboard@cboard.io>',
        subject: subject,
        html: html,
        text: text
      },
      shouldSendConfirmation: true,
      confirmMailOptions: {
        from: 'Do Not Reply <cboard@cboard.io>',
        subject: 'Cboard - Successfully verified!',
        html: '<p>Your account at Cboard has been successfully verified.</p>',
        text: 'Your account at Cboard has been successfully verified.'
      },
      resetPasswordMailOptions: {
        from: 'Do Not Reply <cboard@cboard.io>',
        subject: 'Cboard - Password reset',
        html:
          '<p>A request was submitted to reset the password of your Cboard account. </p> \
        <p>This request will expire in 24 hours. Please set a new password as soon as possible.</p> \
        <p>Please reset your account by clicking <a href = "${URL}">this link</a>. </p> \
        <p>If you are unable to do so, copy and paste the following link into your browser:</p><p>${URL}</p>',
        text:
          'A request was submitted to reset the password of your Cboard account. \
        This request will expire in 24 hours. Please set a new password as soon as possible. \
        Please reset your account by clicking ${URL} \
        If you are unable to do so, copy and paste the following link into your browser: ${URL}'
      },
      hashingFunction: myHasher
    },
    function(err, options) {
      if (err) {
        console.log(err);
        return;
      }
      console.log('configured: ' + (typeof options === 'object'));
    }
  );

  nev.generateTempUserModel(User, function(err, tempUserModel) {
    if (err) {
      console.log(err);
      return;
    }
    console.log(
      'generated temp user model: ' + (typeof tempUserModel === 'function')
    );
  });
  return nev;
};

const isFromCbuilder = user => user.signupSource === 'cbuilder';

// Origin of the Cboard app for pending users that did not store the one they signed up from.
function getDefaultCboardOrigin() {
  const { CBOARD_PROD_URL, CBOARD_QA_URL, LOCALHOST_PORT_3000_URL } = config;
  const appUrl = (process.env.CBOARD_APP_URL || '').replace(/\/+$/, '');
  const allowed = [CBOARD_PROD_URL, CBOARD_QA_URL, LOCALHOST_PORT_3000_URL];
  return allowed.includes(appUrl) ? appUrl : CBOARD_PROD_URL;
}

/**
 * Sends the activation link of a pending user, with the brand and URL of the product they signed up in.
 */
function sendVerificationMail(tempUser) {
  return new Promise((resolve, reject) => {
    const callback = err => (err ? reject(err) : resolve());
    const { email, locale } = tempUser;
    const token = tempUser[nevInstance.options.URLFieldName];

    if (isFromCbuilder(tempUser)) {
      nevInstance.sendMail(
        cbuilderMail.verificationMail({ email, locale, token }),
        callback
      );
      return;
    }
    const origin = tempUser.verificationOrigin || getDefaultCboardOrigin();
    nevInstance.sendVerificationEmail(email, origin, token, callback);
  });
}

function sendConfirmationMail(user) {
  return new Promise((resolve, reject) => {
    const callback = err => (err ? reject(err) : resolve());
    if (isFromCbuilder(user)) {
      nevInstance.sendMail(cbuilderMail.confirmationMail(user), callback);
      return;
    }
    nevInstance.sendConfirmationEmail(user.email, callback);
  });
}

// Mail errors can include the recipient or the message, so only their code is logged.
const logMailError = (description, err) =>
  console.error(description, (err && (err.code || err.responseCode)) || 'unknown');

/**
 * Sends the confirmation email in the background and retries it if it fails. The account is already active, so a
 * delivery problem is only logged. Pending retries are lost if the process restarts.
 */
async function deliverConfirmationMail(user, delays = CONFIRMATION_RETRY_DELAYS_MS) {
  try {
    await sendConfirmationMail(user);
  } catch (err) {
    logMailError(`Confirmation email failed for user ${user._id}:`, err);
    const [delay, ...remainingDelays] = delays;
    if (delay === undefined) return;
    setTimeout(() => deliverConfirmationMail(user, remainingDelays), delay).unref();
  }
}

module.exports = {
  nev: nevInstance,
  sendVerificationMail,
  deliverConfirmationMail,
  logMailError
};
