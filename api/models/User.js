'use strict';

const mongoose = require('mongoose');
const bcrypt = require('bcryptjs');
const constants = require('../constants');
const Schema = mongoose.Schema;
const Communicator = require('./Communicator');

const oAuthTypes = ['github', 'twitter', 'facebook', 'google', 'linkedin'];

// A login only rewrites `lastlogin` when the stored value is older than this, so a burst of logins is one write.
const LAST_LOGIN_MIN_INTERVAL_MS = 60 * 60 * 1000;

const USER_SCHEMA_DEFINITION = {
  name: {
    type: String,
    default: ''
  },
  email: {
    type: String,
    unique: true,
    required: true,
    trim: true
  },
  role: {
    type: String,
    default: 'user',
    required: true,
    trim: true
  },
  birthdate: {
    type: Date,
    default: Date.now
  },
  provider: {
    type: String,
    default: ''
  },
  locale: {
    type: String,
    default: constants.DEFAULT_LANG
  },
  password: {
    type: String,
    default: ''
  },
  lastlogin: {
    type: Date,
    default: Date.now
  },
  google: {
    id: String,
    token: String,
    displayName: String,
    name: String,
    lastname: String,
    gender: String,
    email: String,
    emails: [{ type: String }],
    photos: [{ type: String }]
  },
  facebook: {
    id: String,
    token: String,
    gender: String,
    displayName: String,
    name: String,
    lastname: String,
    email: String,
    emails: [{ type: String }],
    photos: [{ type: String }]
  },
  apple: {
    id: String,
    token: String,
    gender: String,
    displayName: String,
    name: String,
    lastname: String,
    email: String,
    emails: [{ type: String }],
    photos: [{ type: String }]
  },
  resetPasswordToken: {
    type: String
  },
  resetPasswordExpires: {
    type: Date
  },
  location: {
    ip: String,
    country: String,
    countryCode: String,
    region: String,
    city: String
  },
  isFirstLogin: {
    type: Boolean,
    required: false
  },
  // Internal fields: only the server sets them and they are never returned (see INTERNAL_FIELDS).
  // Product that created the account. Set only at creation.
  signupSource: {
    type: String,
    enum: ['cbuilder']
  },
  termsAcceptedAt: {
    type: Date
  },
  // First successful CBuilder login. Absent until it happens.
  cbuilderActivatedAt: {
    type: Date
  },
  // Conversion waiting to be delivered to the browser. See helpers/cbuilderEvents.
  pendingAnalyticsEvent: {
    event: { type: String, enum: ['sign_up', 'cbuilder_activation'] },
    method: { type: String, enum: ['email', 'google', 'facebook', 'apple'] },
    eventId: String,
    createdAt: Date,
    leaseExpiresAt: Date,
    deliveries: Number
  }
};

const INTERNAL_FIELDS = [
  'signupSource',
  'termsAcceptedAt',
  'cbuilderActivatedAt',
  'pendingAnalyticsEvent'
];

const USER_SCHEMA_OPTIONS = {
  toObject: {
    virtuals: true
  },
  toJSON: {
    virtuals: true,
    versionKey: false,
    transform: function(doc, ret) {
      ret.id = ret._id;
      delete ret._id;
      delete ret.password;
      if (ret.authToken) {
        delete ret.authToken;
      }
      // Provider sign-in tokens stay on the server. No client reads them.
      ['google', 'facebook', 'apple'].forEach(provider => {
        if (ret[provider]) {
          delete ret[provider].token;
        }
      });
      if(ret.location && ret.location.ip){
        delete ret.location.ip;
      }
      INTERNAL_FIELDS.forEach(field => delete ret[field]);
    }
  },
  timestamps: true,
};

const userSchema = new Schema(USER_SCHEMA_DEFINITION, USER_SCHEMA_OPTIONS);

// Declared here instead of in the field so the temporary users collection does not inherit it.
userSchema.index({ cbuilderActivatedAt: 1 }, { sparse: true });

userSchema.virtual('communicators', {
  ref: 'Communicator',
  localField: 'email',
  foreignField: 'email'
});

userSchema.virtual('boards', {
  ref: 'Board',
  localField: 'email',
  foreignField: 'email'
});

userSchema.virtual('isAdmin').get(function() {
  return this.role === 'admin';
});

const validatePresenceOf = value => value && value.length;

/**
 * Validations
 */

// the below validations only apply if you are signing up traditionally

userSchema.path('name').validate(function(name) {
  if (this.skipValidation()) return true;
  return name.length;
}, 'Name cannot be blank');

userSchema.path('email').validate(function(email) {
  if (this.skipValidation()) return true;
  return email.length;
}, 'Email cannot be blank');

userSchema.path('email').validate(async function(email) {
  const User = mongoose.model('User');
  if (this.skipValidation()) {
    return true;
  }

  // Check only when it is a new user or when email field is modified
  if (this.isNew || this.isModified('email')) {
    const users = await User.find({ email }).exec();
    if (users.length > 0) {
      return false;
    }
  }

  return true;
}, 'Email already exists');

