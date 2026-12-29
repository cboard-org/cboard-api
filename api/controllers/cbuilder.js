const net = require('net');
const validator = require('validator');

const User = require('../models/User');
const auth = require('../helpers/auth');
const { APP_LANGS } = require('../constants');
const { findIpLocation, isLocalIp } = require('../helpers/localize');
const { consumeRateLimit, sendRateLimited } = require('../helpers/rateLimit');
const {
  claimPendingEvent,
  recordCbuilderLogin,
  acknowledgeEvent
} = require('../helpers/cbuilderEvents');
const { nev, sendVerificationMail, logMailError } = require('../mail');
const { getCbuilderOrigin } = require('../mail/cbuilder');
const {
  loginWithCredentials,
  loginWithProvider,
  registerTempUser
} = require('./user');

// Every endpoint is only for the CBuilder server.
module.exports = {
  registerCbuilderUser: withInternalKey(registerCbuilderUser),
  resendCbuilderVerification: withInternalKey(resendCbuilderVerification),
  loginCbuilderUser: withInternalKey(loginCbuilderUser),
  oauthLoginCbuilderUser: withInternalKey(oauthLoginCbuilderUser),
  claimCbuilderEvent: withInternalKey(withUser(claimCbuilderEvent)),
  acknowledgeCbuilderEvent: withInternalKey(withUser(acknowledgeCbuilderEvent))
};

const PROVIDERS = {
  google: {
    create: 'createUserFromGoogle',
    update: 'updateUserFromGoogle'
  },
  facebook: {
    create: 'createUserFromFacebook',
    update: 'updateUserFromFacebook'
  },
  apple: {
    create: 'createUserFromApple',
    update: 'updateUserFromApple'
  }
};

// An error CBuilder is expected to handle. `code` identifies the case and `message` is only informative.
class CbuilderError extends Error {
  constructor(status, code, message) {
    super(message);
    this.status = status;
    this.code = code;
  }
}

const badRequest = message =>
  new CbuilderError(400, 'INVALID_REQUEST', message);

function withInternalKey(handler) {
  return async (req, res) => {
    if (!auth.hasValidInternalApiKey(req)) {
      return res.status(401).json({
        code: 'UNAUTHORIZED',
        message: 'Not authorized to use the CBuilder endpoints.'
      });
    }
    try {
      return await handler(req, res);
    } catch (err) {
      if (err instanceof CbuilderError) {
        const { status, code, message } = err;
        return res.status(status).json({ code, message });
      }
      console.error('CBuilder endpoint error', err.name, err.code || '');
      return res.status(500).json({
        code: 'INTERNAL_ERROR',
        message: 'Something went wrong. Please try again later.'
      });
    }
  };
}

// Analytics calls act on behalf of a user, identified by their own API token besides the internal key.
function withUser(handler) {
  return async (req, res) => {
    const token = `Bearer ${req.get('X-Cboard-User-Token') || ''}`;
    if (
      !auth.verifyToken(req, token) ||
      !(await User.exists({ _id: req.auth.id }))
    ) {
      throw new CbuilderError(
        403,
        'INVALID_USER_TOKEN',
        'The user token is missing or not valid.'
      );
    }
    return handler(req, res, req.auth.id);
  };
}

const isNonBlankString = value =>
  typeof value === 'string' && value.trim().length > 0;

function parseEmail(value) {
  // Cboard trims emails and keeps their case. Both products share the accounts, so this has to match.
  const email = typeof value === 'string' ? value.trim() : '';
  if (!validator.isEmail(email)) throw badRequest('A valid email is required.');
  return email;
}

// The location service only handles IPv4.
function getLocationIp(req) {
  const ip = auth.getVisitorIp(req);
  return ip && net.isIPv4(ip) && !isLocalIp(ip) ? ip : null;
}

async function getVisitorLocation(req) {
  const ip = getLocationIp(req);
  if (!ip) return undefined;
  try {
    return await findIpLocation(ip);
  } catch (err) {
    console.error('Unable to locate visitor', err.message);
    return undefined;
  }
}

