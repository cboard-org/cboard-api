//During the test the env variable is set to test
process.env.NODE_ENV = 'test';

const request = require('supertest');
const helper = require('../helper');

describe("Find location of unlogged user", async function () {
  let server;
  let publicIp;

  before(async function () {
    publicIp = '191.213.233.162';
    server = require('../../app');
  });

  after(async function () {
    await helper.deleteMochaUsers();
  });

  describe('GET /location', function () {
    it('It should retrieve the unlogged user location.', async function () {
      const res = await request(server)
        .get('/location')
        .set('X-Forwarded-For', publicIp)
        .expect('Content-Type', /json/)
        .expect(200);

      res.body.should.be.a('object');
    });
  });
})