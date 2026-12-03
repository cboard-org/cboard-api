process.env.NODE_ENV = 'test';

const chai = require('chai');
chai.should();

const nock = require('nock');

const devConfig = require('../../config/env/development');
const BASE_URL = devConfig.PAYPAL_API_URL;

describe('PayPal listPlans pagination', function () {
  before(function () {
    process.env.PAYPAL_API_CLIENT_ID = 'test-client';
    process.env.PAYPAL_API_CLIENT_SECRET = 'test-secret';
  });

  after(function () {
    nock.cleanAll();
    delete process.env.PAYPAL_API_CLIENT_ID;
    delete process.env.PAYPAL_API_CLIENT_SECRET;
    delete require.cache[require.resolve('../../api/helpers/paypal')];
  });

  it('follows PayPal next links and merges all plan pages', async function () {
    nock(BASE_URL)
      .post('/oauth2/token')
      .reply(200, { access_token: 'token' })
      .get('/billing/plans')
      .query(true)
      .reply(200, {
        plans: [{ id: 'P-1', name: 'plan-a' }],
        links: [
          {
            rel: 'next',
            href: BASE_URL + '/billing/plans?page=2'
          }
        ]
      });

    nock(BASE_URL)
      .get('/billing/plans')
      .query({ page: '2' })
      .reply(200, {
        plans: [{ id: 'P-2', name: 'plan-b' }],
        links: []
      });

    const PayPal = require('../../api/helpers/paypal');
    const paypal = new PayPal({});
    const result = await paypal.listPlans();

    result.plans.should.have.length(2);
    result.plans.map(plan => plan.id).should.deep.equal(['P-1', 'P-2']);
  });
});