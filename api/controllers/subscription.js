const Subscription = require('../models/Subscription');
const { paginatedResponse, fetchAllPaginated } = require('../helpers/response');
const { gapiAuth } = require('../helpers/auth');
const { getORQuery } = require('../helpers/query');
const PayPal = require('../helpers/paypal');
const paypal = new PayPal({});

const { google } = require('googleapis');
const playConsole = google.androidpublisher('v3');

module.exports = {
  createSubscription,
  getSubscription,
  updateSubscription,
  deleteSubscription,
  syncSubscriptions,
  listSubscriptions
};

async function createSubscription(req, res) {
  const subscriptionId = req.swagger.params.subscriptionId.value;
  const newSubscription = req.body;
  newSubscription.subscriptionId = subscriptionId;
  const subscription = new Subscription(newSubscription);
  try {
    const savedSubscription = await subscription.save();
    return res.status(200).json(savedSubscription.toJSON());
  } catch (err) {
    console.error('error', err);
    return res.status(409).json({
      message: 'Error saving subscription',
      error: err.message,
    });
  }
}

async function getSubscription(req, res) {
  const subscriptionId = req.swagger.params.subscriptionId.value;

  try {
    const subscription = await Subscription.findOne({ subscriptionId });
    if (!subscription) {
      return res.status(404).json({
        message:
          'Subscription does not exist. Subscription Id: ' + subscriptionId,
      });
    }
    return res.status(200).json(subscription.toJSON());
  } catch (err) {
    return res.status(500).json({
      message: 'Error getting Subscription. ',
      error: err.message,
    });
  }
}

async function updateSubscription(req, res) {
  const subscriptionId = req.swagger.params.subscriptionId.value;

  let subscription;
  try {
    subscription = await Subscription.findOne({ subscriptionId });
  } catch (err) {
    return res.status(500).json({
      message: 'Error updating subscription. ',
      error: err.message,
    });
  }
  if (!subscription) {
    return res.status(404).json({
      message:
        'Subscription does not exist. Subscription Id: ' + subscriptionId,
    });
  }
  for (let key in req.body) {
    subscription[key] = req.body[key];
  }
  try {
    const savedSubscription = await subscription.save();
    if (!savedSubscription) {
      return res.status(404).json({
        message:
          'Unable to find subscription. subscription id: ' + subscriptionId,
      });
    }
    return res.status(200).json(savedSubscription.toJSON());
  } catch (err) {
    return res.status(500).json({
      message: 'Error saving subscription. ',
      error: err.message,
    });
  }
}

async function deleteSubscription(req, res) {
  const subscriptionId = req.swagger.params.subscriptionId.value;

  try {
    const subscription = await Subscription.findOneAndDelete({ subscriptionId });
    if (!subscription) {
      return res.status(404).json({
        message:
          'Subscription does not exist. Subscription Id: ' + subscriptionId,
      });
    }
    return res.status(200).json(subscription.toJSON());
  } catch (err) {
    return res.status(500).json({
      message: 'Error deleting subscription. ',
      error: err.message,
    });
  }
}

