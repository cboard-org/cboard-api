process.env.NODE_ENV = 'test';

const chai = require('chai');
chai.should();

const { listAllPlaySubscriptions } = require('../../api/controllers/subscription');

function playSubscription(productId) {
  return {
    productId,
    listings: [{ title: productId, benefits: [] }],
    basePlans: []
  };
}

describe('subscription synchronize helpers', function () {
  it('loads every Google Play subscriptions page', async function () {
    const calls = [];
    const playConsole = {
      monetization: {
        subscriptions: {
          list: async params => {
            calls.push(params.pageToken);
            if (!params.pageToken) {
              return {
                data: {
                  subscriptions: [playSubscription('remote-page-1')],
                  nextPageToken: 'token-2'
                }
              };
            }
            return {
              data: {
                subscriptions: [playSubscription('remote-page-2')],
                nextPageToken: undefined
              }
            };
          }
        }
      }
    };

    const remoteSubscrs = await listAllPlaySubscriptions(playConsole, {
      packageName: 'com.unicef.cboard'
    });

    calls.should.deep.equal([undefined, 'token-2']);
    remoteSubscrs.should.have.length(2);
    remoteSubscrs.map(s => s.productId).should.deep.equal([
      'remote-page-1',
      'remote-page-2'
    ]);
  });
});