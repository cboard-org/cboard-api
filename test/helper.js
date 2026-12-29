//Require the dev-dependencies
const chai = require('chai');
const { Express } = require('express');
const mongoose = require('mongoose');
const { token } = require('morgan');
var request = require('supertest');
const User = require('../api/models/User');
const should = chai.should();
const uuid = require('uuid');
const Subscription = require('../api/models/Subscription');

const Subscriber = require('../api/models/Subscribers');
const nock = require('nock');
const moment = require('moment');

/**helper nodemailer-mock
 *
 * Prepare nodemailer-mock for not sent emails.
 * @typedef {Object} prepareNodemailerMock

/**
 * Create a test user and generate a token for them.
 *
 * @param {bool} isDisabling -optional to disable mock after use it
 * @returns {void}
 */
function prepareNodemailerMock(isDisabling = 0) {
  const mockery = require('mockery');
  const nodemailerMock = require('nodemailer-mock');
  if (isDisabling) {
    mockery.disable();
    return;
  }

  mockery.enable({
    warnOnReplace: false,
    warnOnUnregistered: false,
  });

  mockery.registerMock('nodemailer', nodemailerMock);
}

/**
 * Get the activation token from the last verification email sent to an address.
 * It is only sent by email, the API never returns it.
 *
 * @param {string} email
 * @returns {string|null}
 */