async function syncSubscriptions(req, res) {
  console.log('Synchcronizing subscriptions...');
  await gapiAuth();
  const params = { packageName: 'com.unicef.cboard' };
  let paypalPlans = [];
  // get PayPal plans 
  try {
    paypalPlans = await paypal.listPlans();
  } catch (err) {
    console.log(err.message);
  }
  try {
    const remoteSubscrs = await listAllPlaySubscriptions(playConsole, params);
    
    // loop remote subscriptions
    for (const subscription of remoteSubscrs) {
      try {
        const subscriptionId = subscription.productId;
        const userSubscription = await Subscription.findOne({ subscriptionId: subscriptionId });
        
        let newSubscription = undefined;
        if (userSubscription) {
          newSubscription = Object.assign(userSubscription, mapRemoteSubscr(subscription, paypalPlans.plans));
        } else {
          newSubscription = new Subscription(mapRemoteSubscr(subscription, paypalPlans.plans));
        }

        const result = await newSubscription.save();
        if (!subscr) {
          console.log("New subscription added: " + result.name);
        } else {
          console.log("Subscription updated: " + result.name);
        }
      } catch (err) {
        console.error('Error processing subscription:', err);
      }
    }
    
    // get subscriptions from database 
    const { search = '' } = req.query;
    const searchFields = ['name'];
    const query = search && search.length ? getORQuery(searchFields, search, true) : {};
    const localSubscrs = await fetchAllPaginated(Subscription, { query }, req.query);
    // check the local subscription against remote 
    for (const localSubscr of localSubscrs.data) {
      try {
        const id = localSubscr.subscriptionId;
        const found = isSubscriptionInRemoteSet(
          id,
          remoteSubscrs,
          paypalPlans.plans
        );

        if (!found) {
          const deletedSubscr = await Subscription.findOneAndDelete({ subscriptionId: id });
          if (deletedSubscr) {
            console.log("Subscription deleted: " + deletedSubscr.name);
          }
        }
      } catch (err) {
        console.error('Error processing local subscription:', err);
      }
    }

    const synchronized = await fetchAllPaginated(Subscription, { query }, req.query);
    return res.status(200).json(synchronized);
  } catch (err) {
    console.log(err.message);
    return res.status(500).json({
      message: 'Error synchronizing subscriptions',
      error: err.message
    });
  }
}

async function listAllPlaySubscriptions(playConsole, params) {
  const subscriptions = [];
  let pageToken;
  do {
    const remoteData = await playConsole.monetization.subscriptions.list({
      ...params,
      pageToken
    });
    subscriptions.push(...(remoteData.data.subscriptions || []));
    pageToken = remoteData.data.nextPageToken;
  } while (pageToken);
  return subscriptions;
}

function isSubscriptionInRemoteSet(subscriptionId, remoteSubscrs, paypalPlans) {
  return remoteSubscrs.some((remoteSubscr) => {
    const mappedRemoteSubscr = mapRemoteSubscr(remoteSubscr, paypalPlans);
    return subscriptionId == mappedRemoteSubscr.subscriptionId;
  });
}

function mapRemoteSubscr(subscription, paypalPlans) {
  const subscr = {
    subscriptionId: subscription.productId,
    name: subscription.listings[0].title,
    status: 'active',
    platform: 'android-playstore',
    benefits: subscription.listings[0].benefits,
    plans: getPlans(subscription.basePlans, paypalPlans)
  };
  return subscr;
}

function getPlans(basePlans, paypalPlans) {
  let plans = [];
  if (!basePlans || basePlans.length === 0) return plans;
  basePlans.forEach(basePlan => {
    let paypalPlan = '';
    if (paypalPlans) paypalPlan = paypalPlans.find(plan => plan.name === basePlan.basePlanId);
    const plan = {
      name: basePlan.basePlanId,
      planId: basePlan.basePlanId,
      status: basePlan.state,
      countries: basePlan.regionalConfigs,
      paypalId: paypalPlan
        ? paypalPlan.id
        : '',
      period: basePlan.autoRenewingBasePlanType.billingPeriodDuration,
      tags: basePlan.offerTags ? basePlan.offerTags.map(objectTag => objectTag.tag) : [],
      renovation: basePlan.autoRenewingBasePlanType.resubscribeState === 'RESUBSCRIBE_STATE_ACTIVE'
        ? 'Active'
        : 'Inactive'
    };
    plans.push(plan);
  });
  return plans;
}

module.exports.listAllPlaySubscriptions = listAllPlaySubscriptions;
module.exports.isSubscriptionInRemoteSet = isSubscriptionInRemoteSet;
module.exports.mapRemoteSubscr = mapRemoteSubscr;

async function listSubscriptions(req, res) {
  const { search = '' } = req.query;
  const searchFields = ['name'];
  const query = search && search.length ? getORQuery(searchFields, search, true) : {};
  try {
    const response = await paginatedResponse(Subscription, { query }, req.query);
    return res.status(200).json(response);
  } catch (err) {
    console.log(err.message);
    return res.status(500).json({
      message: err.message
    });
  }
}
