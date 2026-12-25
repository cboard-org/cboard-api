const { v1: uuidv1 } = require('uuid');
const { BlobServiceClient } = require('@azure/storage-blob');

module.exports = {
  createBlockBlobFromText
};

// The SDK has no client-side timeout, so a dead connection would hang the upload.
const UPLOAD_TIMEOUT_IN_MS = 2 * 60 * 1000;

let blobServiceClient;

// Created on first use so the app can start without storage credentials.
function getBlobServiceClient() {
  if (!blobServiceClient) {
    const connectionString = process.env.AZURE_STORAGE_CONNECTION_STRING;
    if (!connectionString) {
      throw new Error('AZURE_STORAGE_CONNECTION_STRING is not set');
    }

    blobServiceClient = BlobServiceClient.fromConnectionString(
      connectionString,
      // One immediate retry. The default waits up to 16 seconds before failing,
      // and imageProcessor.js retries on top of that.
      { retryOptions: { maxTries: 2 } }
    );
  }

  return blobServiceClient;
}

// Returns [uploadResponse:BlobUploadCommonResponse, fileUrl:string]
async function createBlockBlobFromText(
  containerName,
  fileName,
  file,
  prefix = ''
) {
  const containerClient =
    getBlobServiceClient().getContainerClient(containerName);
  const abortSignal = AbortSignal.timeout(UPLOAD_TIMEOUT_IN_MS);
  // Check first: a SAS token that can read containers may not be able to
  // create them. A token limited to blobs fails here either way.
  if (!(await containerClient.exists({ abortSignal }))) {
    await containerClient.createIfNotExists({ abortSignal });
  }

  const { buffer, mimetype } = file;

  const options = { abortSignal };
  if (mimetype && mimetype.length) {
    const cacheMaxAgeInSeconds = 31536000;
    options.blobHTTPHeaders = {
      blobContentType: mimetype,
      blobCacheControl: `max-age=${cacheMaxAgeInSeconds}`
    };
  }

  const ts = Math.round(new Date().getTime() / 1000);
  const uuidSuffix = uuidv1().split('-').pop();
  const finalName = `${prefix}_${ts}_${uuidSuffix}_${fileName
    .toLowerCase()
    .trim()}`;

  const blockBlobClient = containerClient.getBlockBlobClient(finalName);
  const uploadResponse = await blockBlobClient.uploadData(buffer, options);

  // With a SAS connection string the client URL includes the token. Drop it.
  const [fileUrl] = blockBlobClient.url.split('?');

  return [uploadResponse, fileUrl];
}
