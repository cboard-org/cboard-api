const moment = require('moment');
const crypto = require('crypto');
const bcrypt = require('bcryptjs');
const jwt = require('jsonwebtoken');
const { OAuth2Client } = require('google-auth-library');

const { paginatedResponse } = require('../helpers/response');
const { getORQuery } = require('../helpers/query');
const User = require('../models/User');
const ResetPassword = require('../models/ResetPassword');
const Settings = require('../models/Settings');
const { nev, sendVerificationMail, deliverConfirmationMail, logMailError } = require('../mail');
const auth = require('../helpers/auth');
const { findIpLocation, isLocalIp } = require('../helpers/localize');
const { verifyAppleIdToken } = require('../helpers/appleAuth');
const { consumeRateLimit, sendRateLimited } = require('../helpers/rateLimit');
const Subscribers = require('../models/Subscribers');

const config = require('../../config');
const { CBOARD_PROD_URL, CBOARD_QA_URL, LOCALHOST_PORT_3000_URL } = config;

module.exports = {
  createUser: createUser,
  activateUser: activateUser,
  listUser: listUser,
  removeUser: removeUser,
  getUser: getUser,
  updateUser: updateUser,
  loginUser: loginUser,
  logoutUser: logoutUser,
  getMe: getMe,
  facebookLogin: facebookLogin,
  googleLogin: googleLogin,
  appleLogin,
  googleIdTokenLogin,
  forgotPassword: forgotPassword,
  storePassword: storePassword,
  proxyOauth: proxyOauth,
  // Shared with the CBuilder controller
  loginWithCredentials,
  loginWithProvider,
  registerTempUser,
};

const USER_MODEL_ID_TYPE = {
  facebook: 'facebook.id',
  google: 'google.id',
  apple: 'apple.id'
};

function mapLeanBoardIds(boards) {
  if (!Array.isArray(boards)) return boards;
  return boards.map(board => {
    if (!board || typeof board !== 'object' || !board._id) return board;
    const { _id, __v, ...rest } = board;
    return { ...rest, id: _id };
  });
}

async function getSettings(user) {
  let settings = null;

  try {
    settings = await Settings.getOrCreate({ id: user.id || user._id });
    delete settings.user;
  } catch (e) { }

  return settings;
}

async function getSubscriber(user) {
  let subscriber = null;
  try {
    subscriber = await Subscribers.getByUserId({id: user.id || user._id })
  } catch(e){}



  if(subscriber){
    const product = {
      title: subscriber.product?.title,
      billingPeriod: subscriber.product?.billingPeriod,
      price: subscriber.product?.price
    }
    return {
      id: subscriber._id,
      status: subscriber.status,
      expiryDate: subscriber.transaction?.expiryDate || null,
      product
    }
  }

  return {};
}

// The fields a sign-up may set. Every other field of a new account, its role
// included, starts at the schema's default.
const SIGNUP_FIELDS = [
  'name',
  'email',
  'password',
  'birthdate',
  'locale',
  'location'
];

/**
 * Creates the pending user of a registration, for Cboard and CBuilder.
 *
 * @param {object} fields - user fields, with the password in plain text
 * @param {object} tempFields - fields stored only while the user is pending
 * @returns {Promise<{ existingUser: object|null, tempUser: object|null }>} both are null if the email already has a
 *   pending registration, which is left untouched
 */
function registerTempUser(fields, tempFields) {
  return new Promise((resolve, reject) => {
    nev.createTempUser(
      new User(fields),
      (err, existingUser, tempUser) => {
        if (err) return reject(err);
        resolve({ existingUser, tempUser });
      },
      tempFields
    );
  });
}