function getActivationToken(email) {
  const { mock } = require('nodemailer-mock');
  const tokens = mock
    .getSentMail()
    .filter(({ to }) => to === email)
    .map(({ text }) => /\/activate(?:\/|#token=)([A-Za-z0-9]+)/.exec(text))
    .filter(Boolean)
    .map(([, token]) => token);
  return tokens.length ? tokens[tokens.length - 1] : null;
}

/*should properties helper*/

const verifyListProperties = (body) => {
  body.should.be.a('object');
  body.should.to.have.all.keys(
    'total',
    'page',
    'limit',
    'offset',
    'sort',
    'search',
    'data'
  );
};

const verifyBoardProperties = (body) => {
  body.should.be.a('object');
  body.should.have.property('id');
  body.should.have.property('name');
  body.should.have.property('author');
  body.should.have.property('email');
  body.should.have.property('isPublic');
  body.should.have.property('tiles');
};

const verifyUserProperties = (user) => {
  user.should.be.a('object');
  user.should.have.property('id');
  user.should.have.property('name');
  user.should.have.property('email');
  user.should.have.property('password');
};

const verifyCommunicatorProperties = (body) => {
  body.should.to.have.all.keys(
    'id',
    'name',
    'email',
    'author',
    'rootBoard',
    'boards',
    'defaultBoardsIncluded',
    'createdAt',
    'lastEdited'
  );
};

/**
 * Data Mocks to use on test
 */

const userData = {
  name: 'cboard mocha test',
  email: 'anythingUser@cboard.io',
  password: '123456',
};

const adminData = {
  name: 'cboard admin mocha test',
  email: 'anythingAdmin@cboard.io',
  password: '123456',
};

let userForgotPassword = {
  Userid: '',
  token: '',
  password: 'newpassword',
};

const boardData = {
  id: 'root',
  name: 'home',
  author: 'cboard mocha test',
  email: userData.email,
  isPublic: true,
  hidden: false,
  tiles: [
    {
      labelKey: 'cboard.symbol.yes',
      image: '/symbols/mulberry/correct.svg',
      id: 'HJVQMR9pX5F-',
      backgroundColor: 'rgb(255, 241, 118)',
      label: 'yes',
    },
    {
      labelKey: 'symbol.descriptiveState.no',
      image: '/symbols/mulberry/no.svg',
      id: 'SkBQMRqpX5t-',
      backgroundColor: 'rgb(255, 241, 118)',
      label: 'no',
    },
  ],
};

const settingsData = {
  language: { lang: 'es-ES' },
  speech: {
    voiceURI:
      'urn:moz-tts:sapi:Microsoft Helena Desktop - Spanish (Spain)?es-ES',
    pitch: 1,
    rate: 0.75,
  },
  display: {
    uiSize: 'Large',
    fontSize: 'Standard',
    hideOutputActive: false,
    labelPosition: 'Above',
    darkThemeActive: true,
  },
  scanning: { active: false, delay: 3000, strategy: 'automatic' },
  navigation: {
    active: false,
    caBackButtonActive: false,
    quickUnlockActive: false,
    removeOutputActive: true,
    vocalizeFolders: false,
  },
};

const translateData = {
  labels: ['translate this'],
  from: 'zu-ZA',
  to: 'zh-CN',
};

const analyticsReportData = [
  {
    clientId: 'test.mocha',
    dimension: 'nthDay',
    metric: 'avgSessionDuration',
    endDate: 'today',
    mobileView: false,
    startDate: '30daysago',
  },
];

const communicatorData = {
  id: 'root',
  name: 'home',
  email: userData.email,
  author: 'cboard mocha test',
  rootBoard: 'root',
  boards: ['root'],
};

const subscriber = {
  subscriberData: {
    country: 'United States',
    status: 'not_subscribed',
    product: {
      subscriptionId: 'premium_full',
      planId: 'premium-full-features-yearly',
      title: 'Premium All Features',
      billingPeriod: '1PY',
      price: 'USD 60'
    },
  },

  transactionData: {
    className: 'Transaction',
    transactionId: 'GPA.3332-8799-5619-52658',
    state: 'approved',
    products: [
      {
        productId: 'premium_full',
      },
    ],
    platform: 'android-playstore',
    nativePurchase: {
      orderId: 'GPA.3332-8799-5619-52658',
      packageName: 'com.unicef.cboard',
      productId: 'premium_full',
      purchaseTime: 1668093831727,
      purchaseState: 0,
      purchaseToken:
        'M0cKeDsldjaskljdsljdasklj.AO-J1OyLtEdnhjRTGH5635yl3lP5bS2Wi7CN2QvBj0AvSt-1jlasdnbakuFtzIg',
      quantity: 1,
      autoRenewing: true,
      acknowledged: false,
      productIds: ['premium_full'],
      getPurchaseState: 1,
      developerPayload: '',
      accountId: '',
      profileId: '',
      signature:
        'XJcrs+pE1dCKERFuioZ2PtatZL1EWFd8Wb4CqGQctspuIJ7n9f/ohrGnABiP8HANyudNDcsoEd2+5l5vh5rNnsUIkePUzsoiFvm1M55Ag57hmdnElYyEBYUn+SSnOQcTzCM2rm2tlpedj1xRklwjH0oxFXj1QOQOsW0n/Vj2Gty5I0+Fp5XxbeMdruYB0TaToaLoRBCn4vATHVJca7M3QxZg9hT7p+aCOZoaCQ4/xBv+vD/VrdygaeGckWrMnTifX00H2fAvAoaC4OZ682dOQeVLHhYHO4RWDPlwinI/b+t8x1vQ/mKDQ4GxfFckrg/RRJco/9wGIxGd7257aF739w==',
      receipt:
        '{"orderId":"GPA.3332-8799-5619-52658","packageName":"com.unicef.cboard","productId":"premium_full","purchaseTime":1668093831727,"purchaseState":0,"purchaseToken":"afalfjihkckgdngikhkhnpfa.AO-J1OyLtExOfZpoOORV9WKUcsyfdJMfo08iEtBuHE0ovZwNK5yl3lP5bS2Wi7CN2QvBj0AvSt-1jlkwmmY8q2KxGzakuFtzIg","quantity":1,"autoRenewing":true,"acknowledged":false}',
    },
    purchaseId:
      'afalfjihkckgdngikhkhnpfa.AO-J1OyLtExOfZpoOORV9WKUcsyfdJMfo08iEtBuHE0ovZwNK5yl3lP5bS2Wi7CN2QvBj0AvSt-1jlkwmmY8q2KxGzakuFtzIg',
    purchaseDate: '2022-11-10T15:23:51.727Z',
    isPending: false,
    isAcknowledged: false,
    renewalIntent: 'Renew',
  },
  createSubscriber: async (userId) => {
    const newSubscriber = subscriber.subscriberData;
    newSubscriber.userId = userId;
    const createdSubscriber = new Subscriber(newSubscriber);
    return await createdSubscriber.save();
  },
  deleteSubscriber: async (userId) => {
    return await Subscriber.deleteMany({ userId });
  },
  mockPurchaseTokenVerification: ({
    isValidToken,
    isExpired = false,
    isBillingRetryPeriod = false,
  }) => {
    const { purchaseToken } = subscriber.transactionData.nativePurchase;
    nock('https://www.googleapis.com')
      .post('/oauth2/v4/token')
      .reply(200);
    if (isValidToken) {
      const getExpiryDateTimeStamp = () => {
        const getExpiryTimeMillis = () => {
          if (!isExpired && !isBillingRetryPeriod)
            return moment()
              .add(1, 'y')
              .valueOf();
          if (isBillingRetryPeriod)
            return moment()
              .subtract(7, 'days')
              .valueOf();

          return moment()
            .subtract(28, 'days')
            .valueOf();
        };
        return new Date(getExpiryTimeMillis()).toISOString();
      };
      const getSubscriptionState = () => {
        const ACTIVE = 'SUBSCRIPTION_STATE_ACTIVE';
        const GRACE_PERIOD = 'SUBSCRIPTION_STATE_IN_GRACE_PERIOD';
        const EXPIRED = 'SUBSCRIPTION_STATE_EXPIRED';
        if (!isExpired && !isBillingRetryPeriod) return ACTIVE;
        if (isBillingRetryPeriod) return GRACE_PERIOD;
        return EXPIRED;
      };
      const verifiedPurchaseReply = {
        kind: 'androidpublisher#subscriptionPurchase',
        regionCode: 'AR',
        latestOrderId: '',
        lineItems: [{ expiryTime: getExpiryDateTimeStamp() }],
        startTimeMillis: moment().valueOf(),
        subscriptionState: getSubscriptionState(),
        linkedPurchaseToken: 'mockPurchaseToken',
        acknowledgementState: 1,
      };
      nock(
        `https://androidpublisher.googleapis.com/androidpublisher/v3/applications/com.unicef.cboard/purchases/subscriptionsv2/tokens/${purchaseToken}`
      )
        .get('')
        .reply(200, verifiedPurchaseReply);
      return verifiedPurchaseReply;
    }
    nock(
      `https://androidpublisher.googleapis.com/androidpublisher/v3/applications/com.unicef.cboard/purchases/subscriptionsv2/tokens/${purchaseToken}`
    )
      .get('')
      .reply(400, {
        error: {
          errors: [
            { message: 'Invalid Value', domain: 'global', reason: 'invalid' },
          ],
        },
      });
  },
};

const subscription = {
  subscriptionId: 'subscription-id',
  subscriptionData: {
    name: 'mock subscription',
    status: 'active',
    platform: 'android-playstore',
    benefits: ['feature', 'feature2', 'feature3'],
    plans: [
      {
        name: 'mocked plan',
        planId: 'mocked-plan-id',
        status: 'active',
        countries: ['Argentina'],
        period: 'unlimited',
        renovation: 'anual',
      },
    ],
  },
  updateSubscriptionData: {
    name: 'mock subscription',
    status: 'active',
    platform: 'android-playstore',
    benefits: ['feature4', 'feature5', 'feature6'],
    plans: [
      {
        name: 'updated mocked plan',
        planId: 'updated-mocked-plan-id',
        status: 'active',
        countries: ['Argentina', 'Perú'],
        period: 'unlimited',
        renovation: 'anual',
      },
    ],
  },
  createSubscription: async () => {
    const { subscriptionData, subscriptionId } = subscription;
    const newSubscription = {
      ...subscriptionData,
      subscriptionId: subscriptionId,
    };
    const mockedSubscription = new Subscription(newSubscription);
    await mockedSubscription.save();
  },
  deleteSubscription: async () => {
    await Subscription.findOneAndDelete({
      subscriptionId: subscription.subscriptionId,
    });
  },
};

const gpt = {
  toEditData: { phrase: 'what you to think' } 
}

async function prepareDb() {
  await mongoose.connect('mongodb://127.0.0.1:27017/cboard-api');
  await mongoose.connection.db.dropDatabase();
  console.log('Database droped');
  return true;
}

/*generate email to create new users*/
function generateEmail() {
  return `test.${uuid.v4()}@example.com`;
}

/*clean test users*/
async function deleteMochaUsers() {
  await User.deleteMany({ name: 'cboard mocha test' });
}

/**
 * A newly created test user.
 * @typedef {Object} PrepareUserResponse
 *
 * @property {string} token
 * @property {string} userId
 * @property {string} email
 */

/**
 * Create a test user and generate a token for them.
 *
 * @param {Express} server
 *
 * @param {Object} options
 * @param {Object} options.overrides - Properties to overwrite the default
 *   user data with.
 *
 * @returns {Promise<PrepareUserResponse>}
 */
async function prepareUser(server, overrides = {}) {
  const data = {
    ...userData,
    ...overrides,
  };

  await request(server).post('/user').send(data).expect(200);

  const activateUser = await request(server)
    .post(`/user/activate/${getActivationToken(data.email)}`)
    .send('')
    .expect(200);

  const userId = activateUser.body.userid;

  // The API ignores the role on sign up
  if (data.role) await User.updateOne({ _id: userId }, { role: data.role });

  const login = await request(server)
    .post('/user/login')
    .send(data)
    .expect(200);

  const token = login.body.authToken;

  return { token, userId, email: data.email };
}

/**
 * A newly created test Communicator.
 * @typedef {Object} createCommunicatorResponse
 *
 * @property {string} communicatorid
 */

/**
 * Create a Comunicator and return an id.
 *
 * @param {Express} server
 * @param {token}  userToken
 *
 * @returns {Promise<createCommunicatorResponse>}
 */
async function createCommunicator(server, userToken) {
  const createCommunicator = await request(server)
    .post('/communicator')
    .set('Authorization', `Bearer ${userToken}`)
    .send(communicatorData)
    .expect(200);
  return createCommunicator.body.id;
}

/**
 * A newly created test Board.
 * @typedef {Object} createMochaBoard
 *
 * @property {string} BoardId
 */

/**
 * Create a test Board and return the id.
 *
 * @param {Express} server
 *
 * @param {string} token
 *
 * @param {string} [email] - Optional email to set as the board owner, should match the authenticated user's email.
 *
 * @returns {Promise<createMochaBoard>}
 */

async function createMochaBoard(server, token, email) {
  const payload = email ? { ...boardData, email } : boardData;
  const res = await request(server)
    .post('/board')
    .send(payload)
    .set('Authorization', `Bearer ${token}`);
  return res.body.id;
}

module.exports = {
  prepareNodemailerMock,
  getActivationToken,
  verifyListProperties,
  verifyBoardProperties,
  verifyUserProperties,
  verifyCommunicatorProperties,
  prepareDb,
  prepareUser,
  deleteMochaUsers,
  createCommunicator,
  createMochaBoard,
  boardData,
  communicatorData,
  adminData,
  userData,
  userForgotPassword,
  analyticsReportData,
  settingsData,
  translateData,
  subscription,
  subscriber,
  generateEmail: generateEmail,
  gpt
};
