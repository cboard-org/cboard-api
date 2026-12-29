process.env.NODE_ENV = 'test';

const request = require('supertest');
const { expect } = require('chai');
const { mock: mailMock } = require('nodemailer-mock');

const helper = require('../helper');
const config = require('../../config');
const User = require('../../api/models/User');
const RateLimit = require('../../api/models/RateLimit');

const INTERNAL_KEY = 'cbuilder-test-key';
const PASSWORD = 'correct horse';
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;
const HOUR = 60 * 60 * 1000;

describe('CBuilder API calls', function() {
  const originalKey = config.INTERNAL_API_KEY;
  let server;
  let nev;
  let events;
  let TempUser;

  before(async function() {
    helper.prepareNodemailerMock();
    server = require('../../app');
    nev = require('../../api/mail').nev;
    events = require('../../api/helpers/cbuilderEvents');
    TempUser = nev.options.tempUserModel;
    config.INTERNAL_API_KEY = INTERNAL_KEY;
    await Promise.all([User.init(), TempUser.init()]);
  });

  beforeEach(async function() {
    await RateLimit.deleteMany({});
  });

  after(async function() {
    helper.prepareNodemailerMock(true);
    config.INTERNAL_API_KEY = originalKey;
    await helper.deleteMochaUsers();
    await RateLimit.deleteMany({});
  });

  const post = (path, body = {}, headers = {}) =>
    request(server)
      .post(path)
      .set('Authorization', `Bearer ${INTERNAL_KEY}`)
      .set(headers)
      .send(body);

  const registration = (overrides = {}) => ({
    name: helper.userData.name,
    email: helper.generateEmail(),
    password: PASSWORD,
    isTermsAccepted: true,
    ...overrides
  });

  const register = async overrides => {
    const data = registration(overrides);
    await post('/cbuilder/user', data).expect(202);
    return data;
  };

  const activate = token => request(server).post(`/user/activate/${token}`);

  const createCbuilderUser = async overrides => {
    const data = await register(overrides);
    await activate(helper.getActivationToken(data.email)).expect(200);
    return data;
  };

  const createCboardUser = async () => {
    const email = helper.generateEmail();
    await helper.prepareUser(server, { email, password: PASSWORD });
    return { email, password: PASSWORD };
  };

  const login = ({ email, password }) =>
    post('/cbuilder/login', { email, password });

  const mailsTo = email =>
    mailMock.getSentMail().filter(({ to }) => to === email);

  const waitFor = async condition => {
    for (let i = 0; i < 50; i++) {
      if (await condition()) return;
      await new Promise(resolve => setTimeout(resolve, 20));
    }
    throw new Error('Condition not met');
  };

  const oauthData = (email, overrides = {}) => ({
    accessToken: 'provider-token',
    profile: {
      id: helper.generateEmail(),
      email,
      emailVerified: true,
      displayName: helper.userData.name,
      photos: [{ value: undefined }],
      ...overrides
    }
  });

  const expireLease = email =>
    User.updateOne(
      { email },
      { $set: { 'pendingAnalyticsEvent.leaseExpiresAt': new Date(0) } }
    );

  describe('internal key', function() {
    [
      '/cbuilder/user',
      '/cbuilder/user/resend',
      '/cbuilder/login',
      '/cbuilder/login/oauth/google',
      '/cbuilder/analytics/claim',
      '/cbuilder/analytics/ack'
    ].forEach(path => {
      it(`it should reject ${path} without a valid key`, async function() {
        await request(server)
          .post(path)
          .send(registration())
          .expect(401);
        const res = await post(path, registration(), {
          Authorization: 'Bearer cbuilder-wrong-key'
        }).expect(401);
        expect(res.body.code).to.equal('UNAUTHORIZED');
      });
    });
  });

  describe('POST /cbuilder/user', function() {
    it('it should create a pending user without returning the token', async function() {
      const data = registration({ locale: 'es-ES', role: 'admin' });
      const res = await post('/cbuilder/user', data).expect(202);

      const token = helper.getActivationToken(data.email);
      expect(res.body).to.have.all.keys('success', 'message');
      expect(JSON.stringify(res.body)).to.not.include(token);

      const tempUser = await TempUser.findOne({ email: data.email }).lean();
      expect(tempUser.signupSource).to.equal('cbuilder');
      expect(tempUser.termsAcceptedAt).to.be.an.instanceof(Date);
      expect(tempUser.isFirstLogin).to.equal(true);
      expect(tempUser.role).to.equal('user');
      expect(tempUser.password).to.not.include(PASSWORD);
      expect(await User.exists({ email: data.email })).to.equal(null);
    });

    it('it should send a CBuilder link in the language of the user', async function() {
      const { email } = await register({ locale: 'es-ES' });
      const [mail] = mailsTo(email);
      const link = `${
        new URL(config.CBUILDER_API_URL).origin
      }/es-ES/activate#token=${helper.getActivationToken(email)}`;
      expect(mail.subject).to.equal('Confirma tu cuenta de Cboard AI Builder');
      expect(mail.html).to.include(link);
      expect(mail.text).to.include(link);
      expect(mail.text).to.include('24 horas');
    });

    it('it should not affect the email of Cboard users', async function() {
      await register();
      const { email } = await createCboardUser();
      const [verification] = mailsTo(email);
      expect(verification.subject).to.equal('Cboard - Please confirm account');
      expect(verification.text).to.include(`${config.CBOARD_PROD_URL}/activate/`);
    });

    [
      ['a blank name', { name: ' ' }],
      ['an invalid email', { email: 'nope' }],
      ['an email that is a query', { email: { $ne: null } }],
      ['no password', { password: '' }],
      ['terms not accepted', { isTermsAccepted: false }],
      ['terms that are not a boolean', { isTermsAccepted: 'true' }],
      ['an unknown locale', { locale: 'xx-XX' }]
    ].forEach(([description, overrides]) => {
      it(`it should reject ${description}`, async function() {
        const res = await post('/cbuilder/user', registration(overrides));
        expect(res.status).to.equal(400);
        expect(res.body.code).to.equal('INVALID_REQUEST');
      });
    });

    it('it should reject the email of an existing Cboard account', async function() {
      const { email } = await createCboardUser();
      const res = await post('/cbuilder/user', registration({ email }));
      expect(res.status).to.equal(409);
      expect(res.body.code).to.equal('CBOARD_ACCOUNT_EXISTS');
    });

    it('it should preserve a registration pending in Cboard', async function() {
      const email = helper.generateEmail();
      await request(server)
        .post('/user')
        .send({ ...helper.userData, email })
        .expect(200);
      const before = await TempUser.findOne({ email }).lean();

      const res = await post('/cbuilder/user', registration({ email }));
      expect(res.status).to.equal(409);
      expect(res.body.code).to.equal('VERIFICATION_PENDING');
      expect(await TempUser.findOne({ email }).lean()).to.deep.equal(before);

      await activate(helper.getActivationToken(email)).expect(200);
      const session = await login({
        email,
        password: helper.userData.password
      }).expect(200);
      expect(session.body.cbuilder.event).to.equal('cbuilder_activation');
    });

    it('it should create a single registration for simultaneous requests', async function() {
      const data = registration();
      const responses = await Promise.all(
        [1, 2, 3].map(() => post('/cbuilder/user', data))
      );
      expect(responses.map(({ status }) => status).sort()).to.deep.equal([
        202,
        409,
        409
      ]);
      responses
        .filter(({ status }) => status === 409)
        .forEach(({ body }) =>
          expect(body.code).to.equal('VERIFICATION_PENDING')
        );
      expect(await TempUser.countDocuments({ email: data.email })).to.equal(1);
    });

    it('it should keep the pending user when the email fails and allow a resend', async function() {
      const data = registration();
      mailMock.setShouldFailOnce();
      const res = await post('/cbuilder/user', data).expect(502);
      expect(res.body.code).to.equal('VERIFICATION_EMAIL_FAILED');

      await post('/cbuilder/user/resend', { email: data.email }).expect(202);
      await waitFor(() => helper.getActivationToken(data.email));
      await activate(helper.getActivationToken(data.email)).expect(200);
      await login(data).expect(200);
    });

    it('it should replace an expired registration', async function() {
      const data = await register();
      const oldToken = helper.getActivationToken(data.email);
      await TempUser.collection.updateOne(
        { email: data.email },
        { $set: { createdAt: new Date(Date.now() - 25 * HOUR) } }
      );

      await register({ email: data.email, password: 'another password' });
      await activate(oldToken).expect(404);
      await activate(helper.getActivationToken(data.email)).expect(200);
      await login(data).expect(401);
      await login({ ...data, password: 'another password' }).expect(200);
    });

    it('it should limit attempts by email and by visitor IP', async function() {
      const { email } = await register();
      const { max } = config.cbuilder.rateLimits.registration.email;
      for (let i = 1; i < max; i++)
        await post('/cbuilder/user', registration({ email })).expect(409);
      const res = await post('/cbuilder/user', registration({ email }));
      expect(res.status).to.equal(429);
      expect(res.body.code).to.equal('RATE_LIMITED');
      expect(Number(res.headers['retry-after'])).to.be.greaterThan(0);

      const { ip: ipLimit } = config.cbuilder.rateLimits.registration;
      const originalMax = ipLimit.max;
      ipLimit.max = 1;
      try {
        const from = ip => ({ 'X-CBuilder-Client-IP': ip });
        await post('/cbuilder/user', registration(), from('2001:db8::1')).expect(202);
        await post('/cbuilder/user', registration(), from('2001:db8::1')).expect(429);
        await post('/cbuilder/user', registration(), from('2001:db8::2')).expect(202);
      } finally {
        ipLimit.max = originalMax;
      }
    });
  });

  describe('POST /cbuilder/user/resend', function() {
    it('it should send the same link again without extending it', async function() {
      const { email } = await register();
      const token = helper.getActivationToken(email);
      const before = await TempUser.findOne({ email }).lean();

      await post('/cbuilder/user/resend', { email }).expect(202);
      await waitFor(() => mailsTo(email).length === 2);

      expect(helper.getActivationToken(email)).to.equal(token);
      expect(await TempUser.findOne({ email }).lean()).to.deep.equal(before);
    });

    it('it should send the link of the product where the user signed up', async function() {
      const email = helper.generateEmail();
      await request(server)
        .post('/user')
        .set('Origin', config.CBOARD_QA_URL)
        .send({ ...helper.userData, email })
        .expect(200);

      await post('/cbuilder/user/resend', { email }).expect(202);
      await waitFor(() => mailsTo(email).length === 2);
      const [first, second] = mailsTo(email);
      expect(second.text).to.equal(first.text);
      expect(second.text).to.include(`${config.CBOARD_QA_URL}/activate/`);
    });

    it('it should answer the same for existing, absent and expired registrations', async function() {
      const existing = await createCboardUser();
      const expired = await register();
      await TempUser.collection.updateOne(
        { email: expired.email },
        { $set: { createdAt: new Date(Date.now() - 25 * HOUR) } }
      );
      const pending = await register();
      const emails = [
        existing.email,
        expired.email,
        helper.generateEmail(),
        pending.email
      ];
      const counts = emails.map(email => mailsTo(email).length);

      const bodies = [];
      for (const email of emails) {
        const res = await post('/cbuilder/user/resend', { email }).expect(202);
        bodies.push(res.body);
      }
      bodies.forEach(body => expect(body).to.deep.equal(bodies[0]));

      await waitFor(() => mailsTo(pending.email).length === 2);
      expect(
        emails.slice(0, 3).map(email => mailsTo(email).length)
      ).to.deep.equal(counts.slice(0, 3));
    });

    it('it should limit attempts', async function() {
      const email = helper.generateEmail();
      const { max } = config.cbuilder.rateLimits.resend.email;
      for (let i = 0; i < max; i++)
        await post('/cbuilder/user/resend', { email }).expect(202);
      await post('/cbuilder/user/resend', { email }).expect(429);
    });
  });

  describe('activation', function() {
    it('it should promote the user once and keep its fields', async function() {
      const data = await register({ locale: 'es-ES' });
      const pending = await TempUser.findOne({ email: data.email }).lean();
      const token = helper.getActivationToken(data.email);

      const responses = await Promise.all([
        activate(token),
        activate(token),
        activate(token)
      ]);
      expect(responses.map(({ status }) => status).sort()).to.deep.equal([
        200,
        404,
        404
      ]);

      const user = await User.findOne({ email: data.email }).lean();
      expect(user.signupSource).to.equal('cbuilder');
      expect(user.locale).to.equal('es-ES');
      expect(user.termsAcceptedAt).to.deep.equal(pending.termsAcceptedAt);
      expect(user.password).to.equal(pending.password);
      expect(user).to.not.have.any.keys(
        'cbuilderActivatedAt',
        'pendingAnalyticsEvent',
        'GENERATED_VERIFYING_URL'
      );
      expect(await TempUser.exists({ email: data.email })).to.equal(null);
      await activate(token).expect(404);

      await waitFor(() => mailsTo(data.email).length === 2);
      const confirmation = mailsTo(data.email)[1];
      expect(confirmation.subject).to.equal(
        'Tu cuenta de Cboard AI Builder está lista'
      );
      expect(confirmation.text).to.include('/es-ES/signin');
    });

    it('it should reject expired links before MongoDB removes them', async function() {
      const { email } = await register();
      await TempUser.collection.updateOne(
        { email },
        { $set: { createdAt: new Date(Date.now() - 24 * HOUR - 1000) } }
      );
      await activate(helper.getActivationToken(email)).expect(404);
      expect(await User.exists({ email })).to.equal(null);
    });

    it('it should succeed when the confirmation email fails', async function() {
      const data = await register();
      mailMock.setShouldFailOnce();
      await activate(helper.getActivationToken(data.email)).expect(200);
      await login(data).expect(200);
    });

    it('it should not overwrite an account created in the meantime', async function() {
      const { email } = await register();
      const other = await User.create({
        name: helper.userData.name,
        email,
        password: 'other hash'
      });
      await activate(helper.getActivationToken(email)).expect(404);

      const users = await User.find({ email }).lean();
      expect(users).to.have.lengthOf(1);
      expect(users[0]._id).to.deep.equal(other._id);
      expect(users[0].password).to.equal('other hash');
      // The pending record is preserved on a failed promotion
      expect(await TempUser.exists({ email })).to.not.equal(null);
    });

    it('it should limit only failed attempts', async function() {
      const { ip: ipLimit } = config.cbuilder.rateLimits.activation;
      const originalMax = ipLimit.max;
      ipLimit.max = 2;
      try {
        await createCbuilderUser();
        await createCbuilderUser();
        await createCbuilderUser();
        await activate('wrong').expect(404);
        await activate('wrong').expect(404);
        await activate('wrong').expect(429);
        // The visitor IP sent by CBuilder is used instead of the IP of its server
        await post(
          '/user/activate/wrong',
          {},
          { 'X-CBuilder-Client-IP': '2001:db8::3' }
        ).expect(404);
      } finally {
        ipLimit.max = originalMax;
      }
    });
  });

  describe('POST /cbuilder/login', function() {
    it('it should only log in confirmed users, in both products', async function() {
      const data = await register();
      const cboardLogin = () =>
        request(server)
          .post('/user/login')
          .send({ email: data.email, password: data.password });

      await login(data).expect(401);
      await cboardLogin().expect(401);
      await activate(helper.getActivationToken(data.email)).expect(200);

      const cboard = await cboardLogin().expect(200);
      expect(cboard.body).to.not.have.property('cbuilder');

      const res = await login(data).expect(200);
      expect(res.body.authToken).to.be.a('string');
      expect(res.headers).to.not.have.property('set-cookie');
      expect(res.body.cbuilder).to.have.all.keys('event', 'method', 'eventId');
      expect(res.body.cbuilder.event).to.equal('sign_up');
      expect(res.body.cbuilder.method).to.equal('email');
      expect(res.body.cbuilder.eventId).to.match(UUID);
      expect(res.body).to.not.have.any.keys(
        'password',
        'signupSource',
        'termsAcceptedAt',
        'cbuilderActivatedAt',
        'pendingAnalyticsEvent'
      );
    });

    it('it should not record anything for a failed login', async function() {
      const data = await createCbuilderUser();
      const res = await login({ ...data, password: 'wrong' }).expect(401);
      expect(res.body.code).to.equal('INVALID_CREDENTIALS');
      const user = await User.findOne({ email: data.email }).lean();
      expect(user).to.not.have.property('cbuilderActivatedAt');
    });

    it('it should limit only failed attempts', async function() {
      const data = await createCbuilderUser();
      const { max } = config.cbuilder.rateLimits.login.email;
      await login(data).expect(200);
      for (let i = 0; i < max; i++)
        await login({ ...data, password: 'wrong' }).expect(401);
      await login(data).expect(429);
    });

    it('it should not block the login if the event cannot be recorded', async function() {
      const data = await createCbuilderUser();
      const original = User.findOneAndUpdate;
      User.findOneAndUpdate = () => {
        throw new Error('analytics failure');
      };
      try {
        const res = await login(data).expect(200);
        expect(res.body.cbuilder).to.equal(null);
      } finally {
        User.findOneAndUpdate = original;
      }
      const res = await login(data).expect(200);
      expect(res.body.cbuilder.event).to.equal('sign_up');
    });
  });

  describe('POST /cbuilder/login/oauth/{provider}', function() {
    const oauthLogin = (provider, data) =>
      post(`/cbuilder/login/oauth/${provider}`, data);

    ['google', 'facebook', 'apple'].forEach(provider => {
      it(`it should create a user with ${provider}`, async function() {
        const email = helper.generateEmail();
        const data = oauthData(email);
        const res = await oauthLogin(provider, data).expect(200);
        expect(res.body.cbuilder.event).to.equal('sign_up');
        expect(res.body.cbuilder.method).to.equal(provider);

        const user = await User.findOne({ email }).lean();
        expect(user.signupSource).to.equal('cbuilder');
        expect(user[provider].id).to.equal(data.profile.id);

        await post(
          '/cbuilder/analytics/ack',
          { eventId: res.body.cbuilder.eventId },
          { 'X-Cboard-User-Token': res.body.authToken }
        ).expect(200);
        const again = await oauthLogin(provider, data).expect(200);
        expect(again.body.cbuilder).to.equal(null);
      });

      it(`it should link ${provider} to an existing account`, async function() {
        const { email, password } = await createCboardUser();
        const res = await oauthLogin(provider, oauthData(email)).expect(200);
        expect(res.body.cbuilder.event).to.equal('cbuilder_activation');
        expect(res.body.cbuilder.method).to.equal(provider);
        const user = await User.findOne({ email }).lean();
        expect(user).to.not.have.property('signupSource');
        await login({ email, password }).expect(200);
      });
    });

    it('it should not link an account if the email is not verified', async function() {
      const { email } = await createCboardUser();
      const data = oauthData(email, { emailVerified: 'true' });
      const res = await oauthLogin('facebook', data).expect(409);
      expect(res.body.code).to.equal('CBOARD_ACCOUNT_EXISTS');
      const user = await User.findOne({ email }).lean();
      expect(user.facebook && user.facebook.id).to.equal(undefined);
      expect(user).to.not.have.property('cbuilderActivatedAt');
    });

    it('it should discard a pending registration only if the email is verified', async function() {
      const { email, password } = await register();
      const token = helper.getActivationToken(email);

      const unverified = oauthData(email, { emailVerified: false });
      const res = await oauthLogin('facebook', unverified).expect(409);
      expect(res.body.code).to.equal('VERIFICATION_PENDING');
      expect(await User.exists({ email })).to.equal(null);

      await oauthLogin('google', oauthData(email)).expect(200);
      expect(await TempUser.exists({ email })).to.equal(null);
      await activate(token).expect(404);
      await login({ email, password }).expect(401);
      expect((await User.findOne({ email }).lean()).password).to.equal('');
    });

    it('it should create one account and one event for simultaneous logins', async function() {
      const email = helper.generateEmail();
      const data = oauthData(email);
      const responses = await Promise.all(
        [1, 2, 3, 4].map(() => oauthLogin('google', data))
      );
      responses.forEach(({ status }) => expect(status).to.equal(200));
      expect(
        responses.filter(({ body }) => body.cbuilder !== null)
      ).to.have.lengthOf(1);
      expect(await User.countDocuments({ email })).to.equal(1);
    });

    it('it should reject incomplete data', async function() {
      const email = helper.generateEmail();
      await oauthLogin('google', { ...oauthData(email), accessToken: '' }).expect(400);
      await oauthLogin('google', oauthData(email, { id: { $ne: 1 } })).expect(400);
      await oauthLogin('github', oauthData(email)).expect(400);
      const res = await oauthLogin('facebook', oauthData(undefined)).expect(422);
      expect(res.body.code).to.equal('PROVIDER_EMAIL_REQUIRED');
    });

    it('it should keep the original route free of CBuilder attribution', async function() {
      const email = helper.generateEmail();
      const data = oauthData(email);
      data.profile.emails = [{ value: email }];
      const res = await post('/login/oauth/google', data).expect(200);
      expect(res.body.authToken).to.be.a('string');
      expect(res.body).to.not.have.property('cbuilder');
      const user = await User.findOne({ email }).lean();
      expect(user).to.not.have.any.keys('signupSource', 'cbuilderActivatedAt');
    });
  });

  describe('analytics delivery', function() {
    const claim = token =>
      post('/cbuilder/analytics/claim', {}, { 'X-Cboard-User-Token': token });
    const acknowledge = (token, eventId) =>
      post(
        '/cbuilder/analytics/ack',
        { eventId },
        { 'X-Cboard-User-Token': token }
      );

    it('it should create one event for simultaneous first logins', async function() {
      const data = await createCbuilderUser();
      const responses = await Promise.all([1, 2, 3, 4].map(() => login(data)));
      responses.forEach(({ status }) => expect(status).to.equal(200));
      expect(
        responses.filter(({ body }) => body.cbuilder !== null)
      ).to.have.lengthOf(1);
    });

    it('it should recover an unacknowledged event with its ID and method', async function() {
      const { email, password } = await createCboardUser();
      const first = await login({ email, password }).expect(200);
      const { authToken, cbuilder } = first.body;

      expect((await claim(authToken).expect(200)).body.cbuilder).to.equal(null);

      await expireLease(email);
      const claims = await Promise.all([1, 2, 3].map(() => claim(authToken)));
      const delivered = claims.filter(({ body }) => body.cbuilder !== null);
      expect(delivered).to.have.lengthOf(1);
      expect(delivered[0].body.cbuilder).to.deep.equal(cbuilder);

      await expireLease(email);
      const oauth = await post(
        '/cbuilder/login/oauth/google',
        oauthData(email)
      ).expect(200);
      expect(oauth.body.cbuilder).to.deep.equal(cbuilder);
    });

    it('it should acknowledge only the event of the user, once', async function() {
      const data = await createCbuilderUser();
      const { authToken, cbuilder } = (await login(data).expect(200)).body;
      const other = await createCbuilderUser();
      const otherLogin = (await login(other).expect(200)).body;

      const wrongUser = await acknowledge(
        otherLogin.authToken,
        cbuilder.eventId
      ).expect(200);
      expect(wrongUser.body.acknowledged).to.equal(false);
      const wrongEvent = await acknowledge(
        authToken,
        otherLogin.cbuilder.eventId
      ).expect(200);
      expect(wrongEvent.body.acknowledged).to.equal(false);

      const before = await User.findOne({ email: data.email }).lean();
      expect(before.pendingAnalyticsEvent.eventId).to.equal(cbuilder.eventId);

      const done = await acknowledge(authToken, cbuilder.eventId).expect(200);
      expect(done.body).to.deep.equal({ success: 1, acknowledged: true });
      const repeated = await acknowledge(authToken, cbuilder.eventId).expect(200);
      expect(repeated.body).to.deep.equal({ success: 1, acknowledged: false });

      const user = await User.findOne({ email: data.email }).lean();
      expect(user).to.not.have.property('pendingAnalyticsEvent');
      expect(user.cbuilderActivatedAt).to.deep.equal(before.cbuilderActivatedAt);

      expect((await claim(authToken).expect(200)).body.cbuilder).to.equal(null);
      expect((await login(data).expect(200)).body.cbuilder).to.equal(null);
    });

    it('it should drop events that nobody acknowledged in time', async function() {
      const data = await createCbuilderUser();
      const { id } = (await login(data).expect(200)).body;
      const later = new Date(Date.now() + config.cbuilder.eventRetentionMs + 1000);

      expect(await events.claimPendingEvent(id, later)).to.equal(null);
      const user = await User.findById(id).lean();
      expect(user).to.not.have.property('pendingAnalyticsEvent');
      expect(user.cbuilderActivatedAt).to.be.an.instanceof(Date);
    });

    it('it should require a valid user token and event ID', async function() {
      await post('/cbuilder/analytics/claim').expect(403);
      await claim('not-a-token').expect(403);
      await claim(INTERNAL_KEY).expect(403);
      const data = await createCbuilderUser();
      const { authToken } = (await login(data).expect(200)).body;
      await acknowledge(authToken, 'nope').expect(400);
      await acknowledge(authToken, { $ne: null }).expect(400);
    });
  });

  describe('production links', function() {
    const { getCbuilderOrigin } = require('../../api/mail/cbuilder');
    const originalEnv = config.env;
    const originalUrl = process.env.CBUILDER_APP_URL;

    afterEach(function() {
      config.env = originalEnv;
      if (originalUrl === undefined) delete process.env.CBUILDER_APP_URL;
      else process.env.CBUILDER_APP_URL = originalUrl;
    });

    it('it should require a configured https URL', async function() {
      config.env = 'production';
      delete process.env.CBUILDER_APP_URL;
      expect(getCbuilderOrigin).to.throw();
      const data = registration();
      await post('/cbuilder/user', data).expect(500);
      expect(await TempUser.exists({ email: data.email })).to.equal(null);

      process.env.CBUILDER_APP_URL = 'http://builder.example.com';
      expect(getCbuilderOrigin).to.throw();
      process.env.CBUILDER_APP_URL = 'https://builder.example.com/';
      expect(getCbuilderOrigin()).to.equal('https://builder.example.com');
    });
  });

  describe('rotateActivationTokens script', function() {
    it('it should replace the links issued before the cutover', async function() {
      const { rotateActivationTokens } = require('../../scripts/rotateActivationTokens');
      await TempUser.deleteMany({});
      const { email } = await register();
      const oldToken = helper.getActivationToken(email);
      const { createdAt } = await TempUser.findOne({ email }).lean();
      const before = new Date(Date.now() + 1000);

      expect(
        await rotateActivationTokens({ before: createdAt, execute: true })
      ).to.deep.equal({ found: 0, sent: 0, failed: 0 });
      expect(
        await rotateActivationTokens({ before, execute: false })
      ).to.deep.equal({ found: 1, sent: 0, failed: 0 });
      expect(helper.getActivationToken(email)).to.equal(oldToken);

      mailMock.setShouldFailOnce();
      expect(
        await rotateActivationTokens({ before, execute: true })
      ).to.deep.equal({ found: 1, sent: 0, failed: 1 });
      expect(
        await rotateActivationTokens({ before, execute: true })
      ).to.deep.equal({ found: 1, sent: 1, failed: 0 });
      expect(
        await rotateActivationTokens({ before, execute: true })
      ).to.deep.equal({ found: 0, sent: 0, failed: 0 });

      const pending = await TempUser.findOne({ email }).lean();
      expect(pending.createdAt).to.deep.equal(createdAt);
      await activate(oldToken).expect(404);
      await activate(helper.getActivationToken(email)).expect(200);
    });
  });

  describe('log redaction', function() {
    const { redactUrl, redactTelemetry } = require('../../api/helpers/redact');

    it('it should remove tokens from URLs', function() {
      expect(redactUrl('/user/activate/abc123?x=1')).to.equal(
        '/user/activate/[REDACTED]?x=1'
      );
      expect(redactUrl('/login/x/callback?id_token=abc&code=1&y=2')).to.equal(
        '/login/x/callback?id_token=[REDACTED]&code=[REDACTED]&y=2'
      );
      expect(redactUrl('/board/123')).to.equal('/board/123');
    });

    it('it should remove tokens from telemetry', function() {
      const envelope = {
        data: { baseData: { url: 'https://a/user/activate/abc', duration: 1 } },
        tags: { 'ai.operation.name': 'POST /user/activate/abc' }
      };
      expect(redactTelemetry(envelope)).to.equal(true);
      expect(JSON.stringify(envelope)).to.not.include('abc');
    });
  });
});
