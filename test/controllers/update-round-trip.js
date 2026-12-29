process.env.NODE_ENV = 'test';

const chai = require('chai');
const request = require('supertest');
const helper = require('../helper');
const Board = require('../../api/models/Board');
const Communicator = require('../../api/models/Communicator');

chai.should();

describe('Updates store every field a client edits', function () {
  let server;
  let user;

  before(async function () {
    server = require('../../app');
    user = await helper.prepareUser(server, { email: helper.generateEmail() });
  });

  after(async function () {
    await helper.deleteMochaUsers();
    await Board.deleteMany({ email: user.email });
    await Communicator.deleteMany({ email: user.email });
  });

  const put = (path, body) =>
    request(server)
      .put(path)
      .send(body)
      .set('Authorization', `Bearer ${user.token}`)
      .expect(200);

  it('it should store the edited fields of a board', async function () {
    const id = await helper.createMochaBoard(server, user.token, user.email);
    const edits = {
      name: 'edited name',
      author: 'edited author',
      caption: 'edited caption',
      description: 'edited description',
      locale: 'es-ES',
      format: 'edited format',
      cellSize: '2x2',
      isPublic: true,
      isFixed: true,
      tiles: [
        { id: 'a', label: 'yes', image: 'https://example.org/yes.png' },
        { id: 'b', label: 'more', loadBoard: 'other-board' }
      ],
      grid: { rows: 1, columns: 2, order: [['a', 'b']] }
    };

    await put(`/board/${id}`, edits);

    const stored = await Board.findById(id).lean();
    stored.should.deep.include(edits);
  });

  it('it should store the edited fields of a communicator', async function () {
    const id = await helper.createCommunicator(server, user.token);
    const edits = {
      name: 'edited name',
      author: 'edited author',
      description: 'edited description',
      rootBoard: 'board-2',
      boards: ['board-1', 'board-2'],
      defaultBoardsIncluded: [{ nameOnJSON: 'advanced', homeBoard: 'board-2' }]
    };

    await put(`/communicator/${id}`, edits);

    const stored = await Communicator.findById(id).lean();
    stored.should.deep.include(edits);
  });
});