async function createUser(req, res) {
  const fields = { isFirstLogin: true };
  SIGNUP_FIELDS.forEach(field => {
    if (req.body[field] !== undefined) fields[field] = req.body[field];
  });

  try {
    if(!isLocalIp(req.ip))
      fields.location = await findIpLocation(req.ip);
  } catch (error) {
    console.error(error.message);
  }

  let domain = req.headers.origin;
  //if origin is private insert default hostname
  if (![CBOARD_PROD_URL, CBOARD_QA_URL, LOCALHOST_PORT_3000_URL].includes(domain)) {
    domain = CBOARD_PROD_URL;
  }

  let registration;
  try {
    registration = await registerTempUser(fields, { verificationOrigin: domain });
  } catch (err) {
    return res.status(404).json({
      message: err.message
    });
  }

  const { existingUser, tempUser } = registration;
  // user already exists in persistent collection
  if (existingUser) {
    return res.status(409).json({
      message:
        'You have already signed up and confirmed your account. Did you forget your password?'
    });
  }
  // user already exists in temporary collection!
  if (!tempUser) {
    return res.status(409).json({
      message:
        'You have already signed up. Please check your email to verify your account.'
    });
  }

  try {
    await sendVerificationMail(tempUser);
  } catch (err) {
    logMailError('Verification email failed:', err);
    return res.status(500).json({
      message: 'ERROR: sending verification email FAILED'
    });
  }

  return res.status(200).json({
    success: 1,
    // The activation code goes out by email. The response repeats it only
    // where the configuration asks for it: a field that is undefined is left
    // out of the JSON.
    url: config.signUpReturnsActivationCode
      ? tempUser[nev.options.URLFieldName]
      : undefined,
    message:
      'An email has been sent to you. Please check it to verify your account.'
  });
}

async function proxyOauth(req, res) {
  if (!auth.hasValidInternalApiKey(req)) {
    return res.status(401).json({
      message: 'Not authorized to use the OAuth proxy endpoint.'
    });
  }

  const {accessToken, refreshToken, profile} = req.body;
  const provider = req.swagger.params.provider.value;
  return passportLogin('', provider, accessToken, refreshToken, profile, (req, authRes) => {
    res.json(authRes);
  })
}

/**
 * Logs in the user linked to a provider profile and builds the login response.
 *
 * @param {string|null} ip - visitor IP, or null if it is unknown
 * @param {Function} resolveUser - links or creates the user when no account has this provider ID
 */
async function loginWithProvider(ip, type, accessToken, profile, resolveUser) {
  const propertyId = USER_MODEL_ID_TYPE[type];
  let user = await User.findOne({ [propertyId]: profile.id })
    .populate('communicators')
    .populate({ path: 'boards', options: { lean: true } })
    .exec();

  if (!user) {
    user = await resolveUser(accessToken, profile, type);
    await user.populate([
      'communicators',
      { path: 'boards', options: { lean: true } }
    ]);
  }

  if (ip !== null && (!user.location || !user.location.country))
    try {
      await updateUserLocation(ip, user);
    } catch (error) {
      console.error(error.message);
    }

  const { _id: userId, email } = user;
  await User.touchLastLogin(userId);
  const tokenString = auth.issueToken({
    id: userId,
    email
  });

  const settings = await getSettings(user);
  const subscriber = await getSubscriber(user);

  const userJSON = user.toJSON();
  userJSON.boards = mapLeanBoardIds(userJSON.boards);
  return {
    ...userJSON,
    settings,
    subscriber,
    authToken: tokenString
  };
}

// Login from Facebook, Google or Apple
async function passportLogin(ip, type, accessToken, refreshToken, profile, done) {
  try {
    const response = await loginWithProvider(ip, type, accessToken, profile, createOrUpdateUser);
    done(null, response);
  } catch (err) {
    console.error('Passport Login error', err);
    return done(err);
  }
}

async function facebookLogin(req, accessToken, refreshToken, profile, done) {
  const ip = req.ip;
  return passportLogin(ip, 'facebook', accessToken, refreshToken, profile, done);
}

async function googleLogin(req, accessToken, refreshToken, profile, done) {
  const ip = req.ip;
  return passportLogin(ip, 'google', accessToken, refreshToken, profile, done);
}

async function appleLogin(req, accessToken, refreshToken, idToken, profile, done) {
  let decodedUser;
  try {
    // Accept both the native app bundle id and the web Services id as valid
    // audiences, since Apple sets `aud` to whichever client initiated sign-in.
    const audiences = [
      process.env.APPLE_APP_CLIENT_ID,
      `${process.env.APPLE_TEAM_ID}.${process.env.APPLE_APP_CLIENT_ID}`
    ].filter(Boolean);

    decodedUser = await verifyAppleIdToken(idToken, audiences);
  } catch (err) {
    console.error('Apple identity token verification failed:', err.message);
    return done(new Error('Invalid Apple identity token'));
  }

  const appleProfile = {
    id: decodedUser.sub,
    accessToken: accessToken,
    gender: null,
    displayName: profile?.fullName?.nickName,
    name: profile?.name?.givenName,
    lastname: profile?.name?.familyName,
    email: decodedUser.email,
    emails: profile?.emails || [{value: decodedUser.email}],
    photos: profile?.photos?.map(photo => photo.value)
  };
  const ip = req.ip;
  return passportLogin(ip, 'apple', accessToken, refreshToken, appleProfile, done);
}

