// @ts-check

/**
 * @typedef {Object} StarterPackSummary
 * @property {string} key
 * @property {number} version
 * @property {string} label
 * @property {string} rootBoardId
 */

/**
 * @typedef {Object} SummaryQuery
 * @property {(fields: string) => SummaryQuery} select
 * @property {(order: { key: number }) => SummaryQuery} sort
 * @property {() => Promise<StarterPackSummary[]>} lean
 */

/**
 * @typedef {Object} StarterPackModel
 * @property {() => SummaryQuery} find
 */

/**
 * @typedef {Object} StarterPackRequest
 * @property {{ params: { key: { value: string } } }} swagger
 */

/**
 * @typedef {Object} StarterPackResponse
 * @property {(statusCode: number) => { json: (body: unknown) => void }} status
 */

const StarterPack = /** @type {StarterPackModel} */ (
  require('../models/StarterPack')
);

const SUMMARY_FIELDS = 'key version label rootBoardId';

/**
 * @param {StarterPackSummary} pack
 * @returns {StarterPackSummary}
 */
const toSummary = pack => ({
  key: pack.key,
  version: pack.version,
  label: pack.label,
  rootBoardId: pack.rootBoardId
});

/**
 * @param {StarterPackRequest} req
 * @param {StarterPackResponse} res
 */
const listStarterPacks = async (req, res) => {
  const packs = await StarterPack.find()
    .select(SUMMARY_FIELDS)
    .sort({ key: 1 })
    .lean();
  return res.status(200).json(packs.map(toSummary));
};

module.exports = {
  listStarterPacks
};
