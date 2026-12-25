process.env.NODE_ENV = 'test';

const request = require('supertest');
const chai = require('chai');
const jwt = require('jsonwebtoken');

const helper = require('../helper');
const config = require('../../config');
const Board = require('../../api/models/Board');
const Communicator = require('../../api/models/Communicator');
const catalogue = require('../fixtures/released-clients.json');

chai.should();

// Sends the requests that released clients send and checks that each answer
// still has the status, the keys and the value types those clients got. Old
// releases stay in use, so what an answer loses here, it loses for them too.
// A new key passes: no released client reads it. A list item unlike the ones
// recorded does not: they read every item. When an answer changes on purpose,
// check the releases listed on its step, then update its entry under "answers"
// in the fixture.

const INVALID_TOKEN = 'not.a.valid.token';

// A token of the account that has run out, which is how the token of a
// released client stops working.
function expiredToken({ email, userId }) {
  return jwt.sign(
    {
      email,
      id: userId,
      issuer: config.jwt.issuer,
      exp: Math.floor(Date.now() / 1000) - 60,
    },
    config.jwt.secret,
  );
}

// The keys of an answer and the type of each value, so that two answers can be
// compared without their ids and dates.
function shapeOf(value) {
  if (value === null) return 'null';
  if (Array.isArray(value)) return value.map(shapeOf);
  if (typeof value === 'object') {
    const shape = {};
    Object.keys(value).forEach((key) => {
      shape[key] = shapeOf(value[key]);
    });
    return shape;
  }
  return typeof value;
}

// Where an answer no longer has what the recorded one had: a key that is gone
// or a value of another type. In a list, each recorded kind of item must still
// have an item like it, and each item must be like one of those kinds.
function missing(recorded, actual, path = 'answer') {
  if (Array.isArray(recorded) !== Array.isArray(actual)) return [path];
  if (Array.isArray(recorded)) {
    const each = `${path}[]`;
    const closest = (found) =>
      found.sort((a, b) => a.length - b.length)[0] || [each];
    return [
      ...new Set([
        ...recorded.flatMap((kind) =>
          closest(actual.map((item) => missing(kind, item, each))),
        ),
        ...actual.flatMap((item) =>
          closest(recorded.map((kind) => missing(kind, item, each))),
        ),
      ]),
    ];
  }
  if (typeof recorded === 'object') {
    if (typeof actual !== 'object') return [path];
    return Object.keys(recorded).flatMap((key) =>
      Object.hasOwn(actual, key)
        ? missing(recorded[key], actual[key], `${path}.${key}`)
        : [`${path}.${key}`],
    );
  }
  return recorded === actual ? [] : [path];
}

// Puts the account's values, and ids saved from earlier answers, in place of
// each {{name}} in a path or a body.
function fill(value, known) {
  if (typeof value === 'string') {
    return value.replace(/\{\{(\w+)\}\}/g, (match, name) => {
      if (typeof known[name] !== 'string') {
        throw new Error(`${match} has no value yet`);
      }
      return known[name];
    });
  }
  if (Array.isArray(value)) return value.map((item) => fill(item, known));
  if (value && typeof value === 'object') {
    const filled = {};
    Object.keys(value).forEach((key) => {
      filled[key] = fill(value[key], known);
    });
    return filled;
  }
  return value;
}

function send(server, step, known, token = step.token) {
  const call = request(server)[step.method.toLowerCase()](
    fill(step.path, known),
  );
  const tokens = {
    valid: known.token,
    expired: known.expired,
    invalid: INVALID_TOKEN,
  };
  if (tokens[token]) call.set('Authorization', `Bearer ${tokens[token]}`);
  return call.send(fill(step.body, known));
}

describe('Requests from released clients', function () {
  let server;

  before(function () {
    helper.prepareNodemailerMock(); //enable mockery and replace nodemailer with nodemailerMock
    server = require('../../app'); //register mocks before require the original dependency
  });

  after(async function () {
    helper.prepareNodemailerMock(true); //disable mockery
    await helper.deleteMochaUsers();
    await Board.deleteMany({ author: 'cboard mocha test' });
    await Communicator.deleteMany({ author: 'cboard mocha test' });
  });

  Object.keys(catalogue.releases).forEach(function (release) {
    describe(`Cboard ${release}`, function () {
      const steps = catalogue.steps.filter((step) =>
        step.releases.includes(release),
      );
      const known = { password: 'replayed-password' };

      before(async function () {
        known.email = helper.generateEmail();
        const user = await helper.prepareUser(server, {
          email: known.email,
          password: known.password,
        });
        known.userId = user.userId;
        known.token = user.token;
        known.expired = expiredToken(known);
      });

      steps.forEach(function (step, index) {
        const route = `${step.method} ${step.path.split('?')[0]}`;

        it(`${index + 1}. ${step.flow}: ${route}`, async function () {
          const res = await send(server, step, known);

          // Saved first, so that a changed answer fails this step only.
          Object.keys(step.save || {}).forEach((name) => {
            known[name] = step.save[name]
              .split('.')
              .reduce((found, key) => found && found[key], res.body);
          });

          res.status.should.equal(step.expect.status);
          missing(
            catalogue.answers[step.expect.body],
            shapeOf(res.body),
          ).should.deep.equal([]);
        });
      });

      // These releases sign the user out on a 403 and on nothing else.
      it('answers 403 to each of these requests once the token is not valid', async function () {
        const routes = new Map();
        steps
          .filter((step) => step.token === 'valid')
          .forEach((step) => routes.set(`${step.method} ${step.path}`, step));

        for (const [route, step] of routes) {
          for (const token of ['expired', 'invalid']) {
            const res = await send(server, step, known, token);
            const sent = `${route} with an ${token} token`;

            res.status.should.equal(403, sent);
            missing({ message: 'string' }, shapeOf(res.body)).should.deep.equal(
              [],
              sent,
            );
          }
        }
      });
    });
  });
});