async function googleIdTokenLogin(req, res) {
  const client = new OAuth2Client();
  const id_token = req.query.id_token;
  async function verify() {
    const ticket = await client.verifyIdToken({
      idToken: id_token,
      audience: [process.env.GOOGLE_FIREBASE_SIGN_IN_APP_ID, process.env.GOOGLE_FIREBASE_WEB_CLIENT_ID]
      // Or, if multiple clients access the backend:
      //[CLIENT_ID_1, CLIENT_ID_2, CLIENT_ID_3]
    });
    return ticket.getPayload();
  }
  try {
    const profile = await verify();
    const googleProfile = {
      id: profile.sub,
      accessToken: id_token,
      gender: null,
      displayName: profile.name,
      name: profile?.given_name,
      lastname: profile?.family_name,
      email: profile.email,
      emails: [{ value: profile.email }],
      photos: [{ value: profile.picture }]
    };
    await googleLogin(req, id_token, null, googleProfile, (err, response) => {
      if (err) {
        console.error(err);
        res.status(500).json({message: "Something went wrong on Google Id Token login"});
        return;
      }
      if (response.authToken) res.json(response);
    });
  } catch (err) {
    console.error(err);
    res.status(500).json({message: "Something went wrong on Google Id Token login"});
    return;
  }
}

async function createOrUpdateUser(accessToken, profile, type = 'facebook') {
  const fnMap = {
    facebook: {
      create: 'createUserFromFacebook',
      update: 'updateUserFromFacebook'
    },
    google: {
      create: 'createUserFromGoogle',
      update: 'updateUserFromGoogle'
    },
    apple: {
      create: 'createUserFromApple',
      update: 'updateUserFromApple'
    },
  };

  const mergedProfile = { ...profile, accessToken };
  const emails = profile.emails.map(email => email.value);
  const existingUser = await User.findOne({ email: { $in: emails } }).exec();

  const userModelFn = existingUser ? fnMap[type].update : fnMap[type].create;
  const user = await User[userModelFn](mergedProfile, existingUser);

  return user;
}

async function activateUser(req, res) {
  const url = req.swagger.params.url.value;

  // Only failed attempts count, so shared networks are not limited by valid activations.
  const limit = await consumeRateLimit('activation', { ip: auth.getVisitorIp(req) });
  if (!limit.allowed) return sendRateLimited(res, limit);

  const user = await new Promise(resolve => {
    nev.confirmTempUser(url, (err, confirmedUser) => {
      if (err) console.error('Activation failed:', err.code || err.name);
      resolve(confirmedUser);
    });
  });

  if (!user) {
    return res.status(404).json({
      message: 'ERROR: confirming your temporary user FAILED, please try to login again',
      error: 'ERROR: confirming your temporary user FAILED, please try to login again'
    });
  }

  await limit.refund();
  // The account is active at this point, whatever happens to this email.
  deliverConfirmationMail(user);

  return res.status(200).json({
    success: 1,
    userid: user._id,
    message: 'CONFIRMED!'
  });
}

async function listUser(req, res) {
  const { search = '' } = req.query;
  const searchFields = ['name', 'author', 'email'];
  const query =
    search && search.length ? getORQuery(searchFields, search, true) : {};

  const response = await paginatedResponse(
    User,
    {
      query
    },
    req.query
  );

  return res.status(200).json(response);
}

async function removeUser(req, res) {
  const id = req.swagger.params.id.value;
  try {
    const users = await User.findByIdAndDelete(id);
    return res.status(200).json(users);
  } catch (err) {
    return res.status(404).json({
      message: 'User not found. User Id: ' + id
    });
  }
}

