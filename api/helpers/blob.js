const { v1: uuidv1 } = require('uuid');
const { BlobServiceClient } = require('@azure/storage-blob');

module.exports = {
  createBlockBlobFromText
};

let blobServiceClient;

// Created on first use so the app can start without storage credentials.
function getBlobServiceClient() {
  if (!blobServiceClient) {
    blobServiceClient = BlobServiceClient.fromConnectionString(
      process.env.AZURE_STORAGE_CONNECTION_STRING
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
  await containerClient.createIfNotExists();

  const { buffer, mimetype } = file;

  const options = {};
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

  return [uploadResponse, blockBlobClient.url];
}
