const getParameters = ({
  page = 1,
  limit = 10,
  offset = 0,
  sort = '-_id',
  search = ''
} = {}) => {
  return {
    page: !isNaN(page) ? parseInt(page, 10) : 1,
    limit: !isNaN(limit) ? parseInt(limit, 10) : 10,
    offset: !isNaN(offset) ? parseInt(offset, 10) : 0,
    sort: sort && sort.length ? sort : '-_id',
    search: search && search.length ? search : ''
  };
};

const paginatedResponse = async (
  model,
  { query = {}, populate = [] } = {},
  requestQuery
) => {
  let total = 0;
  let data = [];

  const { page, limit, offset, sort, search } = getParameters(requestQuery);
  const skip = (page - 1) * limit + offset;
  let queryModel = model
    .find(query)
    .sort(sort)
    .skip(skip)
    .limit(limit);

  populate.forEach(k => {
    queryModel = queryModel.populate(k);
  });

  try {
    data = await queryModel.exec();
    total = await model.countDocuments(query).exec();
  } catch {
    // On a query error, respond with the defaults set above.
  }

  return {
    total,
    page,
    limit,
    offset,
    sort,
    search,
    data
  };
};

const fetchAllPaginated = async (
  model,
  { query = {}, populate = [] } = {},
  requestQuery = {}
) => {
  const batchLimit = 100;
  let page = 1;
  let allData = [];
  let lastResponse = null;

  while (true) {
    lastResponse = await paginatedResponse(
      model,
      { query, populate },
      { ...requestQuery, page, limit: batchLimit }
    );
    allData = allData.concat(lastResponse.data);
    if (
      lastResponse.data.length === 0 ||
      allData.length >= lastResponse.total
    ) {
      break;
    }
    page += 1;
  }

  return {
    ...lastResponse,
    data: allData,
    page: 1,
    limit: allData.length,
    total: lastResponse.total
  };
};

module.exports = {
  paginatedResponse,
  fetchAllPaginated
};
