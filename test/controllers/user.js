process.env.NODE_ENV = 'test';

const request = require('supertest');
const chai = require('chai');
const expect = chai.expect;

const uuid = require('uuid');
const nodemailerMock = require('nodemailer-mock');

const helper = require('../helper');

const User = require('../../api/models/User');
const ResetPassword = require('../../api/models/ResetPassword');
const config = require('../../config');

//Parent block
describe('User API calls', function () {
  let server;

  before(async function () {
    server = require('../../app');
  });

  after(async function () {
    await helper.deleteMochaUsers();
    await User.deleteMany({ name: 'testAlice' });
  });

  describe('POST /user create User', function () {
    let url;

    it('it should to create a new temporary user', async function () {
      const data = {
        ...helper.userData,
        email: helper.generateEmail(),
      };
      await request(server).post('/user').send(data).expect(200);

      const URLLenght = 16;
      url = helper.getActivationToken(data.email);
      url.should.be.a('string').with.lengthOf(URLLenght); //nev.options.URLLenght
    });

    it('it should to activate user', async function () {
      const res = await request(server)
        .post(`/user/activate/${url}`)
        .expect('Content-Type', /json/)
        .expect(200);

      const userid = res.body.userid;
      userid.should.be.a('string');
      userid.should.not.have.string(' '); //is not recomended negate assertions
    });

    it('it should not activate a user twice', async function () {
      await request(server).post(`/user/activate/${url}`).expect(404);
    });

    it('it should link to the allowed origin of the request', async function () {
      const email = helper.generateEmail();
      await request(server)
        .post('/user')
        .set('Origin', config.CBOARD_QA_URL)
        .send({ ...helper.userData, email })
        .expect(200);

      const { text } = nodemailerMock.mock.getSentMail().at(-1);
      text.should.include(
        `${config.CBOARD_QA_URL}/activate/${helper.getActivationToken(email)}`
      );
    });

    it('it should ignore fields the client can not set', async function () {
      const email = helper.generateEmail();
      await request(server)
        .post('/user')
        .send({
          ...helper.userData,
          email,
          role: 'admin',
          signupSource: 'cbuilder',
          termsAcceptedAt: new Date(),
          cbuilderActivatedAt: new Date(),
          pendingAnalyticsEvent: { event: 'sign_up', eventId: uuid.v4() },
        })
        .expect(200);
      await request(server)
        .post(`/user/activate/${helper.getActivationToken(email)}`)
        .expect(200);

      const user = await User.findOne({ email }).lean();
      expect(user.role).to.equal('user');
      expect(user).to.not.have.any.keys(
        'signupSource',
        'termsAcceptedAt',
        'cbuilderActivatedAt',
        'pendingAnalyticsEvent'
      );
    });

    it('it should not create a user without password', async function () {
      const email = helper.generateEmail();
      await request(server)
        .post('/user')
        .send({ name: helper.userData.name, email })
        .expect(404);
      expect(helper.getActivationToken(email)).to.be.null;
    });

    it('it should not return secrets when the email can not be sent', async function () {
      const email = helper.generateEmail();
      nodemailerMock.mock.setShouldFailOnce();
      const res = await request(server)
        .post('/user')
        .send({ ...helper.userData, email })
        .expect(500);
      res.body.should.have.all.keys('message');
    });

    // A sign-up waits in its own collection until the email is confirmed.
    // Loaded when a test runs, not at the top: the app has to load it first,
    // with the mail transport mocked.
    const pendingUsers = () => require('../../api/mail').nev.options.tempUserModel;

    // Signs up with the given body and activates the account. Returns the
    // sign-up as it waited, the account as activation stored it, and the
    // login response.
    async function signUpAndActivate(body) {
      const data = { ...helper.userData, email: helper.generateEmail(), ...body };
      const signUp = await request(server).post('/user').send(data).expect(200);
      const pending = await pendingUsers().findOne({ email: data.email }).lean();
      await request(server)
        .post(`/user/activate/${signUp.body.url}`)
        .expect(200);
      const stored = await User.findOne({ email: data.email }).lean();
      const login = await request(server)
        .post('/user/login')
        .send({ email: data.email, password: data.password })
        .expect(200);

      return { pending, stored, login: login.body };
    }

    it('it should create a regular user whatever role the sign-up names', async function () {
      const { pending, stored, login } = await signUpAndActivate({
        role: 'admin',
      });

      pending.role.should.equal('user');
      stored.role.should.equal('user');
      login.role.should.equal('user');
      login.isAdmin.should.equal(false);
      // The board list is for admins.
      await request(server)
        .get('/board')
        .set('Authorization', `Bearer ${login.authToken}`)
        .expect(403);
    });

    it('it should take only the sign-up fields from the request', async function () {
      const chosenId = '0123456789abcdef01234567';
      const { stored } = await signUpAndActivate({
        _id: chosenId,
        provider: 'google',
        google: { id: 'someone-elses-google-id' },
        facebook: { id: 'someone-elses-facebook-id' },
        apple: { id: 'someone-elses-apple-id' },
        lastlogin: '2001-01-01T00:00:00.000Z',
        isFirstLogin: false,
      });

      String(stored._id).should.not.equal(chosenId);
      stored.provider.should.equal('');
      expect((stored.google || {}).id).to.equal(undefined);
      expect((stored.facebook || {}).id).to.equal(undefined);
      expect((stored.apple || {}).id).to.equal(undefined);
      new Date(stored.lastlogin).getFullYear().should.be.above(2001);
      stored.isFirstLogin.should.equal(true);
    });

    it('it should keep the name, locale and birthdate the sign-up gives', async function () {
      const { stored } = await signUpAndActivate({
        name: 'cboard mocha test',
        locale: 'es-ES',
        birthdate: '2001-10-17',
        location: { country: 'Spain', countryCode: 'ES' },
      });

      stored.name.should.equal('cboard mocha test');
      stored.locale.should.equal('es-ES');
      stored.location.country.should.equal('Spain');
      new Date(stored.birthdate).toISOString().should.contain('2001-10-17');
    });

    it('it should activate a pending sign-up without a stored role or provider', async function () {
      const email = helper.generateEmail();
      const signUp = await request(server)
        .post('/user')
        .send({ ...helper.userData, email })
        .expect(200);
      const { modifiedCount } = await pendingUsers().updateOne(
        { email },
        {
          role: 'admin',
          provider: 'google',
          google: { id: 'stored-google-id' },
          facebook: { id: 'stored-facebook-id' },
          apple: { id: 'stored-apple-id' },
        }
      );
      modifiedCount.should.equal(1);

      await request(server)
        .post(`/user/activate/${signUp.body.url}`)
        .expect(200);

      const stored = await User.findOne({ email }).lean();
      stored.role.should.equal('user');
      stored.provider.should.equal('');
      expect((stored.google || {}).id).to.equal(undefined);
      expect((stored.facebook || {}).id).to.equal(undefined);
      expect((stored.apple || {}).id).to.equal(undefined);
    });
  });

  describe('POST /user/login', function () {
    it('it should NOT Returns a valid token for a wrong email or password', async function () {
      await helper.prepareUser(server, {
        role: 'user',
        email: helper.generateEmail(),
      });

      const wrongUserData = {
        ...helper.userData,
        password: 'wrongPassword',
      };

      const res = await request(server)
        .post('/user/login')
        .send(wrongUserData)
        .expect('Content-Type', /json/)
        .expect(401);

      const authToken = res.body.authToken;
      (authToken === undefined).should.be.true;
      res.body.message.should.be.string;
    });

    it('it should Returns a valid token for a user', async function () {
      const userEmail = helper.generateEmail();
      await helper.prepareUser(server, {
        role: 'user',
        email: userEmail,
      });
      const userData = {
        ...helper.userData,
        email: userEmail,
      };

      const res = await request(server)
        .post('/user/login')
        .send(userData)
        .expect('Content-Type', /json/)
        .expect(200);

      const authToken = res.body.authToken;
      authToken.should.be.a('string');
      authToken.should.not.have.string(' ');
      describe('POST /user/login', function () {
        it('it should contain a field indicating that is first login', function () {
          res.body.isFirstLogin.should.be.true;
        });

        it('it should contain a field indicating the user created date', function() {
          res.body.should.to.have.property('createdAt');
        })
      });
    });

    it('it should return the user communicators and boards', async function () {
      const userEmail = helper.generateEmail();
      await helper.prepareUser(server, {
        role: 'user',
        email: userEmail,
      });
      const userData = {
        ...helper.userData,
        email: userEmail,
      };

      const res = await request(server)
        .post('/user/login')
        .send(userData)
        .expect('Content-Type', /json/)
        .expect(200);

      res.body.should.to.have.property('communicators');
      res.body.communicators.should.be.an('array');
      res.body.should.to.have.property('boards');
      res.body.boards.should.be.an('array');
    });

    describe('lastlogin', function () {
      const loginAs = (server, email) =>
        request(server)
          .post('/user/login')
          .send({ ...helper.userData, email })
          .expect('Content-Type', /json/)
          .expect(200);

      async function newUser(server) {
        const email = helper.generateEmail();
        await helper.prepareUser(server, { role: 'user', email });
        return email;
      }

      it('it should record the login time and bump updatedAt when the stored value is stale', async function () {
        const email = await newUser(server);
        const old = new Date('2020-01-01T00:00:00Z');
        await User.updateOne({ email }, { $set: { lastlogin: old } });
        const before = await User.findOne({ email }).lean();

        await loginAs(server, email);

        const after = await User.findOne({ email }).lean();
        expect(after.lastlogin.getTime()).to.be.greaterThan(old.getTime());
        expect(Date.now() - after.lastlogin.getTime()).to.be.lessThan(60 * 1000);
        expect(after.updatedAt.getTime()).to.be.greaterThan(before.updatedAt.getTime());
      });

      it('it should not rewrite lastlogin for a login right after another one', async function () {
        const email = await newUser(server);
        await User.updateOne({ email }, { $set: { lastlogin: new Date('2020-01-01T00:00:00Z') } });

        await loginAs(server, email);
        const first = await User.findOne({ email }).lean();
        await loginAs(server, email);
        const second = await User.findOne({ email }).lean();

        expect(second.lastlogin.getTime()).to.equal(first.lastlogin.getTime());
        expect(second.updatedAt.getTime()).to.equal(first.updatedAt.getTime());
      });

      it('it should set lastlogin when the user has none', async function () {
        const email = await newUser(server);
        await User.updateOne({ email }, { $unset: { lastlogin: 1 } });

        await loginAs(server, email);

        const after = await User.findOne({ email }).lean();
        expect(after.lastlogin).to.be.an.instanceof(Date);
      });

      it('it should never fail the login if lastlogin cannot be recorded', async function () {
        await User.touchLastLogin('not-an-object-id'); // resolves: the error is logged, not thrown
      });
    });
  });

  describe('GET /user', function () {
    it('it should NOT Get the full users list without Bearer Token', async function () {
      await request(server)
        .get('/user')
        .set('Accept', 'application/json')
        .expect('Content-Type', /json/)
        .expect(403);
    });

    it('it should NOT Get the full users list as a non-admin user', async function () {
      const user = await helper.prepareUser(server, {
        role: 'user',
        email: helper.generateEmail(),
      });
      const res = await request(server)
        .get('/user')
        .set('Authorization', `Bearer ${user.token}`)
        .set('Accept', 'application/json')
        .expect('Content-Type', /json/)
        .expect(403);

      res.body.should.not.have.property('data');
    });

    it('it should Get the full users list as an admin', async function () {
      const admin = await helper.prepareUser(server, {
        role: 'admin',
        email: helper.generateEmail(),
      });
      const res = await request(server)
        .get('/user')
        .set('Authorization', `Bearer ${admin.token}`)
        .set('Accept', 'application/json')
        .expect('Content-Type', /json/)
        .expect(200);

      helper.verifyListProperties(res.body);
    });
  });

  describe('provider sign-in tokens', function () {
    it('it should NOT return them in any user response', async function () {
      const providerToken = 'provider-sign-in-token';
      const provider = {
        id: 'provider-id',
        token: providerToken,
        photos: ['https://example.com/photo.png'],
      };
      const email = helper.generateEmail();
      const user = await helper.prepareUser(server, { role: 'user', email });
      const admin = await helper.prepareUser(server, {
        role: 'admin',
        email: helper.generateEmail(),
      });
      await User.updateOne(
        { _id: user.userId },
        { google: provider, facebook: provider, apple: provider }
      );

      const login = await request(server)
        .post('/user/login')
        .send({ ...helper.userData, email })
        .expect(200);
      const getUser = await request(server)
        .get(`/user/${user.userId}`)
        .set('Authorization', `Bearer ${user.token}`)
        .expect(200);
      const list = await request(server)
        .get('/user')
        .query({ search: email })
        .set('Authorization', `Bearer ${admin.token}`)
        .expect(200);

      list.body.data.map(listed => listed.email).should.include(email);
      for (const res of [login, getUser, list]) {
        JSON.stringify(res.body).should.not.include(providerToken);
      }
      // The rest of the provider profile stays: the app shows its photo.
      getUser.body.google.photos.should.deep.equal(provider.photos);
      // The stored value is untouched.
      const stored = await User.findById(user.userId).lean();
      stored.google.token.should.equal(providerToken);
    });
  });

  describe('GET /user/:userId', function () {
    it('it should Get a specific user', async function () {
      const user = await helper.prepareUser(server, {
        role: 'user',
        email: helper.generateEmail(),
      });

      const res = await request(server)
        .get(`/user/${user.userId}`)
        .set('Authorization', `Bearer ${user.token}`)
        .set('Accept', 'application/json')
        .expect('Content-Type', /json/)
        .expect(200);

      const getUser = res.body;
      getUser.should.to.have.any.keys('name', 'role', 'provider', 'email');
    });

    it('it should NOT Get another user as a non-admin user', async function () {
      const user = await helper.prepareUser(server, {
        role: 'user',
        email: helper.generateEmail(),
      });
      const otherUser = await helper.prepareUser(server, {
        role: 'user',
        email: helper.generateEmail(),
      });

      await request(server)
        .get(`/user/${otherUser.userId}`)
        .set('Authorization', `Bearer ${user.token}`)
        .set('Accept', 'application/json')
        .expect('Content-Type', /json/)
        .expect(403);
    });

    it('it should allow an admin to Get another user', async function () {
      const admin = await helper.prepareUser(server, {
        role: 'admin',
        email: helper.generateEmail(),
      });
      const otherUser = await helper.prepareUser(server, {
        role: 'user',
        email: helper.generateEmail(),
      });

      const res = await request(server)
        .get(`/user/${otherUser.userId}`)
        .set('Authorization', `Bearer ${admin.token}`)
        .set('Accept', 'application/json')
        .expect('Content-Type', /json/)
        .expect(200);

      const getUser = res.body;
      getUser.should.to.have.any.keys('name', 'role', 'provider', 'email');
    });
  });

  describe('PUT /user/:userId', function () {
    it('only allows an admin user to update another user', async function () {
      const admin = await helper.prepareUser(server, {
        role: 'admin',
        email: helper.generateEmail(),
      });

      const user = await helper.prepareUser(server, {
        role: 'user',
        email: helper.generateEmail(),
      });

      // Try to update another user as a regular user.
      // This should fail.
      await request(server)
        .put(`/user/${admin.userId}`)
        .set('Authorization', `Bearer ${user.token}`)
        .expect({
          message: 'You are not authorized to update this user.',
        })
        .expect(403);

      // Try to update another user as an admin user.
      // This should succeed.
      await request(server)
        .put(`/user/${user.userId}`)
        .set('Authorization', `Bearer ${admin.token}`)
        .expect(200);
    });

    it('does not let a user change the email of their own account', async function () {
      const user = await helper.prepareUser(server, {
        role: 'user',
        email: helper.generateEmail(),
      });

      const res = await request(server)
        .put(`/user/${user.userId}`)
        .send({ email: helper.generateEmail(), name: 'testAlice' })
        .set('Authorization', `Bearer ${user.token}`)
        .expect(200);

      expect(res.body.email).to.equal(user.email);
      expect(res.body.name).to.equal('testAlice');

      const stored = await User.findById(user.userId);
      expect(stored.email).to.equal(user.email);
    });

    it('updates a user who sends their own email back', async function () {
      const user = await helper.prepareUser(server, {
        role: 'user',
        email: helper.generateEmail(),
      });

      const current = await request(server)
        .get(`/user/${user.userId}`)
        .set('Authorization', `Bearer ${user.token}`)
        .expect(200);

      const res = await request(server)
        .put(`/user/${user.userId}`)
        .send({ ...current.body, name: 'testAlice' })
        .set('Authorization', `Bearer ${user.token}`)
        .expect(200);

      expect(res.body.email).to.equal(user.email);
      expect(res.body.name).to.equal('testAlice');
    });

    it('lets an admin change the email of another user', async function () {
      const admin = await helper.prepareUser(server, {
        role: 'admin',
        email: helper.generateEmail(),
      });
      const user = await helper.prepareUser(server, {
        role: 'user',
        email: helper.generateEmail(),
      });
      const email = helper.generateEmail();

      const res = await request(server)
        .put(`/user/${user.userId}`)
        .send({ email })
        .set('Authorization', `Bearer ${admin.token}`)
        .expect(200);

      expect(res.body.email).to.equal(email);

      const stored = await User.findById(user.userId);
      expect(stored.email).to.equal(email);
    });

    it('only allows updating a subset of fields', async function () {
      const user = await helper.prepareUser(server, {
        role: 'user',
        email: helper.generateEmail(),
      });

      const update = {
        // Updateable.
        //email: 'alice@example.com',  //until resolve issue #140
        name: 'testAlice',
        birthdate: '2001-10-17',
        locale: 'klingon',

        // Not updateable.
        role: 'foobar',
        password: uuid.v4(),
      };

      const res = await request(server)
        .put(`/user/${user.userId}`)
        .send(update)
        .set('Authorization', `Bearer ${user.token}`)
        .expect(200);

      //expect(res.body.email).to.equal(update.email);
      expect(res.body.name).to.equal(update.name);
      expect(res.body.birthdate).to.contain(update.birthdate);
      expect(res.body.locale).to.equal(update.locale);

      expect(res.body.role).to.equal('user');
      expect(res.body.password).not.to.equal(update.password);
    });
  });

  describe('POST /user sign-up response', function () {
    const nodemailerMock = require('nodemailer-mock');
    const configured = config.signUpReturnsActivationCode;

    afterEach(function () {
      config.signUpReturnsActivationCode = configured;
    });

    const signUp = (email) =>
      request(server)
        .post('/user')
        .send({ ...helper.userData, email })
        .set('Accept', 'application/json')
        .expect('Content-Type', /json/)
        .expect(200);

    // The activation code as the verification email to that address carries it.
    const emailedCode = (email) => {
      const mail = nodemailerMock.mock
        .getSentMail()
        .filter((sent) => sent.to === email)
        .pop();
      return /\/activate\/(\w+)/.exec(mail.text)[1];
    };

    it('it should NOT return the activation code unless the configuration asks for it', async function () {
      config.signUpReturnsActivationCode = false;
      const email = helper.generateEmail();

      const res = await signUp(email);

      res.body.should.deep.equal({
        success: 1,
        message:
          'An email has been sent to you. Please check it to verify your account.',
      });
      res.text.should.not.have.string(emailedCode(email));
    });

    it('it should activate the user with the code from the email', async function () {
      config.signUpReturnsActivationCode = false;
      const email = helper.generateEmail();
      await signUp(email);

      await request(server)
        .post(`/user/activate/${emailedCode(email)}`)
        .expect('Content-Type', /json/)
        .expect(200);

      await request(server)
        .post('/user/login')
        .send({ email, password: helper.userData.password })
        .expect(200);
    });

    it('it should return the activation code when the configuration asks for it', async function () {
      config.signUpReturnsActivationCode = true;
      const email = helper.generateEmail();

      const res = await signUp(email);

      res.body.should.have.property('url', emailedCode(email));
    });

    it('it should leave the activation code out in production unless it is switched on', function () {
      const file = require.resolve('../../config/env/production');
      const name = 'SIGNUP_RETURNS_ACTIVATION_CODE';
      const saved = process.env[name];
      const cached = require.cache[file];
      // The production setting as it loads with the variable at that value.
      const productionSetting = (value) => {
        if (value === undefined) {
          delete process.env[name];
        } else {
          process.env[name] = value;
        }
        delete require.cache[file];
        return require(file).signUpReturnsActivationCode;
      };

      try {
        expect(productionSetting(undefined)).to.equal(false);
        expect(productionSetting('')).to.equal(false);
        expect(productionSetting('false')).to.equal(false);
        expect(productionSetting('1')).to.equal(false);
        expect(productionSetting('TRUE')).to.equal(false);
        expect(productionSetting('true')).to.equal(true);
      } finally {
        if (saved === undefined) {
          delete process.env[name];
        } else {
          process.env[name] = saved;
        }
        if (cached) {
          require.cache[file] = cached;
        } else {
          delete require.cache[file];
        }
      }
    });
  });

  describe('POST /user/logout', function () {
    it('it should Destroys user session and authentication token', async function () {
      const user = await helper.prepareUser(server, {
        role: 'user',
        email: helper.generateEmail(),
      });

      await request(server)
        .post('/user/logout')
        .send(user)
        .set('Authorization', `Bearer ${user.token}`)
        .set('Accept', 'application/json')
        .expect('Content-Type', /json/)
        .expect(200);
    });
  });

  describe('POST /user/forgot', function () {
    it('it should NOT create a Clear token to restore password for a wrong email', async function () {
      let wrongUserEmail = 'wrong_email@wrong.com';
      const res = await request(server)
        .post('/user/forgot')
        .send(wrongUserEmail)
        .expect('Content-Type', /json/)
        .expect(404);

      res.body.message.should.be.a('string');
    });

    it('it should create a Clear token to restore password', async function () {
      const userEmail = helper.generateEmail();
      await helper.prepareUser(server, {
        role: 'user',
        email: userEmail,
      });
      const res = await request(server)
        .post('/user/forgot')
        .set('Accept', 'application/json')
        .expect('Content-Type', /json/)
        .send({ email: userEmail })
        .expect(200);

      const userAndUrl = res.body;
      userAndUrl.should.be
        .a('object')
        .with.all.keys('success', 'userid', 'url', 'message');
    });

    it('it should NOT return the reset token in production', async function () {
      const userEmail = helper.generateEmail();
      await helper.prepareUser(server, {
        role: 'user',
        email: userEmail,
      });

      const originalEnv = config.env;
      config.env = 'production';
      try {
        const res = await request(server)
          .post('/user/forgot')
          .set('Accept', 'application/json')
          .expect('Content-Type', /json/)
          .send({ email: userEmail })
          .expect(200);

        res.body.should.be.a('object').with.all.keys('success', 'message');
        res.body.should.not.have.property('url');
        res.body.should.not.have.property('userid');
      } finally {
        config.env = originalEnv;
      }
    });

    it('it should create a different token for each user when two ask at once', async function () {
      const emails = [helper.generateEmail(), helper.generateEmail()];
      for (const email of emails) {
        await helper.prepareUser(server, { role: 'user', email });
      }

      const [first, second] = await Promise.all(
        emails.map(email =>
          request(server)
            .post('/user/forgot')
            .set('Accept', 'application/json')
            .send({ email })
            .expect(200)
        )
      );

      first.body.url.should.be.a('string');
      first.body.url.should.not.equal(second.body.url);
    });
  });

  describe('POST /user/store-password', function () {
    const oldPassword = 'oldPassword';
    const newPassword = 'newPassword';

    // A user who has asked for a password reset. `token` is the one the
    // emailed link carries.
    async function prepareReset() {
      const email = helper.generateEmail();
      await helper.prepareUser(server, {
        role: 'user',
        email,
        password: oldPassword,
      });
      const res = await request(server)
        .post('/user/forgot')
        .set('Accept', 'application/json')
        .send({ email })
        .expect(200);

      return { email, userid: res.body.userid, token: res.body.url };
    }

    function storePassword(body) {
      return request(server)
        .post('/user/store-password')
        .set('Accept', 'application/json')
        .send(body)
        .expect('Content-Type', /json/);
    }

    function login(email, password) {
      return request(server)
        .post('/user/login')
        .send({ email, password });
    }

    async function expectPasswordUnchanged(email) {
      await login(email, oldPassword).expect(200);
      await login(email, newPassword).expect(401);
    }

    it('it should store a new password using the token from the reset link', async function () {
      const { email, userid, token } = await prepareReset();

      const res = await storePassword({
        userid,
        token,
        password: newPassword,
      }).expect(200);

      res.body.should.to.have.all.keys('success', 'url', 'message');
      await login(email, newPassword).expect(200);
      await login(email, oldPassword).expect(401);
    });

    it('it should NOT store a new password with a wrong token', async function () {
      const { email, userid } = await prepareReset();

      const res = await storePassword({
        userid,
        token: 'not-the-token-from-the-link',
        password: newPassword,
      }).expect(400);

      res.body.message.should.be.a('string');
      await expectPasswordUnchanged(email);
    });

    it('it should NOT store a new password without a token', async function () {
      const { email, userid } = await prepareReset();

      await storePassword({
        userid,
        token: '',
        password: newPassword,
      }).expect(400);
      await storePassword({ userid, password: newPassword }).expect(400);
      await expectPasswordUnchanged(email);
    });

    it('it should NOT store a new password once the token has expired', async function () {
      const { email, userid, token } = await prepareReset();
      await ResetPassword.updateOne(
        { userId: userid },
        { resetPasswordExpires: new Date(Date.now() - 1000) }
      );

      await storePassword({
        userid,
        token,
        password: newPassword,
      }).expect(400);
      await expectPasswordUnchanged(email);
    });

    it('it should NOT accept the same token twice', async function () {
      const { email, userid, token } = await prepareReset();
      await storePassword({
        userid,
        token,
        password: newPassword,
      }).expect(200);

      await storePassword({
        userid,
        token,
        password: 'anotherPassword',
      }).expect(400);
      await login(email, newPassword).expect(200);
    });

    it('it should accept the token once when several requests arrive together', async function () {
      const { email, userid, token } = await prepareReset();
      const passwords = ['together-1', 'together-2', 'together-3', 'together-4'];

      const results = await Promise.all(
        passwords.map(password => storePassword({ userid, token, password }))
      );

      const accepted = passwords.filter((_, i) => results[i].status === 200);
      accepted.should.have.lengthOf(1);
      results.filter(res => res.status === 400).should.have.lengthOf(3);
      await login(email, accepted[0]).expect(200);
    });

    it('it should NOT store a new password for a user who did not ask for a reset', async function () {
      const email = helper.generateEmail();
      const user = await helper.prepareUser(server, {
        role: 'user',
        email,
        password: oldPassword,
      });

      await storePassword({
        userid: user.userId,
        token: 'any-token',
        password: newPassword,
      }).expect(400);
      await expectPasswordUnchanged(email);
    });

    it('it should NOT accept a userid that is not a string', async function () {
      const { email, userid, token } = await prepareReset();

      await storePassword({
        userid: { $in: [userid] },
        token,
        password: newPassword,
      }).expect(400);
      await expectPasswordUnchanged(email);
    });

    it('it should NOT store an empty password', async function () {
      const { email, userid, token } = await prepareReset();

      await storePassword({ userid, token, password: '' }).expect(400);
      await expectPasswordUnchanged(email);
      // The link is still good for a real password.
      await storePassword({
        userid,
        token,
        password: newPassword,
      }).expect(200);
    });
  });

  describe('DELETE /user/:userid', function () {
    it('it should not delete a user with a user Auth token', async function () {
      const user = await helper.prepareUser(server, {
        role: 'user',
        email: helper.generateEmail(),
      });

      expect(await User.exists({ _id: user.userId })).to.not.be.null;

      await request(server)
        .del(`/user/${user.userId}`)
        .set('Authorization', `Bearer ${user.token}`)
        .expect(403);

      expect(await User.exists({ _id: user.userId })).to.not.be.null;
    });

    it('it should delete a user', async function () {
      const admin = await helper.prepareUser(server, {
        role: 'admin',
        email: helper.generateEmail(),
      });
      const user = await helper.prepareUser(server, {
        role: 'user',
        email: helper.generateEmail(),
      });

      expect(await User.exists({ _id: user.userId })).to.not.be.null;

      await request(server)
        .del(`/user/${user.userId}`)
        .set('Authorization', `Bearer ${admin.token}`)
        .expect(200);

      expect(await User.exists({ _id: user.userId })).to.be.null;
    });
  });
});