async function getUser(req, res) {
  const id = req.swagger.params.id.value;

  if (!req.user.isAdmin && req.auth.id !== id) {
    return res.status(403).json({
      message: 'You are not authorized to get this user.'
    });
  }

  try {
    const user = await User.findById(id).exec();

    if (!user) {
      return res.status(404).json({
        message: `User does not exist. User Id: ${id}`
      });
    }

    const settings = await getSettings(user);
    const response = {
      ...user.toJSON(),
      settings
    };

    return res.status(200).json(response);
  } catch (err) {
    return res.status(500).json({
      message: 'Error getting user.',
      error: err.message
    });
  }
}

const UPDATEABLE_FIELDS = [
  'email',
  'name',
  'birthdate',
  'locale',
  'location',
  'isFirstLogin'
]

async function updateUser(req, res) {
  const id = req.swagger.params.id.value;

  if (!req.user.isAdmin && req.auth.id !== id) {
    return res.status(403).json({
      message: 'You are not authorized to update this user.'
    })
  }

  let user;
  try {
    user = await User.findById(id).exec();
  } catch (err) {
    return res.status(500).json({
      message: 'Error updating user. ',
      error: err.message
    });
  }
  if (!user) {
    return res.status(404).json({
      message: 'Unable to find user. User Id: ' + id
    });
  }
  for (let key in req.body) {
    if (UPDATEABLE_FIELDS.includes(key)) {
      // Only an admin changes an account's email. A profile update from
      // anyone else keeps the stored one and applies the other fields.
      if (key === 'email' && !req.user.isAdmin) continue;

      if (key === 'location') {
        if ((user.location && user.location.country) || isLocalIp(req.ip)) continue;
        try {
          req.body.location = await findIpLocation(req.ip);
        } catch (error) {
          console.error(error.message);
          continue;
        }
      }

      user[key] = req.body[key];
    }
  }
  try {
    const dbUser = await user.save();
    if (!dbUser) {
      return res.status(404).json({
        message: 'Unable to find user. User id: ' + id
      });
    }
    return res.status(200).json(user);
  }
  catch (e) {
    return res.status(500).json({
      message: 'Error saving user. ',
      error: e.message
    });
  }
}

/**
 * Authenticates a confirmed user and builds the login response.
 *
 * @param {string|null} ip - visitor IP, or null if it is unknown
 * @returns {Promise<object|null>} null if the credentials are not valid
 */
async function loginWithCredentials(email, password, ip) {
  // Anything else could be interpreted as a query operator.
  if (typeof email !== 'string' || typeof password !== 'string') return null;

  let user;
  try {
    user = await User.authenticate(email, password);
  } catch (error) {
    return null;
  }
  if (!user) return null;

  const userId = user._id;
  await User.touchLastLogin(userId);

  const tokenString = auth.issueToken({
    email,
    id: userId
  });

  if (ip !== null && (!user.location || !user.location.country))
    try {
      await updateUserLocation(ip, user);
    } catch (error) {
      console.error(error.message);
    }

  const settings = await getSettings(user);
  const subscriber = await getSubscriber(user);

  const userJSON = user.toJSON();
  userJSON.boards = mapLeanBoardIds(userJSON.boards);
  return {
    ...userJSON,
    settings,
    subscriber,
    birthdate: moment(user.birthdate).format('YYYY-MM-DD'),
    authToken: tokenString
  };
}

async function loginUser(req, res) {
  const { email, password } = req.body;
  const response = await loginWithCredentials(email, password, req.ip);

  if (!response) {
    return res.status(401).json({
      message: 'Wrong email or password.'
    });
  }

  req.session.userId = response.id;
  return res.status(200).json(response);
}

async function updateUserLocation(ip, user) {
  if ((!user.location || !user.location.country) && !isLocalIp(ip)) {
    try {
      const newLocation = await findIpLocation(ip);
      if (newLocation && newLocation.country) {
        user.location = newLocation;
        try {
          const dbUser = await user.save();
          if (!dbUser) {
            user.location = null;
            console.log("Unable to find user on the DB")
            return;
          }
        }
        catch (err) {
          console.log("Error saving user location", err)
          user.location = null;
          return;
        }
      }
    }
    catch (error) {
      console.error(error.message);
    }
  }
}


function logoutUser(req, res) {
  if (req.session) {
    // delete session object
    req.session.destroy(err => {
      if (err) {
        return res.status(500).json({
          message: 'Error removing session .',
          error: err.message
        });
      }
    });
  }

  return res.status(200).json({
    message: 'User successfully logout'
  });
}

