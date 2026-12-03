process.env.NODE_ENV = 'test';

const chai = require('chai');
chai.should();

const { paginatedResponse, fetchAllPaginated } = require('../../api/helpers/response');

function makeMockModel(pages) {
  let callIndex = 0;
  const exec = async function () {
    const pageData = pages[callIndex] || [];
    callIndex += 1;
    return pageData;
  };
  const queryChain = {
    sort: () => queryChain,
    skip: () => queryChain,
    limit: () => queryChain,
    populate: () => queryChain,
    exec
  };
  return {
    find: () => queryChain,
    countDocuments: () => ({
      exec: async () => pages.reduce((sum, page) => sum + page.length, 0)
    })
  };
}

describe('fetchAllPaginated', function () {
  it('fetches every page until all documents are loaded', async function () {
    const model = makeMockModel([
      [{ _id: '1' }, { _id: '2' }],
      [{ _id: '3' }]
    ]);
    const result = await fetchAllPaginated(model, { query: {} }, { limit: 2 });
    result.total.should.equal(3);
    result.data.should.have.length(3);
    result.data.map(doc => doc._id).should.deep.equal(['1', '2', '3']);
  });
});