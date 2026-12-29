process.env.NODE_ENV = 'test';

const request = require('supertest');
const chai = require('chai');
const expect = chai.expect;

const uuid = require('uuid');
const nodemailerMock = require('nodemailer-mock');

const helper = require('../helper');

const User = require('../../api/models/User');
const config = require('../../config');

//Parent block
describe('User API calls', function () {
  let server;

  before(async function () {
    helper.prepareNodemailerMock(); //enable mockery and replace nodemailer with nodemailerMock
    server = require('../../app'); //register mocks before require the original dependency
  });

  after(async function () {
    helper.prepareNodemailerMock(true); //disable mockery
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
      const res = await request(server).post('/user').send(data).expect(200);

      res.body.should.have.all.keys('success', 'message');

      const URLLenght = 16;
      url = helper.getActivationToken(data.email);
      JSON.stringify(res.body).should.not.include(url);
      url.should.be.a('string').with.lengthOf(URLLenght); //nev.options.URLLenght
    });

    it('it should to activate user', async function () {
      const res = await request(server)
        .post(`/user/activate/${url}`)
        .expect('Content-Type', /json/)
        .expect(200);

      userid = res.body.userid;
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

    it('it should Get the full users list', async function () {
      const user = await helper.prepareUser(server, {
        role: 'user',
        email: helper.generateEmail(),
      });
      const res = await request(server)
        .get('/user')
        .set('Authorization', `Bearer ${user.token}`)
        .set('Accept', 'application/json')
        .expect('Content-Type', /json/)
        .expect(200);

      helper.verifyListProperties(res.body);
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
  });

  describe.skip('POST /user/store-password', function () {
    it('it should NOT allows to store a new password posting /user/forgot and sending data without a verification url.', async function () {
      const userEmail = helper.generateEmail();
      const user = await helper.prepareUser(server, {
        role: 'user',
        email: userEmail,
      });
      await request(server)
        .post('/user/logout')
        .send(user)
        .set('Authorization', `Bearer ${user.token}`)
        .set('Accept', 'application/json')
        .expect('Content-Type', /json/)
        .expect(200);
      const getVerificationUrl = await request(server)
        .post('/user/forgot')
        .set('Accept', 'application/json')
        .expect('Content-Type', /json/)
        .send({ email: userEmail })
        .expect(200);

      const userid = getVerificationUrl.body.userid;
      const userStorePassword = {
        userid: userid,
        password: 'newPassword',
        token: '',
      };

      await request(server)
        .post('/user/store-password')
        .set('Accept', 'application/json')
        .expect('Content-Type', /json/)
        .send(userStorePassword)
        .expect(500);
    });

    it('it should NOT allows to store a new password without a verification url.', async function () {
      const user = await helper.prepareUser(server, {
        role: 'user',
        email: helper.generateEmail(),
      });
      const userStorePassword = { ...user, password: 'newPassword' };

      const res = await request(server)
        .post('/user/store-password')
        .set('Accept', 'application/json')
        .expect('Content-Type', /json/)
        .send(userStorePassword)
        .expect(500);

      res.body.message.should.be.a('string');
    });

    it('it should allows to store a new password using a verification url.', async function () {
      const userEmail = helper.generateEmail();
      await helper.prepareUser(server, {
        role: 'user',
        email: userEmail,
      });
      const getVerificationUrl = await request(server)
        .post('/user/forgot')
        .set('Accept', 'application/json')
        .expect('Content-Type', /json/)
        .send({ email: userEmail })
        .expect(200);

      const verificationUrl = getVerificationUrl.body.url;
      const userid = getVerificationUrl.body.userid;
      const userStorePassword = {
        userid: userid,
        password: 'newPassword',
        token: verificationUrl,
      };

      const storePasswordRes = await request(server)
        .post('/user/store-password')
        .set('Accept', 'application/json')
        .expect('Content-Type', /json/)
        .send(userStorePassword)
        .expect(200);

      storePasswordRes.body.should.to.have.all.keys(
        'success',
        'url',
        'message'
      );
    });
  });

  describe('DELETE /user/:userid', function () {
    it('it should not delete a user with a user Auth token', async function () {
      const user = await helper.prepareUser(server, {
        role: 'user',
        email: helper.generateEmail(),
      });

      expect(await User.exists({ _id: user.userId })).to.not.be.null;

      const res = await request(server)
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

      const res = await request(server)
        .del(`/user/${user.userId}`)
        .set('Authorization', `Bearer ${admin.token}`)
        .expect(200);

      expect(await User.exists({ _id: user.userId })).to.be.null;
    });
  });
});
