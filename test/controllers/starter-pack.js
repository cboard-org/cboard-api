const request = require('supertest');
const chai = require('chai');
const mongoose = require('mongoose');

const seedStarterPacks = require('../../seeds/starterPacks');
const StarterPack = require('../../api/models/StarterPack');

chai.should();

describe('Starter pack API calls', function () {
  let server;

  before(async function () {
    this.timeout(20000);
    server = require('../../app');
    if (mongoose.connection.readyState !== 1) {
      await new Promise((resolve, reject) => {
        mongoose.connection.once('connected', resolve);
        mongoose.connection.once('error', reject);
      });
    }
    await seedStarterPacks();
  });

  describe('GET /starter-pack', function () {
    it('it should return the pack list without tiles', async function () {
      const res = await request(server)
        .get('/starter-pack')
        .set('Accept', 'application/json')
        .expect('Content-Type', /json/)
        .expect(200);

      res.body.should.be.an('array');
      res.body.length.should.be.above(0);
      const keys = res.body.map(pack => pack.key);
      keys.should.include('advanced');
      keys.should.include('picSeePal');
      res.body.forEach(pack => {
        pack.should.have.keys('key', 'version', 'label', 'rootBoardId');
        pack.should.not.have.property('boards');
        pack.should.not.have.property('tiles');
      });
    });
  });

  describe('GET /starter-pack/:key', function () {
    it('it should return 404 for an unknown key', async function () {
      const res = await request(server)
        .get('/starter-pack/does-not-exist')
        .set('Accept', 'application/json')
        .expect('Content-Type', /json/)
        .expect(404);

      res.body.message.should.be.a('string');
    });

    it('it should return the pack boards', async function () {
      const res = await request(server)
        .get('/starter-pack/picSeePal')
        .set('Accept', 'application/json')
        .expect('Content-Type', /json/)
        .expect(200);

      res.body.key.should.equal('picSeePal');
      res.body.rootBoardId.should.equal('jjmlUcQs19');
      res.body.version.should.equal(1);
      res.body.boards.should.be.an('array');
      res.body.boards.should.have.lengthOf(6);
      const root = res.body.boards.find(board => board.id === 'jjmlUcQs19');
      chai.expect(root).to.exist;
      root.tiles.should.be.an('array');
      root.tiles.should.not.be.empty;
      root.email.should.equal('support@cboard.io');
    });
  });

  describe('seed version', function () {
    it('it should upgrade a pack when the file version is higher', async function () {
      this.timeout(20000);
      await StarterPack.updateOne(
        { key: 'picSeePal' },
        { $set: { version: 0, boards: [{ id: 'stale' }] } }
      );

      await seedStarterPacks();

      const pack = await StarterPack.findOne({ key: 'picSeePal' }).lean();
      pack.version.should.equal(1);
      pack.boards.should.be.an('array');
      pack.boards.should.have.lengthOf(6);
      pack.boards.some(board => board.id === 'jjmlUcQs19').should.equal(true);
    });
  });
});