async function registerCbuilderUser(req, res) {
  const { name, password, isTermsAccepted, locale } = req.body;
  const email = parseEmail(req.body.email);
  if (!isNonBlankString(name)) throw badRequest('Name is required.');
  if (typeof password !== 'string' || !password.length)
    throw badRequest('Password is required.');
  if (isTermsAccepted !== true)
    throw badRequest('Terms of use and privacy policy must be accepted.');
  if (locale !== undefined && !APP_LANGS.includes(locale))
    throw badRequest('Locale is not supported.');

  const ip = auth.getVisitorIp(req);
  const limit = await consumeRateLimit('registration', { ip, email });
  if (!limit.allowed) return sendRateLimited(res, limit);

  // Fails before storing anything if links cannot be built.
  getCbuilderOrigin();

  const { existingUser, tempUser } = await registerTempUser({
    name: name.trim(),
    email,
    password,
    ...(locale && { locale }),
    location: await getVisitorLocation(req),
    isFirstLogin: true,
    signupSource: 'cbuilder',
    termsAcceptedAt: new Date()
  });

  if (existingUser) {
    throw new CbuilderError(
      409,
      'CBOARD_ACCOUNT_EXISTS',
      'This email already has a Cboard account. Sign in or recover the password.'
    );
  }
  if (!tempUser) throw verificationPending();

  try {
    await sendVerificationMail(tempUser);
  } catch (err) {
    logMailError('CBuilder verification email failed:', err);
    throw new CbuilderError(
      502,
      'VERIFICATION_EMAIL_FAILED',
      'The account is pending but the verification email could not be sent. Request it again.'
    );
  }

  return res.status(202).json({
    success: 1,
    message:
      'An email has been sent to you. Please check it to verify your account.'
  });
}

function verificationPending() {
  return new CbuilderError(
    409,
    'VERIFICATION_PENDING',
    'This email has a registration waiting for verification. Check the inbox or request the email again.'
  );
}

async function resendCbuilderVerification(req, res) {
  const email = parseEmail(req.body.email);

  const ip = auth.getVisitorIp(req);
  const limit = await consumeRateLimit('resend', { ip, email });
  if (!limit.allowed) return sendRateLimited(res, limit);

  // Neither the response nor its timing can tell whether the email has a registration, so it does not wait.
  resendPendingMail(email);

  return res.status(202).json({
    success: 1,
    message:
      'If this email has a registration waiting for verification, the email was sent again.'
  });
}

// Sends the original link again. The token is not replaced, so repeated requests cannot break a working link.
async function resendPendingMail(email) {
  try {
    const tempUser = await nev.findPendingUser(email);
    if (tempUser) await sendVerificationMail(tempUser);
  } catch (err) {
    logMailError('Verification email resend failed:', err);
  }
}

async function loginCbuilderUser(req, res) {
  const { password } = req.body;
  // The format is not validated: old accounts could have been created with any value.
  if (!isNonBlankString(req.body.email)) throw badRequest('Email is required.');
  const email = req.body.email.trim();
  if (typeof password !== 'string' || !password.length)
    throw badRequest('Password is required.');

  // Only failed attempts count.
  const ip = auth.getVisitorIp(req);
  const limit = await consumeRateLimit('login', { ip, email });
  if (!limit.allowed) return sendRateLimited(res, limit);

  const user = await loginWithCredentials(email, password, getLocationIp(req));
  if (!user) {
    throw new CbuilderError(
      401,
      'INVALID_CREDENTIALS',
      'Wrong email or password.'
    );
  }
  await limit.refund();

  const cbuilder = await recordCbuilderLogin(user.id, 'email');
  return res.status(200).json({ ...user, cbuilder });
}