async function getMe(req, res) {
  if (!req.user) {
    return res
      .status(400)
      .json({ message: 'Are you logged in? Is bearer token present?' });
  }

  const settings = await getSettings(req.user);
  const response = { ...req.user, settings };

  return res.status(200).json(response);
}

async function forgotPassword(req, res) {
  const { email } = req.body;
  try {
    const user = await User.findOne({ email: { $in: email } }).exec();
    if (!user) {
      return res.status(404).json({
        message: 'No user found with that email address. Check your input.'
      });
    }
    const resetPassword = await ResetPassword.findOne({
      userId: user.id,
      status: false
    }).exec();
    if (resetPassword) {
      //remove entry if exist
      await ResetPassword.deleteOne({ _id: resetPassword.id });
    }
    //creating the token to be sent to the forgot password form
    const token = crypto.randomBytes(32).toString('hex');
    //hashing the password to store in the db node.js
    bcrypt.genSalt(8, function (err, salt) {
      bcrypt.hash(token, salt, async function (err, hash) {
        const item = new ResetPassword({
          userId: user.id,
          resetPasswordToken: hash,
          resetPasswordExpires: moment.utc().add(86400, 'seconds'),
          status: false
        });
        try {
          await item.save();
        } catch (err) {
          return res.status(500).json({
            message: 'ERROR: create reset password FAILED ',
            error: err.message
          });
        }
        //sending mail to the user where he can reset password.
        //User id, the token generated and user domain are sent as params in a link

        let domain = req.headers.origin;

        const isValidDomain = domain =>
        [CBOARD_PROD_URL, CBOARD_QA_URL, LOCALHOST_PORT_3000_URL].includes(domain);
        //if origin is private insert default hostname
        if (!domain || !isValidDomain(domain)) {
          domain = CBOARD_PROD_URL;
        }

        nev.sendResetPasswordEmail(user.email, domain, user.id, token, function (err) {
          if (err) {
            return res.status(500).json({
              message: 'ERROR: sending reset your password email FAILED ',
              error: err.message
            });
          } else {
            const response = {
              success: 1,
              message: 'Success! Check your mail to reset your password.'
            };
            if (config.env !== 'production') {
              response.userid = user.id;
              response.url = token;
            }
            return res.status(200).json(response);
          }
        });
      });
    });
  } catch (err) {
    return res.status(500).json({
      message: 'Error resetting user password.',
      error: err.message
    });
  }
}
async function storePassword(req, res) {
  const { userid, password, token } = req.body;

  // One answer for every way a reset link can be wrong, so the response does
  // not say which part failed.
  const rejectLink = () =>
    res.status(400).json({
      message: 'This reset link is not valid or has expired. Request a new one.'
    });

  if (typeof password !== 'string' || !password.length) {
    return res.status(400).json({
      message: 'A new password is required.'
    });
  }
  if (
    typeof userid !== 'string' ||
    typeof token !== 'string' ||
    !token.length
  ) {
    return rejectLink();
  }

  try {
    const resetPassword = await ResetPassword.findOne({
      userId: userid,
      status: false
    }).exec();
    if (!resetPassword || !resetPassword.resetPasswordToken) {
      return rejectLink();
    }

    const isTokenValid = await bcrypt.compare(
      token,
      resetPassword.resetPasswordToken
    );
    const isExpired =
      !resetPassword.resetPasswordExpires ||
      moment.utc().isAfter(resetPassword.resetPasswordExpires);
    if (!isTokenValid || isExpired) {
      return rejectLink();
    }

    const hash = await bcrypt.hash(password, 8);

    // A link works once: take the request out before changing the password,
    // so a second call with the same token finds nothing.
    const { deletedCount } = await ResetPassword.deleteOne({
      _id: resetPassword._id,
      status: false
    });
    if (deletedCount !== 1) {
      return rejectLink();
    }

    const user = await User.findOneAndUpdate(
      { _id: userid },
      { password: hash }
    );
    if (!user) {
      return res.status(404).json({
        message: 'No user found with that ID.'
      });
    }

    return res.status(200).json({
      success: 1,
      url: token,
      message: 'Success! We have reset your password.'
    });
  } catch (err) {
    return res.status(500).json({
      message: 'Error resetting user password.',
      error: err.message
    });
  }
}