userSchema.path('password').validate(function(password) {
  if (this.skipValidation()) return true;

  const { facebook, google, apple } = this;
  if (facebook.token || google.token || apple.token) return true;

  return password.length;
}, 'Password cannot be blank');

/**
 * Pre-save hook
 */
userSchema.pre('save', function() {
  if (!this.isNew) return;

  const { facebook, google, apple, password } = this;
  const isValidUser =
    validatePresenceOf(password) || facebook.token || google.token || apple.token;

  if (!isValidUser && !this.skipValidation()) {
    throw new Error('Invalid password');
  }
});

/**
 * Methods
 */

userSchema.methods = {
  /**
   * Validation is not required if using OAuth
   */

  skipValidation: function() {
    return ~oAuthTypes.indexOf(this.provider);
  }
};

/**
 * Statics
 */

userSchema.statics = {
  /**
   * Records a login in `lastlogin`.
   *
   * The write is conditional (atomic, no read) on the stored value being stale, and it also bumps `updatedAt`
   * (schema timestamps), which is what lets downstream incremental syncs notice the change. It is best effort:
   * a failure is logged and never blocks the login.
   *
   * @param {ObjectId|String} userId
   * @param {Date} now
   */
  touchLastLogin: async function(userId, now = new Date()) {
    const staleBefore = new Date(now.getTime() - LAST_LOGIN_MIN_INTERVAL_MS);
    try {
      await this.updateOne(
        {
          _id: userId,
          $or: [{ lastlogin: { $lt: staleBefore } }, { lastlogin: { $exists: false } }]
        },
        { $set: { lastlogin: now } }
      );
    } catch (err) {
      console.error('Unable to record last login', err.message);
    }
  },

  /**
   * Authenticate input against database
   *
   * @param {String} email
   * @param {String} password
   * @api private
   */
  authenticate: async function(email, password) {
    const user = await this.findOne({ email: email })
      .populate('communicators')
      .populate({ path: 'boards', options: { lean: true } })
      .exec();
    if (!user) {
      const err = new Error('User not found.');
      err.status = 401;
      throw err;
    }
    const result = await bcrypt.compare(password, user.password);
    return result === true ? user : null;
  },

  updateUser: async function(user) {
    let success = false;

    try {
      await user.save();
      success = true;
    } catch {
      // A failed save leaves success as false.
    }

    return success;
  },

  getById: async function(id) {
    let user = null;

    try {
      user = await this.findById(id).exec();
    } catch {
      // A failed lookup leaves user as null.
    }

    return user ? user.toJSON() : null;
  },

  // Creates an user from a Facebook Profile (+ accessToken)
  // Returns a promise
  createUserFromFacebook: async function(profile, _existingUser, extraFields = {}) {
    const user = getUserFromProfile(profile, 'facebook', User);
    user.isFirstLogin = true;
    user.set(extraFields);
    const dbUser = await user.save();
    return dbUser;
  },

  // Creates an user from a Google Profile (+ accessToken)
  // Returns a promise
  createUserFromGoogle: async function(profile, _existingUser, extraFields = {}) {
    const user = getUserFromProfile(profile, 'google', User);
    user.isFirstLogin = true;
    user.set(extraFields);
    const dbUser = await user.save();
    return dbUser;
  },

  createUserFromApple: async function(profile, _existingUser, extraFields = {}) {
    const user = getUserFromProfile(profile, 'apple', User);
    user.isFirstLogin = true;
    user.set(extraFields);
    const dbUser = await user.save();
    return dbUser;
  },

  // Updates an user from a Facebook Profile (+ accessToken)
  // Returns a promise
  updateUserFromFacebook: async function(profile, existingUser) {
    const user = updateUserFromProfile(profile, existingUser, 'facebook');
    const dbUser = await user.save();
    return dbUser;
  },

  // Updates an user from a Google Profile (+ accessToken)
  // Returns a promise
  updateUserFromGoogle: async function(profile, existingUser) {
    const user = updateUserFromProfile(profile, existingUser, 'google');
    const dbUser = await user.save();
    return dbUser;
  },

  updateUserFromApple: async function(profile, existingUser) {
    const user = updateUserFromProfile(profile, existingUser, 'apple');
    const dbUser = await user.save();
    return dbUser;
  }
};

function getUserType(profile) {
  const photos = profile.photos || [];

  const user = {
    id: profile.id,
    token: profile.accessToken,
    gender: profile.gender,
    displayName: profile.displayName,
    name: profile.name?.givenName || 'user name',
    lastname: profile.name?.familyName || 'Name',
    email: profile.emails[0].value,
    emails: profile.emails.map(email => email.value),
    photos: photos.map(photo => photo.value)
  };

  return user;
}

function getUserFromProfile(profile, type = 'facebook', Model = User) {
  const user = new Model();

  const userType = getUserType(profile);
  user[type] = userType;
  user.name = userType.displayName || userType.name;
  user.email = userType.email;
  return user;
}

function updateUserFromProfile(profile, existingUser, type = 'facebook') {
  const userType = getUserType(profile);
  existingUser[type] = userType;

  return existingUser;
}

const User = mongoose.model('User', userSchema);

module.exports = User;