// Keeps only the known fields of the profile CBuilder received from the provider, with a single email.
function parseProfile(profile) {
  if (!profile || !isNonBlankString(profile.id))
    throw badRequest('Provider profile id is required.');

  const text = value => (typeof value === 'string' ? value : undefined);
  const email = profile.email ? parseEmail(profile.email) : null;
  const photos = Array.isArray(profile.photos) ? profile.photos : [];

  return {
    id: profile.id,
    email,
    // CBuilder has to state it explicitly, based on what the provider asserted.
    emailVerified: profile.emailVerified === true,
    emails: email ? [{ value: email }] : [],
    displayName: text(profile.displayName),
    gender: text(profile.gender),
    photos: photos.filter(photo => photo && text(photo.value))
  };
}

async function oauthLoginCbuilderUser(req, res) {
  const provider = req.swagger.params.provider.value;
  if (!Object.prototype.hasOwnProperty.call(PROVIDERS, provider))
    throw badRequest('Provider is not supported.');

  const { accessToken } = req.body;
  if (!isNonBlankString(accessToken))
    throw badRequest('Access token is required.');
  const profile = parseProfile(req.body.profile);

  const user = await loginWithProvider(
    getLocationIp(req),
    provider,
    accessToken,
    profile,
    linkOrCreateUser
  );

  const cbuilder = await recordCbuilderLogin(user.id, provider);
  return res.status(200).json({ ...user, cbuilder });
}

const isDuplicatedEmailError = err =>
  err.code === 11000 ||
  (err.name === 'ValidationError' &&
    !!err.errors.email &&
    err.errors.email.message === 'Email already exists');

/**
 * Finds the account for a provider login that is not linked to any user yet.
 *
 * An existing account is only linked if the provider proved the ownership of the email. Otherwise anyone could take
 * over an account by using its email in a provider that does not verify it.
 */
async function linkOrCreateUser(accessToken, profile, provider) {
  const { email, emailVerified } = profile;
  if (!email) {
    throw new CbuilderError(
      422,
      'PROVIDER_EMAIL_REQUIRED',
      'The provider did not share an email address.'
    );
  }

  const { create, update } = PROVIDERS[provider];
  const mergedProfile = { ...profile, accessToken };

  const link = async existingUser => {
    if (!emailVerified) {
      throw new CbuilderError(
        409,
        'CBOARD_ACCOUNT_EXISTS',
        'This email already has a Cboard account. Sign in to it instead.'
      );
    }
    return User[update](mergedProfile, existingUser);
  };

  const existingUser = await User.findOne({ email }).exec();
  if (existingUser) return link(existingUser);

  // Without proof of ownership, creating the account would lock out whoever is verifying the email.
  if (!emailVerified && (await nev.findPendingUser(email)))
    throw verificationPending();

  let user;
  try {
    user = await User[create](mergedProfile, null, {
      signupSource: 'cbuilder'
    });
  } catch (err) {
    if (!isDuplicatedEmailError(err)) throw err;
    // Another login or an email confirmation created the account in the meantime.
    const createdUser = await User.findOne({ email }).exec();
    if (!createdUser) throw err;
    return createdUser[provider].id === profile.id
      ? createdUser
      : link(createdUser);
  }

  if (emailVerified) {
    // The pending password was never verified: its link must stop working. The unique email already prevents it
    // from being promoted, so a failure here does not affect the login.
    await nev
      .removePendingUser(email)
      .catch(err => console.error('Unable to remove pending user', err.message));
  }
  return user;
}

async function claimCbuilderEvent(req, res, userId) {
  return res.status(200).json({ cbuilder: await claimPendingEvent(userId) });
}

async function acknowledgeCbuilderEvent(req, res, userId) {
  const { eventId } = req.body;
  if (!validator.isUUID(String(eventId)))
    throw badRequest('A valid eventId is required.');

  // Repeating it is harmless, so an event that is not pending anymore is also a success.
  const acknowledged = await acknowledgeEvent(userId, String(eventId));
  return res.status(200).json({ success: 1, acknowledged });
}
